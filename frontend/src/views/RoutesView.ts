/**
 * Routes View
 * Handles route listing, creation, import/export and batch operations
 */
import { api } from '../services/api';
import { i18n } from '../services/i18n';
import { UI } from '../ui';
import { store } from '../store';
import { showToast, setBusy, runAction, validateRequiredFields } from '../utils';
import { confirmAction } from './shared';
import { handleRouteFile } from './RouteImport';
import { cloneRoute, copyPluginsToRoute } from './RouteCopy';
import type { Plugin, Route } from '../types/kong';

export interface RoutesViewCallbacks {
    switchView: (view: string) => void;
}

let latestRoutesRefreshId = 0;

function sanitizeExportedPlugin(plugin: Plugin) {
    const { id, created_at, updated_at, route, ...pluginData } = plugin;
    return pluginData;
}

function sanitizeExportedRoute(route: Route) {
    const { raw, source, service, created_at, updated_at, ...routeData } = route.raw || route;
    return routeData;
}

function downloadRoutes(data: object, filename: string) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function refreshRoutes(excludeIds?: Set<string>) {
    const refreshId = ++latestRoutesRefreshId;

    try {
        const serviceId = api.getServiceId();
        store.beginRoutesRefresh(serviceId);
        const inventory = serviceId
            ? await api.getRouteInventory(serviceId)
            : { routes: [], plugins: [] };

        if (refreshId !== latestRoutesRefreshId || serviceId !== api.getServiceId()) return;

        store.setRoutesAndPlugins(inventory.routes.filter(route => !excludeIds?.has(route.id)), inventory.plugins);

    } catch (e: any) {
        if (refreshId === latestRoutesRefreshId) {
            showToast(`${i18n.t('messages.error')}: ${e.message}`, 'error');
        }
    } finally {
        if (refreshId === latestRoutesRefreshId && store.state.isLoading) {
            store.setLoading(false);
        }
    }
}

export function handleAddRoute(ui: UI) {
    ui.setBatchMode(false);
    ui.openModal('editModal');
    ui.clearRouteForm();
    document.getElementById('editModalTitle')!.textContent = i18n.t('routes.create_label');

    const btn = document.getElementById('saveRouteBtn') as HTMLElement | null;
    if (btn) {
        btn.onclick = () => runAction(async () => {
            const data = ui.getRouteFormData();
            if (!data.name) {
                validateRequiredFields([{ id: 'input_name', message: i18n.t('errors.name_required') || i18n.t('errors.required') }], document.getElementById('editModal') || document);
                return showToast(i18n.t('errors.name_required'), 'warning');
            }

            await api.saveRoute(data);
            ui.closeModal('editModal');
            await refreshRoutes();
            showToast(i18n.t('routes.create_success'), 'success');
        }, { button: btn });
    }
}

export async function handleExportRoutes() {
    const selected = store.selectedRoutesArray;
    const routes = [];
    for (let index = 0; index < selected.length; index += 6) {
        const batch = selected.slice(index, index + 6);
        const items = await Promise.all(batch.map(async route => {
            const { data } = await api.getPlugins(route.id);
            return { ...sanitizeExportedRoute(route), plugins: data.map(sanitizeExportedPlugin) };
        }));
        routes.push(...items);
    }
    downloadRoutes({ created_at: new Date().toISOString(), info: 'Kongy Manager Export', routes }, 'routes.json');
}

export function handleDownloadImportExample() {
    const exampleObj = {
        created_at: new Date().toISOString(),
        info: 'Kongy Manager Import Example',
        routes: [
            {
                name: 'example-route',
                paths: ['/example'],
                methods: ['GET', 'POST'],
                strip_path: true,
                preserve_host: false,
                tags: ['example', 'publico'],
                plugins: [
                    {
                        name: 'cors',
                        enabled: true,
                        config: {
                            origins: ['*'],
                            methods: ['GET', 'POST'],
                            headers: ['Accept', 'Authorization', 'Content-Type'],
                            credentials: true,
                            max_age: 3600
                        }
                    }
                ]
            }
        ]
    };

    downloadRoutes(exampleObj, 'routes-import-example.json');
}

export function handleLoadFile(event: Event) {
    return handleRouteFile(event, refreshRoutes);
}

export function handleBatchEdit(ui: UI) {
    const ids = store.selectedIds;
    if (ids.length === 0) return;

    ui.clearRouteForm();
    ui.setBatchMode(true, ids.length);
    ui.openModal('editModal');

    const btn = document.getElementById('saveRouteBtn') as HTMLElement | null;
    if (btn) {
        btn.onclick = () => runAction(async () => {
            const updates: Partial<Route> = {};
            const checks = document.querySelectorAll<HTMLInputElement>('.batch-field-check:checked');

            if (checks.length === 0) {
                showToast(i18n.t('routes.batch_no_change_warning'), 'warning');
                return;
            }

            const data = ui.getRouteFormData(false);

            checks.forEach(c => {
                const target = c.dataset.target;
                if (target === 'paths') updates.paths = data.paths;
                if (target === 'methods') updates.methods = data.methods;
                if (target === 'tags') updates.tags = data.tags;
                if (target === 'options') {
                    updates.strip_path = data.strip_path;
                    updates.preserve_host = data.preserve_host;
                }
            });

            if (Object.keys(updates).length === 0) return;

            setBusy(document.querySelector('#editModal .modal-content'), true);

            let successCount = 0;
            let errorCount = 0;

            for (const id of ids) {
                try {
                    await api.updateRoute(id, updates);
                    successCount++;
                } catch (e) {
                    errorCount++;
                }
            }

            ui.closeModal('editModal');
            await refreshRoutes();

            if (errorCount === 0) {
                showToast(i18n.t('messages.batch_success', { count: successCount }), 'success');
            } else {
                showToast(i18n.t('messages.batch_partial', { success: successCount, errors: errorCount }), 'warning');
            }
            setBusy(document.querySelector('#editModal .modal-content'), false);
            ui.setBatchMode(false);
        }, { button: btn, onError: (e: any) => {
            setBusy(document.querySelector('#editModal .modal-content'), false);
            ui.setBatchMode(false);
            showToast(e?.message || i18n.t('messages.error'), 'error');
        } });
    }
}

export function bindRouteCallbacks(ui: UI) {
    ui.triggerCloneRoute = route => void cloneRoute(route, refreshRoutes);
    ui.triggerCopyRoutePlugins = route => void copyPluginsToRoute(route, refreshRoutes);

    // Edit route
    ui.triggerEdit = async (route: Route) => {
        ui.setBatchMode(false);
        ui.openModal('editModal');
        ui.populateRouteForm(route);
        document.getElementById('editModalTitle')!.textContent = i18n.t('routes.edit_label', { name: route.name || route.id });

        const btn = document.getElementById('saveRouteBtn') as HTMLElement | null;
        if (btn) {
            btn.onclick = () => runAction(async () => {
                const data = ui.getRouteFormData(true, route);
                if (!Object.keys(data).length) {
                    ui.closeModal('editModal');
                    return;
                }
                await api.updateRoute(route.id, data);
                ui.closeModal('editModal');
                await refreshRoutes();
                showToast(i18n.t('routes.update_success'), 'success');
            }, { button: btn });
        }
    };

    // Delete route
    ui.triggerDelete = async (route: Route) => {
        if (await confirmAction(i18n.t('routes.delete_confirm'))) {
            try {
                await runAction(async () => {
                    await api.deleteRoute(route.id);
                    store.removeRoute(route.id);
                    await refreshRoutes(new Set([route.id]));
                    showToast(i18n.t('routes.delete_success'), 'success');
                });
            } catch (e: any) {
                showToast(e.message, 'error');
            }
        }
    };
}

export async function handleBatchDelete(ui: UI) {
    const ids = store.selectedIds;
    if (ids.length === 0) return showToast(i18n.t('routes.select_warning'), 'warning');

    if (await confirmAction(i18n.t('routes.delete_multiple_confirm', { count: ids.length }))) {
        await runAction(async () => {
            setBusy(document.getElementById('routesTable'), true);
            let success = 0;
            let errors = 0;
            const deletedIds = new Set<string>();

            for (const id of ids) {
                try {
                    await api.deleteRoute(id);
                    deletedIds.add(id);
                    success++;
                } catch (e) {
                    errors++;
                }
            }

            await refreshRoutes(deletedIds);
            setBusy(document.getElementById('routesTable'), false);

            if (errors === 0) {
                showToast(i18n.t('messages.batch_delete_success', { count: success }), 'success');
            } else {
                showToast(i18n.t('messages.batch_partial', { success, errors }), 'warning');
            }
        }, { button: document.getElementById('deleteSelectedBtn'), onError: (e: any) => {
            setBusy(document.getElementById('routesTable'), false);
            showToast(e?.message || i18n.t('messages.error'), 'error');
        } });
    }
}
