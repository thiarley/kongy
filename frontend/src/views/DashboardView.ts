import { api } from '../services/api';
import { i18n } from '../services/i18n';
import { showToast } from '../utils';

export interface DashboardCallbacks {
    switchView: (view: string) => void;
}

function display(id: string, value: string | number | undefined) {
    const element = document.getElementById(id);
    if (element) element.textContent = value == null || value === '' ? '—' : String(value);
}

export async function loadDashboard(callbacks: DashboardCallbacks) {
    callbacks.switchView('DASHBOARD');

    const [info, status, services, routes, catalog] = await Promise.allSettled([
        api.getNodeInfo(), api.getNodeStatus(), api.getServices(), api.getAllRoutes(), api.getAvailablePlugins()
    ]);
    const node = info.status === 'fulfilled' ? info.value : undefined;
    const listeners = node?.configuration?.admin_listen;
    display('dashHostname', node?.hostname);
    display('kongVersionBadge', node?.version ? `Kong ${node.version}` : undefined);
    display('dashLuaVersion', node?.lua_version);
    display('dashPluginsCount', catalog.status === 'fulfilled' ? catalog.value.enabled_plugins.length : undefined);
    display('dashAdminListen', Array.isArray(listeners) ? listeners.join(', ') : listeners);
    display('dashTotalRequests', status.status === 'fulfilled' ? status.value.server?.total_requests : undefined);
    display('dashActiveServices', services.status === 'fulfilled' ? services.value.data.length : undefined);
    display('dashTotalRoutes', routes.status === 'fulfilled' ? routes.value.data.length : undefined);

    if ([info, status, services, routes, catalog].some(result => result.status === 'rejected')) {
        showToast(i18n.t('messages.connection_error'), 'warning');
    }
}
