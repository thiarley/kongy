import Swal from 'sweetalert2';
import { api } from '../services/api';
import { i18n } from '../services/i18n';
import type { Plugin, Route } from '../types/kong';
import { escapeHtml, showToast } from '../utils';

const t = (key: string, params?: Record<string, string | number>) => i18n.t(`route_copy.${key}`, params);
const popup = {
    width: 'min(680px, 96vw)',
    customClass: { popup: 'route-import-popup' },
    showCancelButton: true,
    focusConfirm: false
};

function label(route: Route) {
    return route.name || route.id;
}

async function chooseSource(target: Route, clone: boolean) {
    const serviceId = api.getServiceId();
    const { routes, plugins } = await api.getRouteInventory(serviceId);
    const namesByRoute = new Map<string, string[]>();
    for (const plugin of plugins || []) {
        if (!plugin.route) continue;
        const names = namesByRoute.get(plugin.route.id) || [];
        names.push(plugin.name);
        namesByRoute.set(plugin.route.id, names);
    }

    const candidates = routes.filter(route =>
        (clone && route.id === target.id) ||
        (route.id !== target.id && namesByRoute.has(route.id))
    ).sort((first, second) => label(first).localeCompare(label(second)));
    if (!candidates.length) throw new Error(t(plugins === null ? 'plugins_unavailable' : 'no_sources'));

    const { value } = await Swal.fire<string>({
        ...popup,
        titleText: t(clone ? 'clone_title' : 'copy_title'),
        html: `
            <div class="route-copy-form">
                ${clone ? '' : `<p>${escapeHtml(t('destination', { name: label(target) }))}</p>`}
                <label for="routeCopySearch">${t('search')}</label>
                <input type="search" class="form-control" id="routeCopySearch">
                <label for="routeCopySource">${t('source')}</label>
                <select class="form-control route-copy-select" id="routeCopySource" size="${Math.min(6, Math.max(2, candidates.length))}"></select>
                <div id="routeCopyMatches" class="text-muted small" aria-live="polite"></div>
            </div>`,
        confirmButtonText: t('next'),
        cancelButtonText: i18n.t('actions.cancel'),
        didOpen: element => {
            const search = element.querySelector<HTMLInputElement>('#routeCopySearch')!;
            const select = element.querySelector<HTMLSelectElement>('#routeCopySource')!;
            const status = element.querySelector<HTMLElement>('#routeCopyMatches')!;
            const render = (preferred = select.value) => {
                const query = search.value.trim().toLowerCase();
                const filtered = candidates.filter(route => [
                    label(route), route.id, ...(route.paths || []), ...(namesByRoute.get(route.id) || [])
                ].join(' ').toLowerCase().includes(query));
                select.replaceChildren(...filtered.map(route => {
                    const names = namesByRoute.get(route.id) || [];
                    return new Option(t('route_option', { name: label(route), count: names.length }), route.id);
                }));
                select.value = filtered.some(route => route.id === preferred) ? preferred : filtered[0]?.id || '';
                status.textContent = filtered.length ? '' : t('no_matches');
                const confirm = Swal.getConfirmButton();
                if (confirm) confirm.disabled = !select.value;
            };
            search.addEventListener('input', () => render());
            render(clone ? target.id : '');
            search.focus();
        },
        preConfirm: () => Swal.getHtmlContainer()?.querySelector<HTMLSelectElement>('#routeCopySource')?.value
    });
    const source = candidates.find(route => route.id === value);
    return source ? { serviceId, source } : null;
}

function describePlugin(plugin: Plugin) {
    const scopes = [plugin.service?.id, plugin.consumer?.id].filter(Boolean);
    return `<strong>${escapeHtml(plugin.name)}</strong>
        <span class="text-muted small">${plugin.enabled ? i18n.t('plugins.enabled') : i18n.t('plugins.disabled')}</span>
        ${scopes.length ? `<code title="${escapeHtml(scopes.join(', '))}">${escapeHtml(scopes.map(id => id?.slice(0, 8)).join(' · '))}</code>` : ''}`;
}

interface CopyResult {
    label: string;
    status: 'copied' | 'created' | 'failed';
    created: number;
    updated: number;
    skipped: number;
    plugins: number;
    message?: string;
    recovery?: string;
}

const applyOptions = {
    showLoaderOnConfirm: true,
    allowOutsideClick: () => !Swal.isLoading(),
    allowEscapeKey: () => !Swal.isLoading()
};

async function applyCopy(serviceId: string, endpoint: string, payload: object): Promise<CopyResult | false> {
    try {
        if (api.getServiceId() !== serviceId) throw new Error(t('wrong_service'));
        return await api.fetchKong('POST', endpoint, payload);
    } catch (error) {
        Swal.showValidationMessage(escapeHtml(copyError(error)));
        return false;
    }
}

async function complete(result: CopyResult, refresh: () => Promise<void>, success: string) {
    await refresh();
    if (result.status === 'failed') {
        await Swal.fire({
            titleText: t('failed'),
            text: `${result.message || ''} ${i18n.t(`route_import.${result.recovery || 'uncertain'}`)}`,
            icon: 'error',
            customClass: popup.customClass
        });
        return;
    }
    await Swal.fire({
        titleText: t('result'),
        text: success,
        icon: 'success',
        confirmButtonText: i18n.t('actions.close'),
        customClass: popup.customClass
    });
}

function copyError(error: unknown) {
    const message = error instanceof Error ? error.message : i18n.t('messages.error');
    return message.startsWith('route_copy_') ? t(message.slice('route_copy_'.length)) : message;
}

export async function copyPluginsToRoute(target: Route, refresh: () => Promise<void>) {
    try {
        const selection = await chooseSource(target, false);
        if (!selection) return;
        const { serviceId, source } = selection;
        const { data: plugins } = await api.getPlugins(source.id);
        if (!plugins.length) throw new Error(t('no_sources'));

        const { value } = await Swal.fire<CopyResult>({
            ...popup,
            ...applyOptions,
            titleText: t('review_plugins'),
            html: `
                <div class="route-copy-form">
                    <p>${escapeHtml(t('summary', { source: label(source), target: label(target) }))}</p>
                    <div class="route-copy-plugins">${plugins.map(plugin => `
                        <label class="route-copy-plugin">
                            <input type="checkbox" value="${escapeHtml(plugin.id)}" name="route-copy-plugin" checked>
                            ${describePlugin(plugin)}
                        </label>`).join('')}</div>
                    <label class="route-copy-plugin">
                        <input type="checkbox" id="routeCopyOverwrite"> ${t('overwrite')}
                    </label>
                    <p class="text-muted small">${t('keep_other_plugins')}</p>
                </div>`,
            confirmButtonText: t('copy_action'),
            cancelButtonText: i18n.t('actions.cancel'),
            didOpen: element => {
                element.querySelector('.route-copy-form')?.addEventListener('change', () => Swal.resetValidationMessage());
            },
            preConfirm: () => {
                const element = Swal.getHtmlContainer();
                const ids = [...element?.querySelectorAll<HTMLInputElement>('[name="route-copy-plugin"]:checked') || []]
                    .map(input => input.value);
                if (!ids.length) {
                    Swal.showValidationMessage(t('select_plugins'));
                    return false;
                }
                return applyCopy(serviceId, '/route-copy/plugins', {
                    service_id: serviceId,
                    source_id: source.id,
                    target_id: target.id,
                    plugin_ids: ids,
                    overwrite: !!element?.querySelector<HTMLInputElement>('#routeCopyOverwrite')?.checked
                });
            }
        });
        if (value) await complete(value, refresh, t('copy_success', {
            created: value.created, updated: value.updated, skipped: value.skipped
        }));
    } catch (error) {
        showToast(copyError(error), 'error');
    }
}

export async function cloneRoute(target: Route, refresh: () => Promise<void>) {
    try {
        const selection = await chooseSource(target, true);
        if (!selection) return;
        const { serviceId, source } = selection;
        const { data: plugins } = await api.getPlugins(source.id);
        const originalPaths = (source.paths || []).join('\n');
        const { value } = await Swal.fire<CopyResult>({
            ...popup,
            ...applyOptions,
            titleText: t('review_clone'),
            html: `
                <div class="route-copy-form">
                    <p>${escapeHtml(t('clone_source', { name: label(source), count: plugins.length }))}</p>
                    <label for="routeCloneName">${i18n.t('routes.name')}</label>
                    <input type="text" class="form-control" id="routeCloneName" maxlength="255">
                    <label for="routeClonePaths">${i18n.t('routes.paths')}</label>
                    <textarea class="form-control" id="routeClonePaths" rows="3"></textarea>
                    <p class="text-muted small">${t('clone_help')}</p>
                    ${plugins.length ? `<div class="route-copy-plugins">${plugins.map(plugin =>
                        `<div class="route-copy-plugin">${describePlugin(plugin)}</div>`
                    ).join('')}</div>` : ''}
                </div>`,
            confirmButtonText: t('clone_action'),
            cancelButtonText: i18n.t('actions.cancel'),
            didOpen: element => {
                const name = element.querySelector<HTMLInputElement>('#routeCloneName')!;
                name.value = `${label(source).slice(0, 250)}-copy`;
                element.querySelector<HTMLTextAreaElement>('#routeClonePaths')!.value = originalPaths;
                element.querySelector('.route-copy-form')?.addEventListener('input', () => Swal.resetValidationMessage());
                name.focus();
                name.select();
            },
            preConfirm: () => {
                const element = Swal.getHtmlContainer();
                const name = element?.querySelector<HTMLInputElement>('#routeCloneName')?.value.trim();
                if (!name || name === source.name) {
                    Swal.showValidationMessage(t('new_name_required'));
                    return false;
                }
                const paths = element?.querySelector<HTMLTextAreaElement>('#routeClonePaths')?.value || '';
                return applyCopy(serviceId, '/route-copy/clone', {
                    service_id: serviceId,
                    source_id: source.id,
                    name,
                    ...(paths !== originalPaths ? { paths: paths.split('\n').map(path => path.trim()).filter(Boolean) } : {})
                });
            }
        });
        if (value) await complete(value, refresh, t('clone_success', { name: value.label, count: value.plugins }));
    } catch (error) {
        showToast(copyError(error), 'error');
    }
}
