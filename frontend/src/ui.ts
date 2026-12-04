import Swal from 'sweetalert2';
import { store } from './store';
import {
    formatDate,
    escapeHtml,
    getPluginIcon,
    parseCommaSeparated,
    joinWithComma,
    $,
    renderIncrementally,
    clearFieldErrors,
    showToast
} from './utils';
import { Route, Consumer, Plugin, Service } from './types/kong';
import { i18n } from './services/i18n';

export class UI {
    private api: any;
    private routePage = 0;
    private readonly routePageSize = 30;
    private routeListKey: readonly unknown[] = [];
    private filteredRoutes: Route[] = [];
    private renderedPage = -1;
    private modalOpeners = new Map<string, HTMLElement | null>();
    private els: Record<string, HTMLElement | null>;

    public triggerServiceSelect: Function = () => { };
    public triggerEdit: Function = () => { };
    public triggerDelete: Function = () => { };
    public triggerConsumerDelete: Function = () => { };
    public triggerConsumerCredentials: Function = () => { };
    public triggerConsumerDetails: Function = () => { };
    public triggerPlugins: Function = () => { };
    public triggerCopyRoutePlugins: (route: Route) => void = () => {};
    public triggerCloneRoute: (route: Route) => void = () => {};
    public triggerServiceEdit: Function = () => { };
    public triggerServicePlugins: Function = () => { };
    public triggerServiceDelete: Function = () => { };

    constructor(api: any) {
        this.api = api;
        // Elements initialized in init() to ensure DOM is ready
        this.els = {
            routesTable: null,
            consumersTable: null,
            stats: null,
            batchBtn: null,
            syncBtn: null,
            deleteBtn: null,
            pluginBtn: null,
            searchInput: null,
            selectAll: null,
            serviceList: null,
            serviceBadge: null,
            serviceMeta: null,
            serviceEditBtn: null,
            routesContent: null,
            consumersContent: null
        };
    }

    init() {
        this.els = {
            routesTable: document.querySelector('#routesTable tbody'),
            consumersTable: document.querySelector('#consumersTable tbody'),
            stats: document.getElementById('routeStats'),
            batchBtn: document.getElementById('batchEditBtn'),
            deleteBtn: document.getElementById('deleteSelectedBtn'),
            pluginBtn: document.getElementById('pluginBatchBtn'),
            searchInput: document.getElementById('consumerSearch'),
            selectAll: document.getElementById('selectAllRoutes'),
            serviceList: document.getElementById('serviceList'),
            serviceBadge: document.getElementById('currentServiceBadge'),
            serviceMeta: document.getElementById('currentServiceMeta'),
            serviceEditBtn: document.getElementById('editServiceContextBtn'),
            routesContent: document.getElementById('view-routes-content'),
            consumersContent: document.getElementById('view-consumers-content')
        };

        // Subscribe to store once DOM is ready
        store.subscribe((state: any) => this.render(state));

        // Initialize tabs and modals
        this.initTabs();
    }

    render(state: any) {
        if (state.currentView === 'routes') {
            this.updateRouteList();
            this.updateToolbar(state);
            this.updateSortIndicators();
        }
    }

    renderServices(services: any[], currentId: string) {
        const container = this.els.serviceList;
        if (!container) return;

        if (services.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <i class="ph ph-database" style="font-size: 3rem; opacity: 0.5;"></i>
                    <p class="text-muted">${i18n.t('services.empty_state')}</p>
                </div>
            `;
            return;
        }

        renderIncrementally({
            key: 'services',
            container,
            items: services,
            batchSize: 24,
            renderItem: (svc: any) => {
                const el = document.createElement('div');
                el.className = `service-card ${svc.id === currentId ? 'active' : ''}`;

                const protocol = svc.protocol || 'http';
                const host = svc.host || '-';
                const port = svc.port ? `:${svc.port}` : '';
                const path = svc.path ? svc.path : '';

                el.innerHTML = `
                <div class="svc-header">
                    <button type="button" class="svc-name">${escapeHtml(svc.name || i18n.t('actions.new'))}</button>
                    <div class="svc-actions">
                        <button class="btn-icon svc-plugins" title="${i18n.t('nav.plugins')}">
                            <i class="ph ph-plugs"></i>
                        </button>
                        <button class="btn-icon svc-edit" title="${i18n.t('actions.edit')}">
                            <i class="ph ph-pencil-simple"></i>
                        </button>
                        <button class="btn-icon svc-delete text-danger" title="${i18n.t('actions.delete')}">
                            <i class="ph ph-trash"></i>
                        </button>
                    </div>
                </div>
                <div class="svc-id font-monospace">${escapeHtml(svc.id)}</div>
                <div class="svc-meta">
                    <span class="badge badge-secondary">${escapeHtml(protocol)}</span>
                    <span class="badge badge-outline">${escapeHtml(host)}${escapeHtml(port)}${escapeHtml(path)}</span>
                </div>
            `;

                el.onclick = () => this.triggerServiceSelect(svc);

                (el.querySelector('.svc-plugins') as HTMLElement).onclick = (e) => {
                    e.stopPropagation();
                    this.triggerServicePlugins(svc);
                };
                (el.querySelector('.svc-edit') as HTMLElement).onclick = (e) => {
                    e.stopPropagation();
                    this.triggerServiceEdit(svc);
                };
                (el.querySelector('.svc-delete') as HTMLElement).onclick = (e) => {
                    e.stopPropagation();
                    this.triggerServiceDelete(svc);
                };

                return el;
            }
        });
    }

    changeRoutePage(offset: number) {
        this.routePage += offset;
        document.getElementById('routesScroll')?.scrollTo(0, 0);
        this.updateRouteList();
    }

    private updateRouteList() {
        const state = store.state;
        const key = [state.routes, state.plugins, ...Object.values(state.filters), store.sortKey, store.sortOrder, state.routePluginsAvailable, state.isLoading];
        const changed = key.some((part, index) => part !== this.routeListKey[index]);
        if (changed) {
            this.filteredRoutes = store.filteredRoutes;
            const sameFilters = this.routeListKey.slice(2, -1).every((part, index) => part === key[index + 2]);
            if (!sameFilters || state.routes.length === 0) this.routePage = 0;
            this.routeListKey = key;
            this.renderStats(this.filteredRoutes.length);
        }
        const pageCount = Math.max(1, Math.ceil(this.filteredRoutes.length / this.routePageSize));
        this.routePage = Math.max(0, Math.min(this.routePage, pageCount - 1));
        const first = this.routePage * this.routePageSize;
        if (changed || this.renderedPage !== this.routePage) {
            this.renderRoutes(this.filteredRoutes.slice(first, first + this.routePageSize));
            this.renderedPage = this.routePage;
            const summary = document.getElementById('routePageSummary');
            if (summary) summary.textContent = i18n.t('routes.page_summary', {
                first: this.filteredRoutes.length ? first + 1 : 0,
                last: Math.min(first + this.routePageSize, this.filteredRoutes.length),
                count: this.filteredRoutes.length
            });
            (document.getElementById('previousRoutePage') as HTMLButtonElement).disabled = this.routePage === 0;
            (document.getElementById('nextRoutePage') as HTMLButtonElement).disabled = this.routePage + 1 >= pageCount;
        }
        this.els.routesTable?.querySelectorAll<HTMLInputElement>('.route-check').forEach(input => {
            input.checked = state.selectedRoutes.has(input.value);
            input.closest('tr')?.classList.toggle('selected-row', input.checked);
        });
        const pluginFilter = document.getElementById('routePluginFilter') as HTMLSelectElement;
        pluginFilter.disabled = !state.routePluginsAvailable;
        this.syncSelectAllCheckbox(this.filteredRoutes, state.selectedRoutes);
    }

    renderRoutes(routes: Route[]) {
        const tbody = this.els.routesTable;
        if (!tbody) return;
        if (routes.length === 0) {
            const message = store.state.isLoading ? 'messages.loading'
                : store.state.routes.length ? 'routes.no_matches' : 'routes.empty_state';
            tbody.innerHTML = `<tr role="row"><td role="cell" colspan="5" class="text-center text-muted p-4">
                <p>${i18n.t(message)}</p></td></tr>`;
            return;
        }

        const fragment = document.createDocumentFragment();
        for (const route of routes) {
            const tr = document.createElement('tr');
            tr.setAttribute('role', 'row');
            const raw = route.raw || route;
            const name = raw.name || i18n.t('routes.unnamed');
            const paths: string[] = raw.paths || [];
            const hosts: string[] = raw.hosts || [];
            const expression: string[] = raw.expression ? [raw.expression] : [];
            const matches = [...paths, ...hosts, ...expression];
            const primaryMatches = paths.length && hosts.length ? [paths[0], hosts[0]] : matches.slice(0, 2);
            const tags: string[] = raw.tags || [];
            const plugins = store.getRoutePlugins(route.id, true);
            const routeLabel = escapeHtml(name);

            tr.innerHTML = `
                <td role="cell" class="route-select-cell"><input type="checkbox" class="route-check"
                    aria-label="${escapeHtml(i18n.t('routes.select_route', { name }))}"></td>
                <td role="cell" class="route-name-cell">
                    <button type="button" class="route-name-button action-edit" title="${i18n.t('actions.edit')}">${routeLabel}</button>
                    <div class="route-id text-muted small font-monospace" title="${escapeHtml(route.id)}">${escapeHtml(route.id)}</div>
                    ${tags.length ? `<div class="route-tags">${tags.slice(0, 3).map(tag =>
                        `<span class="badge badge-neutral" title="${escapeHtml(tag)}">${escapeHtml(tag)}</span>`).join('')}
                        ${tags.length > 3 ? `<span class="badge badge-neutral" title="${escapeHtml(tags.slice(3).join(', '))}">+${tags.length - 3}</span>` : ''}
                    </div>` : ''}
                </td>
                <td role="cell" class="route-match-cell">
                    <div class="route-methods">${this.renderMethodBadges(raw.methods || [])}</div>
                    ${primaryMatches.map(match => `<code class="route-match" title="${escapeHtml(match)}">${escapeHtml(match)}</code>`).join('')}
                    ${matches.length > primaryMatches.length ? `<button type="button" class="route-more">${i18n.t('routes.more_matches', { count: matches.length - primaryMatches.length })}</button>` : ''}
                </td>
                <td role="cell" class="route-plugin-cell">${plugins.length ? `
                    <button type="button" class="route-plugin-list action-plugins" aria-label="${i18n.t('actions.manage_plugins')}"
                        title="${escapeHtml(plugins.map(plugin => plugin.name).join(', '))}">
                        ${plugins.slice(0, 3).map(plugin => `<span class="route-plugin-tag ${plugin.enabled ? '' : 'route-plugin-disabled'}">
                            ${escapeHtml(plugin.name)}
                            ${plugin.enabled ? '' : `<span class="plugin-status-caption">${i18n.t('routes.plugin_disabled')}</span>`}
                        </span>`).join('')}
                        ${plugins.length > 3 ? `<span class="route-plugin-tag">+${plugins.length - 3}</span>` : ''}
                    </button>` : `<span class="text-muted small">${i18n.t(store.state.routePluginsAvailable
                        ? 'routes.no_route_plugins' : 'routes.plugins_unavailable')}</span>`}
                </td>
                <td role="cell" class="route-action-cell">
                    <div class="action-group">
                        <button type="button" class="btn-icon action-edit"
                            aria-label="${escapeHtml(i18n.t('actions.edit'))} ${routeLabel}" title="${escapeHtml(i18n.t('actions.edit'))}">
                            <i class="ph ph-pencil-simple" aria-hidden="true"></i></button>
                        <button type="button" class="btn-icon action-plugins"
                            aria-label="${escapeHtml(i18n.t('actions.manage_plugins'))}" title="${escapeHtml(i18n.t('actions.manage_plugins'))}">
                            <i class="ph ph-plug" aria-hidden="true"></i></button>
                        <button type="button" class="btn-icon action-copy-plugins"
                            aria-label="${escapeHtml(i18n.t('route_copy.copy_title'))}" title="${escapeHtml(i18n.t('route_copy.copy_title'))}">
                            <i class="ph ph-plugs" aria-hidden="true"></i></button>
                        <button type="button" class="btn-icon action-clone-route"
                            aria-label="${escapeHtml(i18n.t('route_copy.clone_title'))}" title="${escapeHtml(i18n.t('route_copy.clone_title'))}">
                            <i class="ph ph-copy-simple" aria-hidden="true"></i></button>
                        <button type="button" class="btn-icon action-copy"
                            aria-label="${escapeHtml(i18n.t('actions.copy_json'))}" title="${escapeHtml(i18n.t('actions.copy_json'))}">
                            <i class="ph ph-file-json" aria-hidden="true"></i></button>
                        <button type="button" class="btn-icon action-del text-danger"
                            aria-label="${escapeHtml(i18n.t('actions.delete'))}" title="${escapeHtml(i18n.t('actions.delete'))}">
                            <i class="ph ph-trash" aria-hidden="true"></i></button>
                    </div>
                </td>`;

            const checkbox = tr.querySelector<HTMLInputElement>('.route-check')!;
            checkbox.value = route.id;
            checkbox.onchange = () => store.selectRoute(route.id, checkbox.checked);
            tr.querySelectorAll<HTMLButtonElement>('.action-edit').forEach(button => button.onclick = () => this.triggerEdit(route));
            tr.querySelectorAll<HTMLButtonElement>('.action-plugins').forEach(button => button.onclick = () => this.triggerPlugins(route));
            tr.querySelector<HTMLButtonElement>('.action-copy-plugins')!.onclick = () => this.triggerCopyRoutePlugins(route);
            tr.querySelector<HTMLButtonElement>('.action-clone-route')!.onclick = () => this.triggerCloneRoute(route);
            tr.querySelector<HTMLButtonElement>('.action-del')!.onclick = () => this.triggerDelete(route);
            tr.querySelector<HTMLButtonElement>('.action-copy')!.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(JSON.stringify(raw, null, 2));
                    showToast(i18n.t('messages.copied'), 'success');
                } catch {
                    showToast(i18n.t('messages.error'), 'error');
                }
            };
            const more = tr.querySelector<HTMLButtonElement>('.route-more');
            if (more) more.onclick = () => {
                const list = document.createElement('ul');
                list.className = 'route-match-list';
                for (const match of matches) {
                    const item = document.createElement('li');
                    item.textContent = match;
                    list.append(item);
                }
                void Swal.fire({ titleText: name, html: list, customClass: { popup: 'route-import-popup' } });
            };
            fragment.append(tr);
        }
        tbody.replaceChildren(fragment);
    }

    syncSelectAllCheckbox(routes: Route[], selectedSet: Set<string>) {
        const selectAll = this.els.selectAll as HTMLInputElement | null;
        if (!selectAll) return;

        const routeIds = routes.map(route => route.id).filter(Boolean) as string[];
        const selectedVisibleCount = routeIds.filter(routeId => selectedSet.has(routeId)).length;

        selectAll.checked = routeIds.length > 0 && selectedVisibleCount === routeIds.length;
        selectAll.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < routeIds.length;
    }

    renderMethodBadges(methods: string[]) {
        if (!methods || methods.length === 0) {
            return `<span class="badge badge-outline">${i18n.t('routes.any_method')}</span>`;
        }

        const colors: Record<string, string> = {
            'GET': 'badge-get',
            'POST': 'badge-post',
            'PUT': 'badge-put',
            'DELETE': 'badge-delete',
            'PATCH': 'badge-patch'
        };

        return methods.slice(0, 4).map(m =>
            `<span class="badge ${colors[m] || 'badge-secondary'}">${escapeHtml(m)}</span>`
        ).join('') + (methods.length > 4 ? `<span class="badge badge-neutral">+${methods.length - 4}</span>` : '');
    }

    renderConsumers(consumers: Consumer[]) {
        const tbody = this.els.consumersTable;
        if (!tbody) return;

        const term = ((this.els.searchInput as HTMLInputElement)?.value || '').toLowerCase();
        const filtered = consumers.filter(c =>
            (c.username || '').toLowerCase().includes(term) ||
            (c.custom_id || '').toLowerCase().includes(term)
        );

        if (filtered.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" class="text-center text-muted p-4">
                        <i class="ph ph-users" style="font-size: 2rem; opacity: 0.5;"></i>
                        <p>${i18n.t('consumers.empty_state')}</p>
                    </td>
                </tr>
            `;
            return;
        }

        renderIncrementally({
            key: 'consumers',
            container: tbody,
            items: filtered,
            batchSize: 40,
            renderItem: (c: Consumer) => {
            const tr = document.createElement('tr');
            const created = formatDate(c.created_at);
            const tags = c.tags || [];

            tr.innerHTML = `
                <td class="font-monospace small text-muted">${escapeHtml(c.id.substring(0, 8))}...</td>
                <td class="fw-bold text-white">${escapeHtml(c.username || '-')}</td>
                <td>${escapeHtml(c.custom_id || '-')}</td>
                <td>
                    ${tags.slice(0, 3).map(t => `<span class="badge badge-neutral">${escapeHtml(t)}</span>`).join('')}
                    ${tags.length > 3 ? `<span class="badge badge-neutral">+${tags.length - 3}</span>` : ''}
                </td>
                <td>${created}</td>
                <td>
                    <div class="action-group">
                        <button class="btn-icon action-details" title="${i18n.t('actions.details')}">
                            <i class="ph ph-gear"></i>
                        </button>
                        <button class="btn-icon action-del text-danger" title="${i18n.t('actions.delete')}">
                            <i class="ph ph-trash"></i>
                        </button>
                    </div>
                </td>
            `;

            (tr.querySelector('.action-details') as HTMLElement).onclick = () => this.triggerConsumerDetails(c);
            (tr.querySelector('.action-del') as HTMLElement).onclick = () => this.triggerConsumerDelete(c);

            return tr;
            }
        });
    }

    updateSelectedService(service: Service | null) {
        const sidebarContainer = document.getElementById('sidebarServiceContext');
        const badge = this.els.serviceBadge;
        const metaEl = this.els.serviceMeta;
        const editBtn = this.els.serviceEditBtn;

        if (!service) {
            if (sidebarContainer) sidebarContainer.classList.add('hidden');
            if (badge) badge.textContent = '...';
            if (metaEl) metaEl.textContent = '';
            if (editBtn) editBtn.onclick = null;
            return;
        }

        const protocol = service.protocol || 'http';
        const host = service.host || '-';
        const port = service.port ? `:${service.port}` : '';
        const path = service.path || '';
        const meta = `${escapeHtml(protocol)}://${escapeHtml(host)}${escapeHtml(port)}${escapeHtml(path)}`;

        if (sidebarContainer) sidebarContainer.classList.remove('hidden');
        if (badge) badge.textContent = service.name || service.id;
        if (metaEl) metaEl.textContent = meta;
        if (editBtn) {
            editBtn.onclick = () => this.triggerServiceEdit(service);
        }
    }

    renderStats(filtered: number) {
        if (!this.els.stats) return;
        const stats = store.stats;
        const key = store.state.routePluginsAvailable ? 'list_summary' : 'list_summary_unavailable';
        this.els.stats.textContent = i18n.t(`routes.${key}`, {
            filtered, total: stats.total, plugins: stats.withPlugins
        });
    }

    updateToolbar(state: typeof store.state) {
        const count = state.selectedRoutes.size;
        const ids = ['deleteSelectedBtn', 'batchEditBtn', 'pluginBatchBtn', 'exportRoutesBtn', 'clearRouteSelection'];
        for (const id of ids) {
            const button = document.getElementById(id) as HTMLButtonElement;
            if (button) button.disabled = count === 0 || state.isLoading;
        }
        const toolbar = document.querySelector<HTMLElement>('.route-selection');
        if (toolbar) toolbar.dataset.hasSelection = String(count > 0);
        const selection = document.getElementById('routeSelectedCount');
        if (selection) selection.textContent = i18n.t('routes.selected_count', { count });
    }

    updateSortIndicators() {
        const headers = document.querySelectorAll('#routesTable th.sortable');
        headers.forEach(th => {
            const sortKey = th.getAttribute('data-sort');
            const indicator = th.querySelector('.sort-indicator');
            if (indicator) {
                if (sortKey === store.sortKey) {
                    indicator.innerHTML = store.sortOrder === 'asc'
                        ? ' <i class="ph ph-caret-up"></i>'
                        : ' <i class="ph ph-caret-down"></i>';
                    th.classList.add('sorted');
                    th.setAttribute('aria-sort', store.sortOrder === 'asc' ? 'ascending' : 'descending');
                } else {
                    indicator.innerHTML = '';
                    th.classList.remove('sorted');
                    th.removeAttribute('aria-sort');
                }
            }
        });
    }

    openModal(id: string) {
        const el = document.getElementById(id);
        if (el) {
            if (!this.modalOpeners.has(id)) {
                this.modalOpeners.set(id, document.activeElement as HTMLElement | null);
            }
            el.classList.remove('hidden');
            const firstInput = Array.from(el.querySelectorAll<HTMLElement>('input:not([type="hidden"]):enabled, select:enabled, textarea:enabled'))
                .find(input => input.getClientRects().length > 0);
            (firstInput || el.querySelector<HTMLElement>('button:enabled'))?.focus();
        }
    }

    closeModal(id: string) {
        const el = document.getElementById(id);
        if (el) {
            const wasOpen = !el.classList.contains('hidden');
            el.classList.add('hidden');
            clearFieldErrors(el);
            const opener = this.modalOpeners.get(id);
            this.modalOpeners.delete(id);
            if (id === 'editModal') {
                el.classList.remove('mode-batch');
                const btn = document.getElementById('saveRouteBtn') as HTMLElement;
                if (btn) btn.dataset.mode = '';
                const nameInput = document.getElementById('input_name') as HTMLInputElement;
                if (nameInput) {
                    nameInput.disabled = false;

                }
                el.querySelectorAll('.batch-field-check').forEach((cb: any) => cb.checked = false);
            }
            if (wasOpen) {
                const target = opener?.getClientRects().length
                    ? opener
                    : id === 'editModal' ? document.getElementById('routeSearch') : undefined;
                target?.focus();
            }
            if (id === 'serviceModal') {
                this.clearServiceForm();
            }
            if (id === 'pluginsModal') {
                el.dataset.entityType = '';
                el.dataset.entityId = '';
                el.dataset.mode = '';
                el.dataset.pluginId = '';
                const list = document.getElementById('pluginsList');
                if (list) {
                    list.style.display = '';
                    list.innerHTML = `<div class="text-muted text-center p-4">${i18n.t('messages.loading')}</div>`;
                }
                const select = document.getElementById('pluginSelect') as HTMLSelectElement | null;
                if (select) select.value = '';
            }
            if (id === 'pluginConfigModal') {
                el.dataset.pluginName = '';
                el.dataset.pluginId = '';
                el.dataset.entityType = '';
                el.dataset.entityId = '';
                el.dataset.mode = '';
                const form = document.getElementById('pluginConfigForm');
                if (form) form.innerHTML = '';
            }
            if (id === 'consumerModal') {
                ['consumer_username', 'consumer_custom_id', 'consumer_tags'].forEach(fieldId => {
                    const input = document.getElementById(fieldId) as HTMLInputElement | null;
                    if (input) input.value = '';
                });
            }
            if (id === 'aclModal') {
                delete el.dataset.aclId;
                const input = document.getElementById('acl_group') as HTMLInputElement | null;
                if (input) input.value = '';
            }
            if (id === 'credentialModal') {
                delete el.dataset.credId;
                delete el.dataset.mode;
                const fields = document.getElementById('credentialFields');
                if (fields) fields.innerHTML = '';
            }
            if (id === 'upstreamModal') {
                ['upstream_id', 'upstream_name', 'upstream_tags'].forEach(fieldId => {
                    const input = document.getElementById(fieldId) as HTMLInputElement | null;
                    if (input) input.value = '';
                });
                const algorithm = document.getElementById('upstream_algorithm') as HTMLSelectElement | null;
                const slots = document.getElementById('upstream_slots') as HTMLInputElement | null;
                if (algorithm) algorithm.value = 'round-robin';
                if (slots) slots.value = '10000';
            }
            if (id === 'certificateModal') {
                ['certificate_id', 'certificate_cert', 'certificate_key', 'certificate_snis', 'certificate_tags'].forEach(fieldId => {
                    const input = document.getElementById(fieldId) as HTMLInputElement | HTMLTextAreaElement | null;
                    if (input) input.value = '';
                });
            }
        }
    }

    closeAllModals() {
        document.querySelectorAll('.modal').forEach(m => {
            this.closeModal((m as HTMLElement).id);
        });

        const nameInput = document.getElementById('input_name') as HTMLInputElement;
        if (nameInput) {
            nameInput.disabled = false;

        }
    }

    initTabs() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const parent = btn.closest('.tabs');
                if (!parent) return;

                // Remove active state from all siblings
                parent.querySelectorAll('.tab-btn').forEach((b: any) => b.classList.remove('active'));
                btn.classList.add('active');

                // Determine target ID - support both data-tab and data-target
                let targetId = (btn as HTMLElement).dataset.target || '';
                if (!targetId) {
                    const tabName = (btn as HTMLElement).dataset.tab;
                    if (tabName) targetId = `tab-${tabName}`;
                }

                if (!targetId) return;

                // Find the content container - can be modal or a sibling container
                const modal = btn.closest('.modal-content');
                const viewSection = btn.closest('.view-section');
                const container = modal || viewSection || document;

                // Hide all tab-content within the container
                container.querySelectorAll('.tab-content').forEach((c: any) => c.classList.add('hidden'));

                // Show the target
                const target = document.getElementById(targetId);
                if (target) target.classList.remove('hidden');
            });
        });

        document.addEventListener('keydown', event => {
            if (Swal.isVisible()) return;
            const openIds = [...this.modalOpeners.keys()];
            const modalId = openIds[openIds.length - 1];
            const modal = modalId ? document.getElementById(modalId) : null;
            if (!modal) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                this.closeModal(modalId);
                return;
            }
            if (event.key !== 'Tab') return;
            const focusable = Array.from(modal.querySelectorAll<HTMLElement>(
                'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]'))
                .filter(element => element.getClientRects().length > 0);
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (!modal.contains(document.activeElement)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            } else if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        });
    }

    renderPluginForm(schema: any, containerId: string) {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = '';

        if (!schema || !schema.fields) {
            container.innerHTML = `
                <div class="text-muted mb-2">Sem esquema disponível. Use JSON:</div>
                <textarea id="plg_json_blob" class="form-control plugin-field"
                    style="height:150px; font-family:monospace;"
                    placeholder='{"key": "value"}'></textarea>
            `;
            return;
        }

        let html = '';

        schema.fields.forEach((fieldObj: any) => {
            const keys = Object.keys(fieldObj);
            if (keys.length === 0) return;

            const fieldName = keys[0];
            const meta = fieldObj[fieldName];

            if (fieldName === 'consumer' || fieldName === 'route' || fieldName === 'service') {
                return;
            }

            const fieldId = `plg_${fieldName}`;
            const required = meta.required ? '<span class="text-danger">*</span>' : '';
            const defaultVal = meta.default !== undefined ? meta.default : '';
            const help = meta.default !== undefined
                ? `<small class="text-muted">Padrão: ${escapeHtml(JSON.stringify(meta.default))}</small>`
                : '';

            if (meta.type === 'boolean') {
                html += `
                <div class="form-group">
                    <label class="checkbox-label">
                        <input type="checkbox" id="${escapeHtml(fieldId)}" class="plugin-field"
                            data-key="${escapeHtml(fieldName)}" ${meta.default === true ? 'checked' : ''}>
                        <span>${escapeHtml(fieldName)} ${required}</span>
                    </label>
                    ${help}
                </div>`;
            } else if (meta.type === 'number' || meta.type === 'integer') {
                html += `
                <div class="form-group">
                    <label>${escapeHtml(fieldName)} ${required}</label>
                    <input type="number" id="${escapeHtml(fieldId)}" class="form-control plugin-field"
                        data-key="${escapeHtml(fieldName)}" placeholder="${escapeHtml(defaultVal)}">
                    ${help}
                </div>`;
            } else if (meta.type === 'set' || meta.type === 'array') {
                html += `
                <div class="form-group">
                    <label>${escapeHtml(fieldName)} (lista) ${required}</label>
                    <input type="text" id="${escapeHtml(fieldId)}" class="form-control plugin-field"
                        data-key="${escapeHtml(fieldName)}" placeholder="valor1, valor2...">
                    ${help}
                </div>`;
            } else if (meta.one_of) {
                const options = meta.one_of.map((o: any) =>
                    `<option value="${escapeHtml(o)}" ${o === defaultVal ? 'selected' : ''}>${escapeHtml(o)}</option>`
                ).join('');
                html += `
                <div class="form-group">
                    <label>${escapeHtml(fieldName)} ${required}</label>
                    <select id="${escapeHtml(fieldId)}" class="form-control plugin-field" data-key="${escapeHtml(fieldName)}">
                        <option value="">—</option>
                        ${options}
                    </select>
                    ${help}
                </div>`;
            } else {
                html += `
                <div class="form-group">
                    <label>${escapeHtml(fieldName)} ${required}</label>
                    <input type="text" id="${escapeHtml(fieldId)}" class="form-control plugin-field"
                        data-key="${escapeHtml(fieldName)}" placeholder="${escapeHtml(defaultVal)}">
                    ${help}
                </div>`;
            }
        });

        container.innerHTML = html || '<p class="text-muted">Nenhuma configuração necessária</p>';
    }

    populateRouteForm(route: Route) {
        const raw = route.raw || route;
        for (const field of ['name', 'paths', 'tags', 'hosts', 'methods'] as const) {
            const input = document.getElementById(`input_${field}`) as HTMLInputElement;
            input.value = Array.isArray(raw[field]) ? joinWithComma(raw[field]) : raw[field] || '';
        }
        (document.getElementById('input_strip_path') as HTMLInputElement).checked = raw.strip_path !== false;
        (document.getElementById('input_preserve_host') as HTMLInputElement).checked = raw.preserve_host === true;
        const { id, created_at, updated_at, ws_id, service, ...fields } = raw;
        (document.getElementById('jsonEditor') as HTMLTextAreaElement).value = JSON.stringify(fields, null, 4);
    }

    getRouteFormData(allowJson = true, original?: Route): Partial<Route> {
        if (allowJson && !document.getElementById('tab-json')?.classList.contains('hidden')) {
            const editor = document.getElementById('jsonEditor') as HTMLTextAreaElement;
            try {
                const parsed = JSON.parse(editor.value);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
                const { id, service, created_at, updated_at, ws_id, ...payload } = parsed;
                return payload;
            } catch {
                throw new Error(i18n.t('routes.invalid_json'));
            }
        }

        const raw = original?.raw || original;
        const data: Partial<Route> = {};
        const name = (document.getElementById('input_name') as HTMLInputElement).value.trim() || null;
        const stripPath = (document.getElementById('input_strip_path') as HTMLInputElement).checked;
        const preserveHost = (document.getElementById('input_preserve_host') as HTMLInputElement).checked;
        if (!raw || name !== (raw.name || null)) data.name = name;
        if (!raw || stripPath !== (raw.strip_path !== false)) data.strip_path = stripPath;
        if (!raw || preserveHost !== (raw.preserve_host === true)) data.preserve_host = preserveHost;

        for (const field of ['paths', 'tags', 'hosts', 'methods'] as const) {
            const input = document.getElementById(`input_${field}`) as HTMLInputElement;
            // Preserve Kong values such as regex paths with embedded commas on unrelated edits.
            if (raw && input.value === joinWithComma(raw[field])) continue;
            const values = parseCommaSeparated(field === 'methods' ? input.value.toUpperCase() : input.value);
            data[field] = values.length ? values : null;
        }
        return data;
    }

    clearRouteForm() {
        this.populateRouteForm({ id: '', protocols: [] });
        (document.getElementById('jsonEditor') as HTMLTextAreaElement).value = '{}';
    }

    clearServiceForm() {
        const fields = [
            'svc_name', 'svc_host', 'svc_port', 'svc_path',
            'svc_retries', 'svc_connect_timeout', 'svc_write_timeout',
            'svc_read_timeout', 'svc_tags'
        ];

        fields.forEach(id => {
            const el = document.getElementById(id) as HTMLInputElement;
            if (el) {
                // Set defaults for some fields
                if (id === 'svc_port') el.value = '80';
                else if (id === 'svc_retries') el.value = '5';
                else if (id.includes('timeout')) el.value = '60000';
                else el.value = '';
            }
        });

        const protocol = document.getElementById('svc_protocol') as HTMLSelectElement;
        if (protocol) protocol.value = 'http';

        const title = document.getElementById('serviceModalTitle');
        if (title) {
            title.innerHTML = `<span data-i18n="actions.new">Novo</span> <span data-i18n="services.entity">Serviço</span>`;
        }
    }

    setBatchMode(active: boolean, count: number = 0) {
        const modal = document.getElementById('editModal');
        if (!modal) return;

        // Toggle batch-only elements
        modal.querySelectorAll('.batch-only').forEach(el => {
            if (active) el.classList.remove('hidden');
            else el.classList.add('hidden');
        });

        // Toggle Name field (disabled in batch)
        const nameInput = document.getElementById('input_name') as HTMLInputElement;
        if (nameInput) nameInput.disabled = active;

        modal.classList.toggle('mode-batch', active);
        modal.querySelectorAll('.route-single').forEach(el => el.classList.toggle('hidden', active));
        modal.querySelector<HTMLButtonElement>('[data-target="tab-form"]')?.click();

        const title = document.getElementById('editModalTitle');
        const saveBtn = document.getElementById('saveRouteBtn');
        if (title) title.textContent = active ? i18n.t('routes.edit_count', { count }) : i18n.t('actions.edit_route');

        if (saveBtn) {
            saveBtn.textContent = active ? i18n.t('plugins.apply_batch') : i18n.t('actions.save');
        }

        // Handle batch field disabling
        const batchChecks = modal.querySelectorAll('.batch-field-check') as NodeListOf<HTMLInputElement>;
        batchChecks.forEach(check => {
            const target = check.dataset.target;
            if (!target) return;

            // Find the corresponding input(s) in the same form-group-box
            const formGroup = check.closest('.form-group-box');
            if (formGroup) {
                const inputs = formGroup.querySelectorAll('input.input-target, .input-target input') as NodeListOf<HTMLInputElement>;
                inputs.forEach(inp => {
                    inp.disabled = active && !check.checked;
                });
            }

            // Attach listener for toggling
            check.onchange = () => {
                if (formGroup) {
                    const inputs = formGroup.querySelectorAll('input.input-target, .input-target input') as NodeListOf<HTMLInputElement>;
                    inputs.forEach(inp => {
                        inp.disabled = !check.checked;
                    });
                }
            };
        });

        // If leaving batch mode, re-enable all fields
        if (!active) {
            modal.querySelectorAll('input.input-target, .input-target input').forEach((inp: any) => {
                inp.disabled = false;
            });
        }
    }

    renderRoutePluginsList(plugins: Plugin[], route: Route | any, callbacks: any = {}) {
        const container = document.getElementById('pluginsList');
        if (!container) return;

        // Ensure visible (might have been hidden by batch mode)
        container.style.display = '';

        const entityNameEl = document.getElementById('pluginsEntityName');
        if (entityNameEl) {
            entityNameEl.textContent = route.name || route.username || route.id;
        }

        if (!plugins || plugins.length === 0) {
            container.innerHTML = `
                <div class="plugin-empty-state">
                    <i class="ph ph-plug"></i>
                    <p>${i18n.t('plugins.no_plugins')}</p>
                    <span class="text-muted small">${i18n.t('plugins.select_placeholder')}</span>
                </div>
            `;
            return;
        }

        container.innerHTML = plugins.map(plugin => {
            const icon = getPluginIcon(plugin.name);
            const isEnabled = plugin.enabled !== false;
            const statusClass = isEnabled ? 'plugin-enabled' : 'plugin-disabled';
            const statusBadge = isEnabled
                ? `<span class="badge badge-success">${i18n.t('plugins.enabled')}</span>`
                : `<span class="badge badge-danger">${i18n.t('plugins.disabled')}</span>`;

            return `
                <div class="plugin-item ${statusClass}" data-plugin-id="${escapeHtml(plugin.id)}">
                    <div class="plugin-item-info">
                        <span class="plugin-item-icon">${icon}</span>
                        <div>
                            <div class="plugin-item-name">${escapeHtml(plugin.name)}</div>
                            <div class="plugin-item-id">${escapeHtml(plugin.id)}</div>
                        </div>
                    </div>
                    <div class="plugin-item-status">
                        ${statusBadge}
                        <label class="toggle-switch" title="${isEnabled ? i18n.t('actions.disconnect') : i18n.t('actions.connect')}">
                            <input type="checkbox" class="plugin-toggle" data-id="${escapeHtml(plugin.id)}" ${isEnabled ? 'checked' : ''}>
                            <span class="toggle-slider"></span>
                        </label>
                    </div>
                    <div class="plugin-item-actions">
                        <button class="btn-icon plugin-edit-btn" data-id="${escapeHtml(plugin.id)}" title="${i18n.t('actions.edit')}">
                            <i class="ph ph-pencil-simple"></i>
                        </button>
                        <button class="btn-icon text-danger plugin-delete-btn" data-id="${escapeHtml(plugin.id)}" title="${i18n.t('actions.delete')}">
                            <i class="ph ph-trash"></i>
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        container.querySelectorAll('.plugin-toggle').forEach((toggle: any) => {
            toggle.addEventListener('change', (e: any) => {
                if (callbacks.onToggle) {
                    callbacks.onToggle(e.target.dataset.id, e.target.checked);
                }
            });
        });

        container.querySelectorAll('.plugin-edit-btn').forEach((btn: any) => {
            btn.addEventListener('click', () => {
                const pluginId = btn.dataset.id;
                const plugin = plugins.find(p => p.id === pluginId);
                if (callbacks.onEdit && plugin) {
                    callbacks.onEdit(plugin);
                }
            });
        });

        container.querySelectorAll('.plugin-delete-btn').forEach((btn: any) => {
            btn.addEventListener('click', () => {
                if (callbacks.onDelete) {
                    callbacks.onDelete(btn.dataset.id);
                }
            });
        });
    }

    renderPluginConfigForm(plugin: Plugin | null, schema: any, pluginName: string) {
        const container = document.getElementById('pluginConfigForm');
        const nameEl = document.getElementById('pluginConfigName');
        const titleEl = document.getElementById('pluginConfigTitle');

        if (nameEl) nameEl.textContent = pluginName;
        if (titleEl) titleEl.textContent = plugin
            ? `${i18n.t('actions.edit')} Plugin`
            : `${i18n.t('actions.create')} Plugin`;

        if (!container) return;

        const configFields = schema?.fields?.find((field: any) => field.config)?.config?.fields;
        if (!Array.isArray(configFields)) {
            container.innerHTML = `
                <div class="plugin-config-group">
                    <label>${i18n.t('plugins.config') || 'Configuração JSON'}</label>
                    <textarea id="pluginConfigJson" class="form-control font-monospace"
                        style="height: 200px;">${escapeHtml(JSON.stringify(plugin?.config || {}, null, 2))}</textarea>
                </div>
            `;
            return;
        }

        const renderField = (fieldName: string, meta: any, currentPath: string, currentValue: any): string => {
            const fieldId = `plg_${currentPath.replace(/\./g, '_')}`;
            const required = meta.required ? '<span class="text-danger">*</span>' : '';
            const help = meta.description
                ? `<small class="text-muted" style="display: block; margin-top: 4px; font-size: 0.75rem;"><i class="ph ph-info"></i> ${escapeHtml(meta.description)}</small>`
                : '';

            if (meta.type === 'record') {
                let recHtml = `<div class="plugin-config-record-group" style="${currentPath.includes('.') ? 'margin-left: 20px; border-left: 2px solid rgba(255,255,255,0.05); padding-left: 10px;' : ''}">`;
                recHtml += `<label class="fw-bold text-light mb-2" style="display: block; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.5px;">${escapeHtml(fieldName)} ${required}</label>`;
                if (help) recHtml += `<div class="mb-2">${help}</div>`;
                const recordFields = meta.fields || [];
                recordFields.forEach((subFieldObj: any) => {
                    const [subName, subMeta] = Object.entries(subFieldObj)[0] as [string, any] || [null, null];
                    if (!subName || !subMeta) return;
                    const subValue = Object.prototype.hasOwnProperty.call(currentValue ?? {}, subName) ? currentValue[subName] : subMeta.default;
                    recHtml += renderField(subName, subMeta, `${currentPath}.${subName}`, subValue);
                });
                recHtml += `</div>`;
                return recHtml;
            }

            let html = `<div class="plugin-config-group" style="${currentPath.includes('.') ? 'margin-left: 20px; border-left: 2px solid rgba(255,255,255,0.05); padding-left: 10px;' : ''}">`;
            html += `<label for="${escapeHtml(fieldId)}">${escapeHtml(fieldName)} ${required}</label>`;

            if (meta.type === 'boolean' && currentValue == null) {
                html += `<select class="form-control plugin-config-field" id="${escapeHtml(fieldId)}"
                    data-field="${escapeHtml(currentPath)}" data-type="optional-boolean">
                    <option value="">—</option><option value="true">true</option><option value="false">false</option>
                </select>${help}`;
            } else if (meta.type === 'boolean') {
                html += `
                    <label class="checkbox-label">
                        <input type="checkbox" class="plugin-config-field"
                            id="${escapeHtml(fieldId)}"
                            data-field="${escapeHtml(currentPath)}"
                            data-type="boolean"
                            ${currentValue ? 'checked' : ''}>
                        ${escapeHtml(meta.description || i18n.t('plugins.enabled') || 'Ativo')}
                    </label>
                `;
            } else if (meta.type === 'number' || meta.type === 'integer') {
                html += `
                    <input type="number" class="form-control plugin-config-field"
                        id="${escapeHtml(fieldId)}"
                        data-field="${escapeHtml(currentPath)}"
                        data-type="${escapeHtml(meta.type)}"
                        step="${meta.type === 'integer' ? '1' : 'any'}"
                        value="${escapeHtml(currentValue)}">
                    ${help}
                `;
            } else if (['map', 'foreign', 'any'].includes(meta.type)
                || (['array', 'set'].includes(meta.type) && !['string', 'integer', 'number'].includes(meta.elements?.type))
                || (Array.isArray(currentValue) && currentValue.some(value => typeof value === 'string' && value.includes(',')))) {
                const value = currentValue == null ? '' : JSON.stringify(currentValue, null, 2);
                html += `<textarea class="form-control plugin-config-field font-monospace"
                    id="${escapeHtml(fieldId)}" data-field="${escapeHtml(currentPath)}"
                    data-type="json" placeholder="JSON">${escapeHtml(value)}</textarea>${help}`;
            } else if (meta.type === 'array' || meta.type === 'set') {
                const elemType = meta.elements.type;
                html += `
                    <input type="text" class="form-control plugin-config-field"
                        id="${escapeHtml(fieldId)}"
                        data-field="${escapeHtml(currentPath)}"
                        data-type="${escapeHtml(meta.type)}"
                        data-element-type="${escapeHtml(elemType)}"
                        data-list-present="${Array.isArray(currentValue)}"
                        value="${escapeHtml(Array.isArray(currentValue) ? currentValue.join(', ') : currentValue)}"
                        placeholder="valor1, valor2...">
                    <small class="text-muted" style="display: block; margin-top: 4px; font-size: 0.75rem;">
                        <i class="ph ph-info"></i> ${i18n.t('plugins.list_hint') || 'Separe os valores por vírgula para campos de lista (array/set).'}
                    </small>
                    ${help}
                `;
            } else if (meta.one_of) {
                const options = meta.one_of.map((o: any) =>
                    `<option value="${escapeHtml(o)}" ${o === currentValue ? 'selected' : ''}>${escapeHtml(o)}</option>`
                ).join('');
                html += `
                    <select class="form-control plugin-config-field"
                        id="${escapeHtml(fieldId)}"
                        data-field="${escapeHtml(currentPath)}"
                        data-type="select">
                        <option value="">—</option>
                        ${options}
                    </select>
                    ${help}
                `;
            } else {
                html += `
                    <input type="text" class="form-control plugin-config-field"
                        id="${escapeHtml(fieldId)}"
                        data-field="${escapeHtml(currentPath)}"
                        value="${escapeHtml(currentValue)}">
                    ${help}
                `;
            }
            html += `</div>`;
            return html;
        };

        let html = '';

        configFields.forEach((fieldObj: any) => {
            const [fieldName, meta] = Object.entries(fieldObj)[0] as [string, any] || [null, null];
            if (!fieldName || !meta) return;
            if (meta.auto === true) return;
            const currentValue = Object.prototype.hasOwnProperty.call(plugin?.config ?? {}, fieldName)
                ? plugin!.config[fieldName]
                : meta.default;
            html += renderField(fieldName, meta, fieldName, currentValue);
        });

        container.innerHTML = html;
    }


    renderCredentialForm(type: string) {
        const container = document.getElementById('credentialFields');
        const title = document.getElementById('credentialModalTitle');
        if (title) title.innerText = `${i18n.t('actions.new')} ${i18n.t('consumers.credentials.title')} (${type})`;

        if (!container) return;
        container.innerHTML = '';

        let html = '';
        if (type === 'basic-auth') {
            html = `
                <div class="form-group">
                    <label>${i18n.t('consumers.username')}</label>
                    <input type="text" id="cred_username" class="form-control">
                </div>
                <div class="form-group">
                    <label>${i18n.t('auth.password')}</label>
                    <input type="password" id="cred_password" class="form-control">
                </div>
             `;
        } else if (type === 'key-auth') {
            html = `
                <div class="form-group">
                    <label>Key (Opcional)</label>
                    <input type="text" id="cred_key" class="form-control" placeholder="">
                </div>
             `;
        } else if (type === 'jwt') {
            html = `
                <div class="form-group"><label>Key</label><input type="text" id="cred_key" class="form-control"></div>
                <div class="form-group"><label>Algorithm</label><select id="cred_algorithm" class="form-control"><option>HS256</option><option>RS256</option></select></div>
                <div class="form-group"><label>RSA Public Key (se RS256)</label><textarea id="cred_rsa_public_key" class="form-control"></textarea></div>
                <div class="form-group"><label>Secret (se HS256)</label><input type="text" id="cred_secret" class="form-control"></div>
             `;
        } else if (type === 'hmac-auth') {
            html = `
                <div class="form-group"><label>${i18n.t('consumers.username')}</label><input type="text" id="cred_username" class="form-control"></div>
                <div class="form-group"><label>Secret</label><input type="text" id="cred_secret" class="form-control"></div>
            `;
        } else if (type === 'oauth2') {
            html = `
                <div class="form-group"><label>${i18n.t('services.name')}</label><input type="text" id="cred_name" class="form-control"></div>
                <div class="form-group"><label>Client ID</label><input type="text" id="cred_client_id" class="form-control"></div>
                <div class="form-group"><label>Client Secret</label><input type="text" id="cred_client_secret" class="form-control"></div>
                <div class="form-group"><label>Redirect URIs</label><input type="text" id="cred_redirect_uris" class="form-control" placeholder="comma separated"></div>
             `;
        }

        container.innerHTML = html;
    }

    getCredentialFormData(type: string) {
        const data: any = {};
        if (type === 'basic-auth') {
            data.username = (document.getElementById('cred_username') as HTMLInputElement).value;
            const password = (document.getElementById('cred_password') as HTMLInputElement).value;
            if (password) data.password = password;
        } else if (type === 'key-auth') {
            const k = (document.getElementById('cred_key') as HTMLInputElement).value;
            if (k) data.key = k;
        } else if (type === 'jwt') {
            data.key = (document.getElementById('cred_key') as HTMLInputElement).value;
            data.algorithm = (document.getElementById('cred_algorithm') as HTMLInputElement).value;
            const rsa = (document.getElementById('cred_rsa_public_key') as HTMLInputElement).value;
            const sec = (document.getElementById('cred_secret') as HTMLInputElement).value;
            if (rsa) data.rsa_public_key = rsa;
            if (sec) data.secret = sec;
        } else if (type === 'hmac-auth') {
            data.username = (document.getElementById('cred_username') as HTMLInputElement).value;
            const s = (document.getElementById('cred_secret') as HTMLInputElement).value;
            if (s) data.secret = s;
        } else if (type === 'oauth2') {
            data.name = (document.getElementById('cred_name') as HTMLInputElement).value;
            const cid = (document.getElementById('cred_client_id') as HTMLInputElement).value;
            const csc = (document.getElementById('cred_client_secret') as HTMLInputElement).value;
            const uris = (document.getElementById('cred_redirect_uris') as HTMLInputElement).value;
            if (cid) data.client_id = cid;
            if (csc) data.client_secret = csc;
            if (uris) data.redirect_uris = uris.split(',').map(u => u.trim());
        }
        return data;
    }

    populateCredentialForm(type: string, data: any) {
        if (!data) return;

        if (type === 'basic-auth') {
            const u = document.getElementById('cred_username') as HTMLInputElement;
            if (u) u.value = data.username || '';
        } else if (type === 'key-auth') {
            const k = document.getElementById('cred_key') as HTMLInputElement;
            if (k) k.value = data.key || '';
        } else if (type === 'jwt') {
            const k = document.getElementById('cred_key') as HTMLInputElement;
            const alg = document.getElementById('cred_algorithm') as HTMLInputElement;
            const rsa = document.getElementById('cred_rsa_public_key') as HTMLInputElement;
            const sec = document.getElementById('cred_secret') as HTMLInputElement;

            if (k) k.value = data.key || '';
            if (alg) alg.value = data.algorithm || 'HS256';
            if (rsa) rsa.value = data.rsa_public_key || '';
            if (sec) sec.value = data.secret || '';
        } else if (type === 'hmac-auth') {
            const u = document.getElementById('cred_username') as HTMLInputElement;
            const s = document.getElementById('cred_secret') as HTMLInputElement;
            if (u) u.value = data.username || '';
            if (s) s.value = data.secret || '';
        } else if (type === 'oauth2') {
            const n = document.getElementById('cred_name') as HTMLInputElement;
            const cid = document.getElementById('cred_client_id') as HTMLInputElement;
            const csc = document.getElementById('cred_client_secret') as HTMLInputElement;
            const uris = document.getElementById('cred_redirect_uris') as HTMLInputElement;

            if (n) n.value = data.name || '';
            if (cid) cid.value = data.client_id || '';
            if (csc) csc.value = data.client_secret || '';
            if (uris) uris.value = (data.redirect_uris || []).join(', ');
        }
    }
}
