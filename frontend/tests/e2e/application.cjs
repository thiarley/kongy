const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { randomUUID, createHmac } = require('node:crypto');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

const app = process.env.KONGY_E2E_URL;
const admin = process.env.KONGY_E2E_ADMIN_URL;
const proxy = process.env.KONGY_E2E_PROXY_URL;
const artifactDir = process.env.KONGY_E2E_ARTIFACTS || '/tmp/kongy-application-tests';
const username = process.env.KONGY_E2E_USERNAME || 'browser-qa';
const password = process.env.KONGY_E2E_PASSWORD || randomUUID();
const prefix = 'qa-' + Date.now();
assert(app && admin, 'Set KONGY_E2E_URL and KONGY_E2E_ADMIN_URL to a disposable stack.');

const results = [];
const schemas = [];
const enabledInLab = [];
const exercisedAtProxy = [];
let browser;
let storageState;
let service;
let session;
const pathFor = name => '/' + prefix + '-' + name;

async function call(path, method = 'GET', data, expected) {
    const response = await fetch(admin + path, {
        method, headers: { 'Content-Type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data)
    });
    const body = await response.text();
    assert(expected ? response.status === expected : response.ok, `${method} ${path} returned ${response.status}: ${body}`);
    return body ? JSON.parse(body) : undefined;
}

async function checkProxy(name, check) {
    // Kong propagates Admin API changes across proxy workers asynchronously.
    let failure;
    for (let attempt = 0; attempt < 24; attempt++) {
        try {
            await check();
            return;
        } catch (error) {
            failure = error;
            await delay(300);
        }
    }
    throw new Error('Proxy behavior for ' + name + ': ' + failure.message);
}

async function save(page, selector, modal, path, method = 'POST', expected = 'success') {
    const [{ response, payload }] = await Promise.all([
        page.waitForResponse(res => res.request().method() === method && new URL(res.url()).pathname === '/api/kong' + path)
            .then(async response => ({ response, payload: await response.json() }))
            .catch(error => { throw new Error(method + ' ' + path + ' ' + error.message); }),
        page.locator(selector).click()
    ]);
    const ok = response.ok() && !payload?.error;
    assert.equal(ok, expected === 'success', `${method} ${path}: ${JSON.stringify(payload)}`);
    if (modal && ok) await page.locator(modal).waitFor({ state: 'hidden' });
    return payload;
}

async function confirm(page) {
    await page.locator('.swal2-confirm').click();
    await page.locator('.swal2-popup').waitFor({ state: 'hidden' });
}

async function close(page, id, last = false) {
    const buttons = page.locator(`#${id} button.close-modal`);
    await (last ? buttons.last() : buttons.first()).click();
    await page.locator('#' + id).waitFor({ state: 'hidden' });
}

async function nav(page, name) {
    await page.locator(`.btn-nav[data-view="${name}"]`).click();
    await page.locator(`#view-${name}`).waitFor();
}

async function goRoutes(page, destination = service) {
    await page.goto(`${app}/#/routes?service=${destination.id}`);
    await page.locator('#view-routes').waitFor();
}

async function capture(page, name) {
    await page.screenshot({ path: join(artifactDir, name + '.png'), animations: 'disabled' });
}

async function scenario(name, run) {
    const context = await browser.newContext({
        storageState, locale: 'pt-BR', viewport: { width: 1440, height: 960 },
        permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    const errors = [];
    const missingTranslations = new Set();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => {
        if (msg.text().startsWith('Missing translation:')) missingTranslations.add(msg.text());
    });
    page.on('dialog', dialog => dialog.accept());
    try {
        await run(page, context);
        assert.deepEqual(errors, [], 'Unhandled browser exceptions');
        assert.deepEqual([...missingTranslations], [], 'Missing browser translations');
        results.push({ name, status: 'PASS', missingTranslations: [...missingTranslations] });
        console.log('PASS', name, ...missingTranslations);
    } catch (error) {
        results.push({ name, status: 'FAIL', message: error.message, browserErrors: errors, missingTranslations: [...missingTranslations] });
        await capture(page, name + '-failed').catch(() => {});
        console.error('FAIL', name, error.stack);
    } finally {
        await context.close();
    }
}

async function login(page, pass) {
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(pass);
    await Promise.all([page.waitForURL(url => url.hash.startsWith('#/services')), page.locator('#submit-btn').click()]);
}

async function run() {
    await mkdir(artifactDir, { recursive: true });
    browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH, args: ['--unsafely-treat-insecure-origin-as-secure=' + app]
    });

    await scenario('01-login-setup', async (page, context) => {
        const status = await fetch(app + '/api/auth/status').then(response => response.json());
        if (!status.needs_setup) assert(process.env.KONGY_E2E_PASSWORD, 'Set the credentials for the existing test account.');
        await page.goto(app + '/login.html');
        await page.locator('#locale-select').selectOption('en-US');
        await page.locator('html[lang="en-US"]').waitFor();
        await page.locator('#locale-select').selectOption('pt-BR');
        await page.locator('html[lang="pt-BR"]').waitFor();
        if (status.needs_setup) {
            await page.locator('#kong_url').waitFor();
            await page.locator('#username').fill(username);
            await page.locator('#password').pressSequentially('short');
            await page.locator('#submit-btn').click();
            assert(await page.locator('#password').evaluate(input => input.validity.tooShort));
        } else {
            await page.locator('#username').fill(username);
            await page.locator('#password').fill('incorrect-qa-password');
            await page.locator('#submit-btn').click();
            await page.locator('#error-message.visible').waitFor();
        }
        await login(page, password);
        storageState = await context.storageState();
        session = await page.evaluate(() => localStorage.getItem('kongy_auth_token'));
        assert(session);
    });
    assert(storageState, 'Login failed, cannot continue authenticated flows.');
    const upstreamUrl = process.env.KONGY_E2E_UPSTREAM_URL || 'http://kongy-qa-mock';
    const upstream = new URL(upstreamUrl);
    const echoUrl = new URL('/anything', upstreamUrl).href;
    service = await call('/services', 'POST', { name: prefix, url: echoUrl });

    await scenario('02-dashboard', async page => {
        await page.goto(app + '/#/dashboard');
        await page.locator('#view-dashboard').waitFor();
        await page.getByText(/^Kong 3\./).waitFor();
        const [response] = await Promise.all([
            page.waitForResponse(res => new URL(res.url()).pathname === '/api/kong/status'),
            page.locator('#refreshDashboardBtn').click()
        ]);
        assert(response.ok());
        for (const id of ['dashTotalRequests', 'dashActiveServices', 'dashTotalRoutes', 'dashPluginsCount']) {
            await page.waitForFunction(id => /^\d+$/.test(document.getElementById(id)?.textContent || ''), id);
        }
        await capture(page, 'dashboard');
        await nav(page, 'services');
        await nav(page, 'dashboard');
    });

    await scenario('03-services', async page => {
        await page.goto(app);
        await page.locator('#refreshServicesBtn').click();
        await page.locator('#addServiceBtn').click();
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'svc_name');
        await page.locator('#saveServiceBtn').focus();
        await page.keyboard.press('Tab');
        assert(await page.locator('#serviceModal .modal-header button').evaluate(button => document.activeElement === button));
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'saveServiceBtn');
        await page.keyboard.press('Escape');
        await page.locator('#serviceModal').waitFor({ state: 'hidden' });
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'addServiceBtn');
        await page.locator('#addServiceBtn').click();
        await page.locator('#saveServiceBtn').click();
        await page.locator('#svc_name.is-invalid').waitFor();
        await close(page, 'serviceModal', true);
        await page.locator('#addServiceBtn').click();
        const options = await page.locator('#svc_protocol option').evaluateAll(elements => elements.map(element => element.value));
        for (const protocol of options) await page.locator('#svc_protocol').selectOption(protocol);
        await page.locator('#svc_protocol').selectOption('http');
        const name = prefix + '-edited-service';
        await page.locator('#svc_name').fill(name);
        await page.locator('#svc_host').fill(upstream.hostname);
        await page.locator('#svc_port').fill(upstream.port || '80');
        await page.locator('#svc_path').fill('/anything');
        await page.locator('#svc_retries').fill('0');
        await page.locator('#svc_connect_timeout').fill('1000');
        await page.locator('#svc_write_timeout').fill('1100');
        await page.locator('#svc_read_timeout').fill('1200');
        await page.locator('#svc_tags').fill('qa, smoke');
        const created = await save(page, '#saveServiceBtn', '#serviceModal', '/services');
        assert.equal(created.retries, 0);
        await page.locator('#serviceSearch').fill(name);
        const card = page.locator('.service-card').filter({ hasText: name });
        await card.locator('.svc-edit').click();
        await page.locator('#svc_read_timeout').fill('1500');
        assert.equal((await save(page, '#saveServiceBtn', '#serviceModal', '/services/' + created.id, 'PATCH')).read_timeout, 1500);
        await card.click();
        await page.locator('#view-routes').waitFor();
        await page.locator('#editServiceContextBtn').click();
        await close(page, 'serviceModal');
        await page.locator('#servicePluginsBtn').click();
        await page.locator('#pluginsModal').waitFor();
        await close(page, 'pluginsModal', true);
        await page.locator('#closeServiceContextBtn').click();
        await page.locator('#view-services').waitFor();
        await card.locator('.svc-delete').click();
        await confirm(page);
        await card.waitFor({ state: 'hidden' });
        await call('/services/' + created.id, 'GET', undefined, 404);
    });

    await scenario('04-routes-actions', async page => {
        await goRoutes(page);
        await page.locator('#refreshRoutesBtn').click();
        const download = page.waitForEvent('download');
        await page.locator('#downloadImportExampleBtn').click();
        assert(JSON.parse(await readFile(await (await download).path(), 'utf8')).routes[0].plugins.length);
        const create = async (suffix, routePath) => {
            await page.locator('#addRouteBtn').click();
            await page.locator('#input_name').fill(prefix + suffix);
            await page.locator('#input_paths').fill(routePath);
            await page.locator('#input_methods').fill('GET');
            await page.locator('#input_strip_path').uncheck();
            await page.locator('#input_preserve_host').check();
            const route = await save(page, '#saveRouteBtn', '#editModal', '/routes');
            assert.equal(route.strip_path, false);
            assert.equal(route.preserve_host, true);
            return route;
        };
        await page.locator('#addRouteBtn').click();
        await page.locator('#saveRouteBtn').click();
        await page.locator('#input_name.is-invalid').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#editModal').waitFor({ state: 'hidden' });
        const one = await create('-one', pathFor('one'));
        const two = await create('-two', pathFor('two'));
        for (const name of ['name', 'paths', 'plugins']) {
            const header = page.locator(`th[data-sort="${name}"]`);
            await header.locator('button').click();
            assert(await header.getAttribute('aria-sort'));
            await header.locator('button').click();
        }
        const method = page.locator('#routeMethodFilter');
        const methods = await method.locator('option').evaluateAll(elements => elements.map(element => element.value));
        for (const value of methods) {
            await method.selectOption(value);
            assert.equal(await page.locator('#routesTable .route-check').count(), !value || value === 'GET' ? 2 : 0);
        }
        await page.locator('#clearRouteFilters').click();
        await page.locator('#routePluginFilter').selectOption('no');
        assert.equal(await page.locator('#routesTable .route-check').count(), 2);
        await page.locator('#clearRouteFilters').click();
        const row = page.locator('#routesTable tbody tr').filter({ hasText: one.name });
        await row.locator('.action-copy').click();
        await page.waitForFunction(async () => (await navigator.clipboard.readText()).startsWith('{'));
        const clipboard = await page.evaluate(() => navigator.clipboard.readText());
        assert.equal(JSON.parse(clipboard).id, one.id);
        await page.locator('#selectAllRoutes').check();
        await page.locator('#pluginBatchBtn').click();
        await page.locator('#pluginSelect').selectOption('cors');
        await page.locator('#addPluginBtn').click();
        await page.locator('#pluginConfigModal').waitFor();
        await page.locator('#plg_origins').fill('https://example.invalid');
        await page.locator('#savePluginConfigBtn').click();
        await page.locator('#pluginsModal').waitFor({ state: 'hidden' });
        assert.equal((await call('/routes/' + one.id + '/plugins')).data[0].name, 'cors');
        assert.equal((await call('/routes/' + two.id + '/plugins')).data[0].name, 'cors');
        await page.locator('#selectAllRoutes').check();
        await page.locator('#pluginBatchBtn').click();
        await page.locator('#pluginSelect').selectOption('cors');
        await page.locator('#addPluginBtn').click();
        await page.locator('#savePluginConfigBtn').click();
        await page.getByText(/Falha em 2 rota/).waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#pluginConfigModal').waitFor({ state: 'hidden' });
        await page.locator('#pluginsModal').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#pluginsModal').waitFor({ state: 'hidden' });
        await row.locator('.action-del').click();
        await page.locator('.swal2-cancel').click();
        assert.equal((await call('/routes/' + one.id)).id, one.id);
        await row.locator('.action-del').click();
        await confirm(page);
        await row.waitFor({ state: 'hidden' });
        await page.locator('#selectAllRoutes').check();
        await page.locator('#deleteSelectedBtn').click();
        await confirm(page);
        await page.locator('#routesTable .route-check').waitFor({ state: 'hidden' });
        await call('/routes/' + two.id, 'GET', undefined, 404);
    });

    await scenario('04b-copy-and-clone', async page => {
        const source = await call('/routes', 'POST', {
            name: prefix + '-source', paths: [pathFor('source')], methods: ['GET'],
            strip_path: false, tags: ['qa'], service: { id: service.id }
        });
        const target = await call('/routes', 'POST', {
            name: prefix + '-destination', paths: [pathFor('destination')], service: { id: service.id }
        });
        const config = { methods: ['GET', 'POST'], origins: ['https://qa.invalid'], max_age: 123 };
        await call('/plugins', 'POST', { name: 'cors', route: { id: source.id }, enabled: false, config });
        await call('/plugins', 'POST', { name: 'cors', route: { id: target.id }, config: { max_age: 99 } });
        await goRoutes(page);
        const row = route => page.locator('#routesTable tbody tr').filter({ hasText: route.name });
        const chooseSource = async () => {
            await row(target).locator('.action-copy-plugins').click();
            await page.locator('#routeCopySource option').first().waitFor({ state: 'attached' });
            await page.locator('#routeCopySearch').fill('unmatched');
            assert(await page.locator('.swal2-confirm').isDisabled());
            await page.locator('#routeCopySearch').fill(source.name);
            assert.equal(await page.locator('#routeCopySource').inputValue(), source.id);
            await page.locator('.swal2-confirm').click();
            await page.locator('[name="route-copy-plugin"]').waitFor();
        };
        await chooseSource();
        await page.locator('[name="route-copy-plugin"]').uncheck();
        await page.locator('.swal2-confirm').click();
        await page.locator('.swal2-validation-message').waitFor();
        await page.locator('.swal2-cancel').click();
        await chooseSource();
        await page.locator('.swal2-confirm').click();
        await page.locator('.swal2-success').waitFor();
        await confirm(page);
        assert.equal((await call('/routes/' + target.id + '/plugins')).data[0].config.max_age, 99);
        await chooseSource();
        await page.locator('#routeCopyOverwrite').check();
        await capture(page, 'route-copy');
        await page.locator('.swal2-confirm').click();
        await page.locator('.swal2-success').waitFor();
        await confirm(page);
        const copied = (await call('/routes/' + target.id + '/plugins')).data[0];
        assert.equal(copied.enabled, false);
        assert.deepEqual(copied.config.origins, config.origins);
        assert.equal(copied.config.max_age, 123);

        await row(source).locator('.action-clone-route').click();
        await page.locator('#routeCopySource option').first().waitFor({ state: 'attached' });
        assert.equal(await page.locator('#routeCopySource').inputValue(), source.id);
        await page.locator('.swal2-confirm').click();
        await page.locator('#routeCloneName').fill(source.name);
        await page.locator('.swal2-confirm').click();
        await page.locator('.swal2-validation-message').waitFor();
        const cloneName = prefix + '-cloned';
        await page.locator('#routeCloneName').fill(cloneName);
        await page.locator('#routeClonePaths').fill(pathFor('cloned'));
        await capture(page, 'route-clone');
        await page.locator('.swal2-confirm').click();
        await page.locator('.swal2-success').waitFor();
        await confirm(page);
        const created = await call('/routes/' + cloneName);
        assert.deepEqual(created.paths, [pathFor('cloned')]);
        assert.deepEqual(created.methods, source.methods);
        assert.deepEqual(created.tags, source.tags);
        assert.equal(created.strip_path, source.strip_path);
        const cloned = (await call('/routes/' + created.id + '/plugins')).data[0];
        assert.deepEqual(cloned.config, copied.config);
        assert.equal(cloned.enabled, false);
        await page.locator('#servicePluginsBtn').click();
        await page.locator('#copyPluginsFromRouteBtn').click();
        await page.locator('.swal2-select').selectOption(source.id);
        await page.locator('.swal2-confirm').click();
        await page.locator('[name="plugin_to_copy"]').waitFor();
        await confirm(page);
        await page.locator('#pluginsList .plugin-item').filter({ hasText: 'cors' }).waitFor();
        await close(page, 'pluginsModal', true);
        for (const route of [source, target, created]) await call('/routes/' + route.id, 'DELETE');
        const servicePlugin = (await call('/services/' + service.id + '/plugins')).data[0];
        await call('/plugins/' + servicePlugin.id, 'DELETE');
    });

    await scenario('05-consumers', async page => {
        await page.goto(app);
        await nav(page, 'consumers');
        await page.locator('#refreshConsumersBtn').click();
        await page.locator('#addConsumerBtn').click();
        await page.locator('#saveConsumerBtn').click();
        await page.locator('#consumer_username.is-invalid').waitFor();
        await close(page, 'consumerModal');
        await page.locator('#addConsumerBtn').click();
        const name = prefix + '-consumer';
        await page.locator('#consumer_username').fill(name);
        await page.locator('#consumer_custom_id').fill(prefix + '-crm');
        await page.locator('#consumer_tags').fill('qa');
        const consumer = await save(page, '#saveConsumerBtn', '#consumerModal', '/consumers');

        await page.locator('#consumerSearch').fill(name);
        await page.locator('#consumersTable tbody tr').filter({ hasText: name }).locator('.action-details').click();
        await page.locator('#view-consumer-details').waitFor();
        await page.locator('#edit_consumer_tags').fill('updated');
        await save(page, '#updateConsumerBtn', null, '/consumers/' + consumer.id, 'PATCH');
        assert.deepEqual((await call('/consumers/' + consumer.id)).tags, ['updated']);

        await page.locator('[data-target="tab-consumer-groups"]').click();
        await page.locator('#addAclBtn').click();
        await page.locator('#saveAclBtn').click();
        await page.locator('#acl_group.is-invalid').waitFor();
        await page.locator('#acl_group').fill('qa-group');
        const acl = await save(page, '#saveAclBtn', '#aclModal', `/consumers/${consumer.id}/acls`);
        await page.locator('.acl-edit-btn').click();
        await page.locator('#acl_group').fill('qa-updated');
        await save(page, '#saveAclBtn', '#aclModal', `/consumers/${consumer.id}/acls/${acl.id}`, 'PATCH');
        await page.locator('.acl-delete-btn').click();
        await confirm(page);
        await page.locator('.acl-delete-btn').waitFor({ state: 'hidden' });

        await page.locator('[data-target="tab-consumer-credentials"]').click();
        for (const [type, fields, edited, field] of [
            ['basic-auth', { username: prefix, password: 'qa-credential-secret' }, 'changed-secret', 'password'],
            ['key-auth', { key: prefix + '-key' }, prefix + '-new-key', 'key'],
            ['jwt', { key: prefix + '-jwt', secret: 'qa-jwt-secret' }, 'qa-jwt-new-secret', 'secret'],
            ['hmac-auth', { username: prefix, secret: 'qa-hmac-secret' }, 'qa-hmac-new-secret', 'secret'],
            ['oauth2', { name: 'local client', redirect_uris: 'https://client.invalid/callback' }, 'renamed client', 'name']
        ]) {
            await page.locator(`[data-cred="${type}"]`).click();
            await page.locator('#addCredentialBtn').click();
            for (const [key, value] of Object.entries(fields)) await page.locator('#cred_' + key).fill(value);
            const credentialPath = `/consumers/${consumer.id}/${type}`;
            const credential = await save(page, '#saveCredentialBtn', '#credentialModal', credentialPath);
            await page.locator('.cred-edit-btn').click();
            await page.locator('#cred_' + field).fill(edited);
            await save(page, '#saveCredentialBtn', '#credentialModal', credentialPath + '/' + credential.id, 'PATCH');
            await page.locator('.cred-delete-btn').click();
            await confirm(page);
            await page.locator('.cred-delete-btn').waitFor({ state: 'hidden' });
        }

        await page.locator('[data-target="tab-consumer-plugins"]').click();
        await page.locator('#addConsumerPluginBtn').click();
        await page.locator('#pluginSelect').selectOption('request-termination');
        await page.locator('#addPluginBtn').click();
        await page.locator('#plg_status_code').fill('418');
        const plugin = await save(page, '#savePluginConfigBtn', '#pluginConfigModal', '/plugins');
        assert.equal(plugin.consumer.id, consumer.id);
        await close(page, 'pluginsModal', true);
        await page.locator('#consumerPluginsTable .plugin-toggle-btn').click();
        await page.waitForFunction(() => document.querySelector('#consumerPluginsTable .plugin-toggle-btn')?.dataset.enabled === 'false');
        assert.equal((await call('/plugins/' + plugin.id)).enabled, false);
        await page.locator('#consumerPluginsTable .plugin-delete-btn').click();
        await confirm(page);
        await page.locator('#consumerPluginsTable .plugin-delete-btn').waitFor({ state: 'hidden' });

        await capture(page, 'consumer');
        await page.locator('#backToConsumersBtn').click();
        await page.locator('#consumersTable tbody tr').filter({ hasText: name }).locator('.action-del').click();
        await confirm(page);
        await page.getByText(name, { exact: true }).waitFor({ state: 'hidden' });
        await call('/consumers/' + consumer.id, 'GET', undefined, 404);
    });

    if (proxy) await scenario('05b-authentication-at-proxy', async () => {
        const consumer = await call('/consumers', 'POST', { username: prefix + '-proxy-consumer' });
        const authenticate = async (name, credentials, headers) => {
            const route = await call('/routes', 'POST', { service: { id: service.id }, paths: [pathFor(name)] });
            await call(`/consumers/${consumer.id}/${name}`, 'POST', credentials);
            await call('/plugins', 'POST', { name, route: { id: route.id } });
            const url = proxy + pathFor(name);
            try {
                await checkProxy(name, async () => {
                    assert.equal((await fetch(url)).status, 401);
                    const authenticated = await fetch(url, { headers });
                    assert.equal(authenticated.status, 200, 'Valid credential rejected');
                    const echoed = await authenticated.json();
                    assert.equal(Object.entries(echoed.headers).find(([key]) =>
                        key.toLowerCase() === 'x-consumer-username')?.[1]?.[0], consumer.username);
                });
                exercisedAtProxy.push(name);
            } finally {
                await call('/routes/' + route.id, 'DELETE');
            }
        };
        try {
            const key = randomUUID();
            const secret = randomUUID();
            await authenticate('basic-auth', { username: key, password: secret },
                { Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64') });
            await authenticate('key-auth', { key }, { apikey: key });
            const jwt = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
                Buffer.from(JSON.stringify({ iss: key, exp: Math.floor(Date.now() / 1000) + 90 })).toString('base64url')].join('.');
            const signature = createHmac('sha256', secret).update(jwt).digest('base64url');
            await authenticate('jwt', { key, secret, algorithm: 'HS256' }, { Authorization: 'Bearer ' + jwt + '.' + signature });
        } finally {
            await call('/consumers/' + consumer.id, 'DELETE');
        }
    });

    await scenario('06-upstreams', async page => {
        await page.goto(app);
        await nav(page, 'upstreams');
        await page.locator('#refreshUpstreamsBtn').click();
        await page.locator('#addUpstreamBtn').click();
        await page.locator('#saveUpstreamBtn').click();
        await page.locator('#upstream_name.is-invalid').waitFor();
        await close(page, 'upstreamModal', true);
        const name = prefix + '-upstream';
        await page.locator('#addUpstreamBtn').click();
        await page.locator('#upstream_name').fill(name);
        await page.locator('#upstream_slots').fill('200');
        await page.locator('#upstream_tags').fill('qa, smoke');
        const upstream = await save(page, '#saveUpstreamBtn', '#upstreamModal', '/upstreams');
        await page.locator('#upstreamSearch').fill(name);
        const row = page.locator('#upstreamsTable tbody tr').filter({ hasText: name });
        for (const algorithm of ['consistent-hashing', 'least-connections', 'latency', 'round-robin']) {
            await row.locator('.upstream-edit').click();
            await page.locator('#upstream_name').waitFor();
            await page.locator('#upstream_algorithm').selectOption(algorithm);
            assert.equal((await save(page, '#saveUpstreamBtn', '#upstreamModal', '/upstreams/' + upstream.id, 'PATCH')).algorithm, algorithm);
        }
        await row.locator('.upstream-targets').click();
        await page.locator('#addTargetBtn').click();
        await page.locator('#target_target.is-invalid').waitFor();
        await page.locator('#target_target').fill(upstream.hostname + ':' + (upstream.port || '80'));
        await page.locator('#target_weight').fill('0');
        await page.locator('#target_tags').fill('qa');
        const target = await save(page, '#addTargetBtn', null, `/upstreams/${upstream.id}/targets`);
        assert.equal(target.weight, 0);
        await page.locator('.target-del').click();
        await confirm(page);
        await page.locator('.target-del').waitFor({ state: 'hidden' });
        assert.equal((await call(`/upstreams/${upstream.id}/targets`)).data.length, 0);
        await close(page, 'targetsModal');
        await capture(page, 'upstreams');
        await row.locator('.upstream-del').click();
        await confirm(page);
        await row.waitFor({ state: 'hidden' });
    });

    await scenario('07-certificates', async page => {
        const cert = await readFile(process.env.KONGY_E2E_CERT || join(artifactDir, 'qa.pem'), 'utf8');
        const key = await readFile(process.env.KONGY_E2E_KEY || join(artifactDir, 'qa.key'), 'utf8');
        await page.goto(app);
        await nav(page, 'certificates');
        await page.locator('#refreshCertificatesBtn').click();
        await page.locator('#addCertificateBtn').click();
        await page.locator('#saveCertificateBtn').click();
        await page.locator('#certificate_cert.is-invalid').waitFor();
        await page.locator('#certificate_cert').fill(cert);
        await page.locator('#certificate_key').fill(key);
        const sni = prefix + '.invalid';
        await page.locator('#certificate_snis').fill(sni);
        await page.locator('#certificate_tags').fill('qa');
        const certificate = await save(page, '#saveCertificateBtn', '#certificateModal', '/certificates');
        await page.locator('#certificateSearch').fill(sni);
        let row = page.locator('#certificatesTable tbody tr').filter({ hasText: sni });
        await row.locator('.cert-edit').click();
        await page.locator('#certificate_snis').fill('next-' + sni);
        await page.locator('#certificate_tags').fill('edited');
        await save(page, '#saveCertificateBtn', '#certificateModal', '/certificates/' + certificate.id, 'PATCH');
        assert.equal((await call('/snis/next-' + sni)).certificate.id, certificate.id);
        row = page.locator('#certificatesTable tbody tr').filter({ hasText: 'next-' + sni });
        await capture(page, 'certificates');
        await row.locator('.cert-del').click();
        await confirm(page);
        await row.waitFor({ state: 'hidden' });
        await call('/certificates/' + certificate.id, 'GET', undefined, 404);
    });

    await scenario('08-plugin-catalog', async page => {
        await goRoutes(page);
        const route = await call('/routes', 'POST', { name: prefix + '-plugin-qa', paths: [pathFor('plugins')],
            service: { id: service.id } });
        await page.locator('#refreshRoutesBtn').click();
        await page.locator('#routesTable tbody tr').filter({ hasText: route.name }).locator('.route-action-cell .action-plugins').click();
        await page.locator('#pluginSelect option:not([value=""])').first().waitFor({ state: 'attached' });
        await page.locator('#addPluginBtn').click();
        await page.locator('#pluginSelect.is-invalid').waitFor();
        const names = await page.locator('#pluginSelect option:not([value=""])').evaluateAll(options => options.map(option => option.value));
        for (const name of names) {
            await page.locator('#pluginSelect').selectOption(name);
            const [response] = await Promise.all([
                page.waitForResponse(res => new URL(res.url()).pathname === '/api/kong/schemas/plugins/' + name),
                page.locator('#addPluginBtn').click()
            ]);
            const schema = await response.json();
            assert(response.ok() && !schema.error, name + ' schema');
            await page.locator('#pluginConfigModal').waitFor();
            assert.equal(await page.locator('#pluginConfigName').textContent(), name);
            const expectedConfig = schema.fields.find(field => field.config)?.config?.fields;
            if (expectedConfig?.some(field => Object.values(field).some(meta => meta.type !== 'record' && !meta.auto))) {
                await page.locator('#pluginConfigForm .plugin-config-field').first().waitFor();
            }
            schemas.push(name);
            await close(page, 'pluginConfigModal', true);
        }
        for (const [name, fields] of [
            ['cors', { origins: 'https://qa.invalid', max_age: '60' }],
            ['rate-limiting', { minute: '12', policy: 'local' }],
            ['request-termination', { status_code: '418', message: 'QA response' }],
            ['proxy-cache', { strategy: 'memory', content_type: 'application/json; charset=utf-8' }],
            ['request-transformer', { add_headers: 'X-QA:yes' }],
            ['correlation-id', { header_name: 'X-QA-Correlation' }]
        ]) {
            await page.locator('#pluginSelect').selectOption(name);
            await page.locator('#addPluginBtn').click();
            for (const [field, value] of Object.entries(fields)) {
                const control = page.locator('#plg_' + field);
                if (await control.evaluate(element => element.tagName === 'SELECT')) await control.selectOption(value);
                else await control.fill(value);
            }
            const plugin = await save(page, '#savePluginConfigBtn', '#pluginConfigModal', '/plugins');
            if (proxy) await checkProxy(name, async () => {
                const get = (options, query = '') => fetch(proxy + pathFor('plugins') + query, options);
                if (name === 'cors') {
                    assert.equal((await get({ headers: { Origin: 'https://qa.invalid' } })).headers.get('access-control-allow-origin'), 'https://qa.invalid');
                } else if (name === 'rate-limiting') {
                    const response = await get();
                    const limit = response.headers.get('x-ratelimit-limit-minute') || response.headers.get('ratelimit-limit');
                    assert.equal(limit, '12', `Proxy responded with HTTP ${response.status}`);
                } else if (name === 'request-termination') {
                    const response = await get();
                    assert.equal(response.status, 418);
                    assert.equal((await response.json()).message, 'QA response');
                } else if (name === 'proxy-cache') {
                    const query = '?qa=' + randomUUID();
                    assert.equal((await get(undefined, query)).headers.get('x-cache-status'), 'Miss');
                    assert.equal((await get(undefined, query)).headers.get('x-cache-status'), 'Hit');
                } else if (name === 'request-transformer') {
                    const { headers } = await (await get()).json();
                    assert.equal(Object.entries(headers).find(([key]) => key.toLowerCase() === 'x-qa')?.[1]?.[0], 'yes');
                } else if (name === 'correlation-id') {
                    const { headers } = await (await get()).json();
                    assert(Object.keys(headers).some(key => key.toLowerCase() === 'x-qa-correlation'));
                }
                exercisedAtProxy.push(name);
            });
            const item = page.locator('#pluginsList .plugin-item').filter({ hasText: plugin.id });
            await item.locator('.plugin-edit-btn').click();
            await page.locator('#pluginConfigModal').waitFor();
            await save(page, '#savePluginConfigBtn', '#pluginConfigModal', '/plugins/' + plugin.id, 'PATCH');
            await item.locator('.toggle-slider').click();
            await page.locator(`[data-plugin-id="${plugin.id}"] .badge-danger`).waitFor();
            assert.equal((await call('/plugins/' + plugin.id)).enabled, false);
            await item.locator('.plugin-delete-btn').click();
            await confirm(page);
            await item.waitFor({ state: 'hidden' });
            await call('/plugins/' + plugin.id, 'GET', undefined, 404);
            enabledInLab.push(name);
        }
        await close(page, 'pluginsModal', true);
    });

    await scenario('08b-mobile-views', async page => {
        await page.setViewportSize({ width: 390, height: 844 });
        for (const name of ['services', 'dashboard', 'consumers', 'upstreams', 'certificates']) {
            await page.goto(app + '/#/' + name);
            const view = page.locator('#view-' + name);
            await view.waitFor();
            await view.locator('h1').waitFor();
            if (name !== 'dashboard') {
                assert(await view.locator('.view-toolbar .btn-primary').evaluate(element => {
                    const bounds = element.getBoundingClientRect();
                    return bounds.left >= 0 && bounds.right <= innerWidth;
                }));
            }
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (name === 'services') {
                const card = view.locator('.service-card').filter({ hasText: service.name });
                const edit = card.locator('.svc-edit');
                assert.equal(await edit.evaluate(button => getComputedStyle(button.parentElement).opacity), '1');
                await edit.click();
                await page.locator('#serviceModal').waitFor();
                assert(await page.locator('#serviceModal .modal-content').evaluate(element => element.getBoundingClientRect().width <= innerWidth));
                await close(page, 'serviceModal');
            }
            await capture(page, 'mobile-' + name);
        }
    });

    await scenario('09-settings-and-session', async page => {
        await page.goto(app);
        await page.locator('#settingsBtn').click();
        const url = page.locator('#conf_kong_url');
        await page.waitForFunction(() => !!document.querySelector('#conf_kong_url')?.value);
        const original = await url.inputValue();
        await url.fill('');
        await page.locator('#saveSettingsBtn').click();
        await page.locator('#conf_kong_url.is-invalid').waitFor();
        await url.fill('http://not-configured.invalid');
        await Promise.all([
            page.waitForResponse(res => res.status() === 400 && res.url().endsWith('/config/connection')),
            page.locator('#saveSettingsBtn').click()
        ]);
        await url.fill(original);
        await page.locator('#saveSettingsBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });

        await page.locator('#settingsBtn').click();
        await page.locator('[data-target="settings-security"]').click();
        await page.locator('#changePasswordBtn').click();
        await page.locator('#currentPassword.is-invalid').waitFor();
        await page.locator('#currentPassword').fill(password);
        await page.locator('#newPassword').fill(password + '-updated');
        await page.locator('#confirmPassword').fill('different-password');
        await page.locator('#changePasswordBtn').click();
        await page.locator('#confirmPassword').fill(password + '-updated');
        await Promise.all([page.waitForURL('**/login.html'), page.locator('#changePasswordBtn').click()]);
        const expired = await fetch(app + '/api/auth/me', { headers: { Authorization: 'Bearer ' + session } });
        assert.equal(expired.status, 401);
        await login(page, password + '-updated');
        await page.locator('#settingsBtn').click();
        await page.locator('[data-target="settings-security"]').click();
        await page.locator('#currentPassword').fill(password + '-updated');
        await page.locator('#newPassword').fill(password);
        await page.locator('#confirmPassword').fill(password);
        await Promise.all([page.waitForURL('**/login.html'), page.locator('#changePasswordBtn').click()]);
        await login(page, password);
        await Promise.all([page.waitForURL('**/login.html'), page.locator('#logoutBtn').click()]);
    });
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    await browser?.close();
    await writeFile(join(artifactDir, 'application-results.json'), JSON.stringify({ results, schemas, enabledInLab, exercisedAtProxy }, null, 2));
    if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
});
