const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { mkdir, readFile } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

const kong = process.env.KONGY_E2E_ADMIN_URL?.replace(/\/$/, '');
const app = process.env.KONGY_E2E_URL?.replace(/\/$/, '');
const artifacts = process.env.KONGY_E2E_ARTIFACTS || '/tmp/kongy-review-artifacts';
const username = process.env.KONGY_E2E_USERNAME || 'review-admin';
const password = process.env.KONGY_E2E_PASSWORD || randomUUID();
const createdServices = [];

assert(kong && app, 'Set KONGY_E2E_ADMIN_URL and KONGY_E2E_URL to an isolated test stack.');
async function request(path, body) {
    const result = await fetch(kong + path, body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {});
    if (!result.ok) throw new Error(await result.text());
    return result.json();
}
const bundleFile = (routes) => ({name:'rotas.json', mimeType:'application/json',buffer:Buffer.from(JSON.stringify({routes}))});
(async () => {
    await mkdir(artifacts, { recursive: true });
    const status = await fetch(app + '/api/auth/status').then(response => response.json());
    if (status.needs_setup) {
        const setup = await fetch(app+'/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
        assert(setup.ok, await setup.text());
    } else {
        assert(process.env.KONGY_E2E_PASSWORD, 'Set the existing isolated test account password.');
    }
    const prefix = 'chromium-' + Date.now();
    const service = await request('/services', {name:prefix,url:'http://example.internal'});
    createdServices.push(service.id);
    const other = await request('/services', {name:prefix+'-other',url:'http://elsewhere.internal'});
    createdServices.push(other.id);
    const makeRoute = (name, payload = {}, dest = service) => request('/routes', {
        name, service:{id:dest.id}, paths:['/'+name], ...payload
    });
    const existing = await makeRoute(prefix+'-customer', {methods:['GET'], hosts:['cliente.example'], paths:['/clientes','/members','/cadastros'], tags:['público'], strip_path:false});
    const unchanged = await makeRoute(prefix+'-billing', {methods:['POST'],paths:['/faturas']});
    await makeRoute(prefix+'-collision', {paths:['/other']}, other);
    await request('/plugins', {name:'cors',route:{id:existing.id},enabled:false,config:{origins:['https://old.example'],credentials:true}});
    await request('/plugins', {name:'request-termination',route:{id:existing.id},config:{status_code:418}});
    for(let i=0;i<32;i++) await makeRoute(prefix+'-'+i, {methods:['GET']});

    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true,args:['--no-sandbox']});
    try {
        const page = await browser.newPage({ viewport:{width:1440,height:960}, locale:'pt-BR', acceptDownloads:true });
        const jsErrors=[];
        page.on('pageerror', err=>jsErrors.push(err.message));
        const cspErrors = [];
        page.on('console', message => {
            if (message.type() === 'error' && message.text().includes('Content Security Policy')) cspErrors.push(message.text());
        });
        await page.goto(app+'/login.html', {waitUntil:'domcontentloaded'});
        await page.locator('#username').fill(username);
        await page.locator('#password').fill(password);
        await Promise.all([page.waitForURL(url => url.hash.startsWith('#/services')),page.locator('#submit-btn').click()]);
        const inventoryRequests = [];
        page.on('request', req => {
            if (req.url().includes('/api/kong/route-inventory/')) inventoryRequests.push(req.url());
        });
        await page.goto(app + '/#/routes?service=' + service.id);
        await page.locator('#routePageSummary').getByText('Exibindo 1–30 de 34').waitFor();
        assert.equal(await page.locator('#routesTable tbody tr').count(), 30);
        assert.equal(inventoryRequests.length, 1);
        await page.locator('#navRoutesBtn').click();
        await page.locator('#view-routes').waitFor();
        await page.locator('#nextRoutePage').click();
        await page.locator('#routePageSummary').getByText('Exibindo 31–34 de 34').waitFor();
        await page.locator('#previousRoutePage').click();
        await page.locator('#routePageSummary').getByText('Exibindo 1–30 de 34').waitFor();
        await page.locator('#nextRoutePage').click();
        await page.locator('#routePageSummary').getByText('Exibindo 31–34 de 34').waitFor();
        await page.locator('#routeSearch').fill('CORS');
        await page.getByRole('button',{name:existing.name,exact:true}).waitFor();
        await page.getByText('Desativado',{exact:true}).waitFor();
        await page.locator('#routeSearch').fill('cliente.example');
        await page.getByRole('button',{name:existing.name,exact:true}).waitFor();
        await page.locator('#routeMethodFilter').selectOption('POST');
        await page.getByText('Nenhuma rota corresponde aos filtros.').waitFor();
        await page.locator('#clearRouteFilters').click();
        await page.locator('#routePluginFilter').selectOption('yes');
        await page.getByRole('button',{name:existing.name,exact:true}).waitFor();
        await page.locator('#selectAllRoutes').check();
        await page.getByText('1 selecionadas').waitFor();
        const downloadPromise = page.waitForEvent('download');
        await page.locator('#exportRoutesBtn').click();
        const download = await downloadPromise;
        const buffer = await readFile(await download.path(), 'utf8');
        assert.equal(JSON.parse(buffer).routes[0].plugins.find(p=>p.name==='cors').enabled,false);
        await page.locator('#clearRouteSelection').click();
        await page.screenshot({animations:'disabled',path:artifacts+'/rotas-desktop.png'});
        await page.locator('#routesTable .route-more').click();
        await page.locator('.swal2-popup').getByText('/cadastros').waitFor();
        await page.locator('.swal2-confirm').click();
        await page.getByRole('button',{name:existing.name,exact:true}).click();
        await page.locator('#saveRouteBtn').focus();
        await page.keyboard.press('Tab');
        assert(await page.locator('#editModal .close-modal').first().evaluate(el => el === document.activeElement));
        await page.locator('#input_hosts').fill('cliente-edit.example');
        await page.locator('#input_methods').fill('GET, HEAD');
        await page.screenshot({animations:'disabled',path:artifacts+'/editar-rota.png'});
        await page.locator('#saveRouteBtn').click();
        await page.locator('#editModal').waitFor({state:'hidden'});
        await page.getByText('cliente-edit.example',{exact:true}).waitFor({timeout:5000});
        const edited = await request('/routes/'+existing.id);
        assert.deepEqual([...edited.methods].sort(),['GET','HEAD']);
        await page.getByRole('button', { name: existing.name, exact: true }).click();
        await page.getByRole('button', { name: 'JSON', exact: true }).click();
        const jsonEditor = page.locator('#jsonEditor');
        const advancedFields = JSON.parse(await jsonEditor.inputValue());
        await jsonEditor.fill(JSON.stringify({ ...advancedFields, regex_priority: 20 }));
        await page.locator('#saveRouteBtn').click();
        await page.locator('#editModal').waitFor({ state: 'hidden' });
        assert.equal((await request('/routes/' + existing.id)).regex_priority, 20);

        await page.locator('#selectAllRoutes').check();
        await page.locator('#batchEditBtn').click();
        await page.locator('#editModal input[data-target="tags"]').check();
        await page.locator('#input_tags').fill('revisado');
        await page.locator('#saveRouteBtn').click();
        await page.getByText('revisado', { exact: true }).waitFor();
        assert.deepEqual((await request('/routes/' + existing.id)).tags, ['revisado']);
        await page.locator('#routesTable .route-plugin-list').click();
        await page.locator('#pluginsModal').getByText('cors',{exact:true}).waitFor();
        await page.locator('#pluginsModal .close-modal').first().click();
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#loadFileBtn').click()]);
        await chooser.setFiles({name:'broken.json',mimeType:'application/json',buffer:Buffer.from('{')});
        await page.getByText('Informe um JSON com 1 a 200 objetos de rota, em uma lista ou na propriedade routes.').waitFor();
        await page.mouse.move(8, 8);
        await page.waitForFunction(() => !document.querySelector('.toastify'));
        const newName = prefix + '-shipment';
        const items = [
            {name:existing.name,paths:['/importado'],plugins:[{name:'cors',enabled:false,config:{origins:['https://import.example']}}]},
            {name:unchanged.name,paths:['/ignorada']},
            {name:newName,paths:['/entregas']},
            {name:prefix+'-collision',paths:['/bloqueada']},
        ];
        const file = bundleFile(items);
        let applies = 0;
        page.on('request', req => { if (req.url().endsWith('/route-import/apply')) applies++; });
        await page.locator('#routeFileInput').setInputFiles(file);
        await page.getByRole('heading',{name:'Revisar importação de rotas'}).waitFor();
        assert.equal(applies,0);
        assert.equal(await page.getByLabel('Decisão para '+existing.name).inputValue(),'ignore');
        assert.equal(await page.getByLabel('Decisão para '+newName).inputValue(),'apply');
        await page.getByText('Já existe uma rota com este nome ou ID em outro serviço.').waitFor();
        await page.locator('.swal2-cancel').click();
        assert.equal(applies,0);
        await page.locator('#routeFileInput').setInputFiles(bundleFile(items.slice(0,2)));
        await page.getByRole('heading',{name:'Revisar importação de rotas'}).waitFor();
        assert(await page.locator('.swal2-confirm').isDisabled());
        await page.getByRole('button',{name:'Sobrescrever todas as existentes'}).click();
        await page.getByRole('button',{name:'Aplicar em 2 rota(s)'}).waitFor();
        await page.getByRole('button',{name:'Ignorar todas as existentes'}).click();
        assert(await page.locator('.swal2-confirm').isDisabled());
        await page.keyboard.press('Escape');
        await page.locator('.swal2-popup').waitFor({state:'hidden'});
        await page.locator('#routeFileInput').setInputFiles(file);
        await page.getByRole('heading',{name:'Revisar importação de rotas'}).waitFor();
        await page.getByLabel('Decisão para '+existing.name).selectOption('apply');
        await page.locator('.import-route-details summary').first().click();
        await page.getByText('request-termination',{exact:true}).last().waitFor();
        await page.screenshot({animations:'disabled',path:artifacts+'/revisao-importacao.png'});
        await page.getByRole('button',{name:'Aplicar em 2 rota(s)'}).click();
        await page.getByRole('heading',{name:'Resultado da importação'}).waitFor();
        await page.getByText('2 aplicada(s) · 0 com falha').waitFor();
        await page.screenshot({animations:'disabled',path:artifacts+'/resultado-importacao.png'});
        await page.locator('.swal2-confirm').click();
        assert.equal(applies,1);
        assert.deepEqual((await request('/routes/'+existing.id)).paths,['/importado']);
        assert.deepEqual((await request('/routes/'+unchanged.id)).paths,['/faturas']);
        assert.deepEqual((await request('/routes/'+newName)).paths,['/entregas']);
        assert.deepEqual((await request('/routes/'+existing.id+'/plugins')).data.map(p=>p.name),['cors']);

        await page.locator('#routeFileInput').setInputFiles(file);
        await page.getByRole('heading', { name: 'Revisar importação de rotas' }).waitFor();
        await page.getByLabel('Decisão para ' + existing.name).selectOption('apply');
        const externalChange = await fetch(kong + '/routes/' + existing.id, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: ['externa'] })
        });
        assert(externalChange.ok, await externalChange.text());
        await page.getByRole('button', { name: 'Aplicar em 1 rota(s)' }).click();
        await page.getByText('O destino ou a configuração mudou. Abra o arquivo novamente para revisar as alterações atuais.').waitFor();
        assert.deepEqual((await request('/routes/' + existing.id)).tags, ['externa']);
        await page.waitForFunction(() => !document.querySelector('.toastify'));

        await page.setViewportSize({width:390,height:844});
        await page.locator('#routeSearch').fill('importado');
        const mobileRoute = page.getByRole('button', { name: existing.name, exact: true });
        await mobileRoute.waitFor();
        assert((await mobileRoute.boundingBox()).y < 844, 'The first matching route fits in the initial mobile viewport.');
        await page.screenshot({ animations: 'disabled', path: artifacts + '/rotas-mobile.png', fullPage: true });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.locator('#routeFileInput').setInputFiles(file);
        await page.getByRole('heading',{name:'Revisar importação de rotas'}).waitFor();
        await page.screenshot({animations:'disabled',path:artifacts+'/revisao-mobile.png'});
        await page.keyboard.press('Escape');
        await page.locator('.swal2-popup').waitFor({state:'hidden'});
        await page.evaluate(()=>localStorage.setItem('kongy_locale','en-US'));
        await page.reload();
        await page.locator('#view-routes h1').getByText('Routes',{exact:true}).waitFor();
        await page.locator('#routeFileInput').setInputFiles(file);
        await page.getByRole('heading',{name:'Review route import'}).waitFor();
        assert.deepEqual(jsErrors,[]);
        assert.deepEqual(cspErrors,[]);
        console.log('Chromium desktop/mobile: routes, pagination, search, plugins, export, edit, cancellation, bulk decisions, replacement, ignore, blocked and English passed.');
    } finally { await browser.close(); }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    for (const id of createdServices) {
        const { data } = await request('/services/' + id + '/routes?size=1000');
        for (const route of data) {
            const result = await fetch(kong + '/routes/' + route.id, { method: 'DELETE' });
            assert(result.ok, await result.text());
        }
        const result = await fetch(kong + '/services/' + id, { method: 'DELETE' });
        assert(result.ok, await result.text());
    }
});
