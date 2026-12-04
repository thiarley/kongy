import Swal from 'sweetalert2';
import { api } from '../services/api';
import { i18n } from '../services/i18n';
import type { Plugin, Route } from '../types/kong';
import { escapeHtml, joinWithComma, parseCommaSeparated, showToast } from '../utils';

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

async function chooseSource(target: Route) {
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
        route.id !== target.id && namesByRoute.has(route.id)
    ).sort((first, second) => label(first).localeCompare(label(second)));
    if (!candidates.length) throw new Error(t(plugins === null ? 'plugins_unavailable' : 'no_sources'));

    const { value } = await Swal.fire<string>({
        ...popup,
        titleText: t('copy_title'),
        html: `
            <div class="route-copy-form">
                <p>${escapeHtml(t('destination', { name: label(target) }))}</p>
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
            render('');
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
        const selection = await chooseSource(target);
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
        const serviceId = api.getServiceId();
        const source = target.raw || target;
        const { data: plugins } = await api.getPlugins(source.id);
        const originalPaths = (source.paths || []).join('\n');
        const originalHosts = joinWithComma(source.hosts);
        const originalMethods = joinWithComma(source.methods);
        const originalProtocols = joinWithComma(source.protocols);
        const originalTags = joinWithComma(source.tags);
        const originalStripPath = source.strip_path !== false;
        const originalPreserveHost = source.preserve_host === true;

        const { value } = await Swal.fire<CopyResult>({
            ...popup,
            ...applyOptions,
            width: 'min(740px, 96vw)',
            titleText: t('review_clone'),
            html: `
                <div class="route-copy-form route-clone-form">
                    <p class="text-muted small">${escapeHtml(t('clone_source', { name: label(source), count: plugins.length }))}</p>
                    <div class="form-group">
                        <label for="routeCloneName">${escapeHtml(i18n.t('routes.name'))}</label>
                        <input type="text" class="form-control" id="routeCloneName" maxlength="255">
                    </div>
                    <div class="form-group">
                        <label for="routeCloneHosts">${escapeHtml(i18n.t('routes.hosts'))}</label>
                        <input type="text" class="form-control" id="routeCloneHosts" placeholder="api.example.org">
                    </div>
                    <div class="form-group">
                        <label for="routeClonePaths">${escapeHtml(i18n.t('routes.paths'))}</label>
                        <textarea class="form-control" id="routeClonePaths" rows="3"></textarea>
                        <small class="text-muted">${escapeHtml(t('clone_help'))}</small>
                    </div>
                    <div class="route-edit-columns">
                        <div class="form-group">
                            <label for="routeCloneMethods">${escapeHtml(i18n.t('routes.methods'))}</label>
                            <input type="text" class="form-control" id="routeCloneMethods" placeholder="GET, POST">
                            <small class="text-muted">${escapeHtml(i18n.t('routes.method_help'))}</small>
                        </div>
                        <div class="form-group">
                            <label>${escapeHtml(i18n.t('routes.options'))}</label>
                            <div class="route-clone-options">
                                <label class="checkbox-label">
                                    <input type="checkbox" id="routeCloneStripPath">
                                    <span>${escapeHtml(i18n.t('routes.strip_path'))}</span>
                                </label>
                                <label class="checkbox-label">
                                    <input type="checkbox" id="routeClonePreserveHost">
                                    <span>${escapeHtml(i18n.t('routes.preserve_host'))}</span>
                                </label>
                            </div>
                        </div>
                    </div>
                    <div class="route-edit-columns">
                        <div class="form-group">
                            <label for="routeCloneProtocols">${escapeHtml(i18n.t('routes.protocols'))}</label>
                            <input type="text" class="form-control" id="routeCloneProtocols" placeholder="http, https">
                        </div>
                        <div class="form-group">
                            <label for="routeCloneTags">${escapeHtml(i18n.t('routes.tags'))}</label>
                            <input type="text" class="form-control" id="routeCloneTags" placeholder="publico, api-v1">
                        </div>
                    </div>
                    ${plugins.length ? `
                        <div class="form-group">
                            <div class="route-clone-plugins-header">
                                <label>${escapeHtml(i18n.t('nav.plugins'))}</label>
                                <label class="checkbox-label small">
                                    <input type="checkbox" id="routeCloneAllPlugins" checked>
                                    <span>${escapeHtml(t('clone_toggle_all'))}</span>
                                </label>
                            </div>
                            <small class="text-muted">${escapeHtml(t('clone_plugins_help'))}</small>
                            <div class="route-copy-plugins">${plugins.map(plugin => `
                                <label class="route-copy-plugin">
                                    <input type="checkbox" value="${escapeHtml(plugin.id)}" name="route-clone-plugin" checked>
                                    ${describePlugin(plugin)}
                                </label>`).join('')}</div>
                        </div>` : ''}
                </div>`,
            confirmButtonText: t('clone_action'),
            cancelButtonText: i18n.t('actions.cancel'),
            didOpen: element => {
                const name = element.querySelector<HTMLInputElement>('#routeCloneName')!;
                name.value = `${label(source).slice(0, 250)}-copy`;
                element.querySelector<HTMLInputElement>('#routeCloneHosts')!.value = originalHosts;
                element.querySelector<HTMLTextAreaElement>('#routeClonePaths')!.value = originalPaths;
                element.querySelector<HTMLInputElement>('#routeCloneMethods')!.value = originalMethods;
                element.querySelector<HTMLInputElement>('#routeCloneProtocols')!.value = originalProtocols;
                element.querySelector<HTMLInputElement>('#routeCloneTags')!.value = originalTags;
                element.querySelector<HTMLInputElement>('#routeCloneStripPath')!.checked = originalStripPath;
                element.querySelector<HTMLInputElement>('#routeClonePreserveHost')!.checked = originalPreserveHost;

                const toggleAll = element.querySelector<HTMLInputElement>('#routeCloneAllPlugins');
                const pluginChecks = [...element.querySelectorAll<HTMLInputElement>('[name="route-clone-plugin"]')];
                if (toggleAll && pluginChecks.length) {
                    const syncToggleAll = () => {
                        const checkedCount = pluginChecks.filter(input => input.checked).length;
                        toggleAll.checked = checkedCount === pluginChecks.length;
                        toggleAll.indeterminate = checkedCount > 0 && checkedCount < pluginChecks.length;
                    };
                    toggleAll.addEventListener('change', () => {
                        pluginChecks.forEach(input => { input.checked = toggleAll.checked; });
                    });
                    pluginChecks.forEach(input => input.addEventListener('change', syncToggleAll));
                }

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
                const hosts = element?.querySelector<HTMLInputElement>('#routeCloneHosts')?.value || '';
                const methods = element?.querySelector<HTMLInputElement>('#routeCloneMethods')?.value || '';
                const protocols = element?.querySelector<HTMLInputElement>('#routeCloneProtocols')?.value || '';
                const tags = element?.querySelector<HTMLInputElement>('#routeCloneTags')?.value || '';
                const stripPath = !!element?.querySelector<HTMLInputElement>('#routeCloneStripPath')?.checked;
                const preserveHost = !!element?.querySelector<HTMLInputElement>('#routeClonePreserveHost')?.checked;

                const payload: Record<string, unknown> = {
                    service_id: serviceId,
                    source_id: source.id,
                    name
                };
                if (paths !== originalPaths) payload.paths = paths.split('\n').map(path => path.trim()).filter(Boolean);
                if (hosts !== originalHosts) payload.hosts = parseCommaSeparated(hosts);
                if (methods !== originalMethods) payload.methods = parseCommaSeparated(methods.toUpperCase());
                if (tags !== originalTags) payload.tags = parseCommaSeparated(tags);
                if (protocols !== originalProtocols) {
                    const parsedProtocols = parseCommaSeparated(protocols.toLowerCase());
                    if (parsedProtocols.length) payload.protocols = parsedProtocols;
                }
                if (stripPath !== originalStripPath) payload.strip_path = stripPath;
                if (preserveHost !== originalPreserveHost) payload.preserve_host = preserveHost;
                if (plugins.length) {
                    payload.plugin_ids = [...element?.querySelectorAll<HTMLInputElement>('[name="route-clone-plugin"]:checked') || []]
                        .map(input => input.value);
                }

                return applyCopy(serviceId, '/route-copy/clone', payload);
            }
        });
        if (value) await complete(value, refresh, t('clone_success', { name: value.label, count: value.plugins }));
    } catch (error) {
        showToast(copyError(error), 'error');
    }
}
