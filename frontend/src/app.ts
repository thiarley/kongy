/**
 * Main Application Controller
 * Refactored to use modular views
 */
import { auth } from './services/auth';
import { api } from './services/api';
import { i18n } from './services/i18n';
import { UI } from './ui';
import { store } from './store';
import { runAction, showToast, validateRequiredFields } from './utils';
import type { Service } from './types/kong';

// Import views
import {
    confirmAction,
    loadDashboard,
    loadServicesView,
    handleAddService,
    bindServiceCallbacks,
    refreshRoutes,
    handleAddRoute,
    handleExportRoutes,
    handleDownloadImportExample,
    handleLoadFile,
    handleBatchEdit,
    bindRouteCallbacks,
    loadConsumersView,
    loadConsumerDetails,
    loadConsumerAcls,
    loadConsumerCredentials,
    loadConsumerPlugins,
    handleAddConsumer,
    getCurrentConsumer,
    loadUpstreamsView,
    handleAddUpstream,
    handleAddTarget,
    loadCertificatesView,
    handleAddCertificate,
    populatePluginSelect,
    handleAddPlugin,
    handleSavePluginConfig,
    bindPluginCallbacks,
    handleBatchPlugin,
    handleBatchDelete
} from './views';

const VIEWS = {
    LOADING: 'view-loading',
    SERVICES: 'view-services',
    ROUTES: 'view-routes',
    CONSUMERS: 'view-consumers',
    UPSTREAMS: 'view-upstreams',
    CERTIFICATES: 'view-certificates',
    DASHBOARD: 'view-dashboard',
    SETTINGS: 'settingsModal',
    CONSUMER_DETAILS: 'view-consumer-details'
};

export class App {
    private ui: UI;
    private currentService: Service | null = null;
    private currentView = 'services';
    private suppressHashChange = false;

    constructor() {
        this.ui = new UI(api);
    }

    async init() {
        console.log('[DEBUG] App.init started');
        await i18n.init(); // Initialize i18n
        this.ui.init();
        console.log('[DEBUG] UI.init finished');
        this.bindEvents();

        // Check authentication
        if (auth.isAuthenticated()) {
            await this.restoreStateFromUrl();
        } else {
            this.switchView('LOADING');
        }

        // Setup plugin select
        await populatePluginSelect();
    }

    // ==================== View Switching ====================

    switchView(viewName: keyof typeof VIEWS | string) {
        const normalizedView = String(viewName).toLowerCase();
        if (normalizedView !== 'loading') {
            this.currentView = normalizedView;
            store.setCurrentView(normalizedView);
        }

        // Try direct lookup, then uppercase lookup (for 'services' -> 'SERVICES'), then use as is
        const viewId = VIEWS[viewName as keyof typeof VIEWS] ||
            VIEWS[viewName.toUpperCase() as keyof typeof VIEWS] ||
            viewName;

        // Hide all views
        document.querySelectorAll('.view-section').forEach(v => v.classList.add('hidden'));
        document.getElementById('view-loading')?.classList.add('hidden');

        // Manage App Layout visibility
        if (viewName === 'LOADING') {
            document.getElementById('app-layout')?.classList.add('hidden');
        } else {
            document.getElementById('app-layout')?.classList.remove('hidden');
        }

        // Show target view
        const target = document.getElementById(viewId);
        if (target) target.classList.remove('hidden');

        // Update nav active state
        document.querySelectorAll('.btn-nav').forEach(item => item.classList.remove('active'));
        const navItem = document.querySelector(`.btn-nav[data-view="${normalizedView}"]`);
        if (navItem) navItem.classList.add('active');

        if (normalizedView !== 'loading' && normalizedView !== 'consumer_details') {
            this.updateUrlState(normalizedView);
        }
    }

    private parseHashRoute() {
        const hash = window.location.hash.replace(/^#/, '');
        const [pathPart, queryString = ''] = hash.split('?');
        const cleanPath = pathPart.replace(/^\//, '') || 'services';
        const params = new URLSearchParams(queryString);
        return {
            view: cleanPath,
            serviceId: params.get('service')
        };
    }

    private buildHash(view: string, serviceId?: string | null) {
        const params = new URLSearchParams();
        if (serviceId) {
            params.set('service', serviceId);
        }
        const query = params.toString();
        return `#/${view}${query ? `?${query}` : ''}`;
    }

    private updateUrlState(view: string, serviceId: string | null = api.getServiceId()) {
        const safeView = view === 'routes' && !serviceId ? 'services' : view;
        const hash = this.buildHash(safeView, safeView === 'routes' ? serviceId : null);
        if (window.location.hash === hash) return;

        this.suppressHashChange = true;
        window.location.hash = hash;
        window.setTimeout(() => {
            this.suppressHashChange = false;
        }, 0);
    }

    async updateServiceContext(service: Service | null, syncUrl = true) {
        this.currentService = service;
        api.setServiceId(service?.id || null);
        this.ui.updateSelectedService(service);

        if (syncUrl) {
            this.updateUrlState(this.currentView, service?.id || null);
        }
    }

    private async ensureServiceLoaded(serviceId: string | null) {
        if (!serviceId) {
            await this.updateServiceContext(null, false);
            return null;
        }

        if (this.currentService?.id === serviceId) {
            return this.currentService;
        }

        const service = await api.getService(serviceId);
        await this.updateServiceContext(service, false);
        return service;
    }

    private async restoreStateFromUrl() {
        const { view, serviceId } = this.parseHashRoute();

        try {
            if (serviceId) {
                await this.ensureServiceLoaded(serviceId);
            } else {
                await this.updateServiceContext(null, false);
            }
        } catch (e: any) {
            showToast(`${i18n.t('messages.error')}: ${e.message}`, 'error');
            await this.updateServiceContext(null, false);
        }

        if (view === 'routes' && api.getServiceId()) {
            await this.refreshRoutes();
            return;
        }

        if (view === 'dashboard') {
            await this.loadDashboard();
            return;
        }

        if (view === 'consumers') {
            await this.loadConsumersView();
            return;
        }

        if (view === 'upstreams') {
            await this.loadUpstreamsView();
            return;
        }

        if (view === 'certificates') {
            await this.loadCertificatesView();
            return;
        }

        await this.loadServicesView();
    }

    // ==================== View Loaders (Delegating to modules) ====================

    async loadServicesView() {
        await loadServicesView(this.ui, {
            switchView: this.switchView.bind(this),
            updateServiceContext: this.updateServiceContext.bind(this),
            refreshRoutes: this.refreshRoutes.bind(this)
        });
    }

    async loadDashboard() {
        await loadDashboard({
            switchView: this.switchView.bind(this)
        });
    }

    async refreshRoutes() {
        if (!api.getServiceId()) {
            await this.loadServicesView();
            return;
        }
        this.switchView('ROUTES');
        await refreshRoutes();
    }

    async loadConsumersView() {
        await loadConsumersView(this.ui, {
            switchView: this.switchView.bind(this)
        });
    }

    async loadUpstreamsView() {
        await loadUpstreamsView(this.ui, {
            switchView: this.switchView.bind(this)
        });
    }

    async loadCertificatesView() {
        await loadCertificatesView(this.ui, {
            switchView: this.switchView.bind(this)
        });
    }

    // ==================== Event Bindings ====================

    bindEvents() {
        // Bind view callbacks from modules
        const serviceCallbacks = {
            switchView: this.switchView.bind(this),
            updateServiceContext: this.updateServiceContext.bind(this),
            refreshRoutes: this.refreshRoutes.bind(this)
        };

        const viewCallbacks = {
            switchView: this.switchView.bind(this)
        };

        // Bind view callbacks
        bindServiceCallbacks(this.ui, serviceCallbacks);
        bindRouteCallbacks(this.ui);
        bindPluginCallbacks(this.ui);

        document.getElementById('refreshDashboardBtn')?.addEventListener('click', event => {
            void runAction(() => this.loadDashboard(), { button: event.currentTarget as HTMLElement });
        });

        // --- Service Actions ---
        document.getElementById('addServiceBtn')?.addEventListener('click', () => {
            handleAddService(this.ui, serviceCallbacks);
        });
        document.getElementById('refreshServicesBtn')?.addEventListener('click', (event) => {
            runAction(() => this.loadServicesView(), { button: event.currentTarget as HTMLElement });
        });

        // --- Route Actions ---
        document.getElementById('refreshRoutesBtn')?.addEventListener('click', (event) => {
            runAction(() => this.refreshRoutes(), { button: event.currentTarget as HTMLElement });
        });
        document.getElementById('addRouteBtn')?.addEventListener('click', () => {
            handleAddRoute(this.ui);
        });
        document.getElementById('exportRoutesBtn')?.addEventListener('click', event => {
            void runAction(handleExportRoutes, { button: event.currentTarget as HTMLElement });
        });
        document.getElementById('loadFileBtn')?.addEventListener('click', () => {
            document.getElementById('routeFileInput')?.click();
        });
        document.getElementById('downloadImportExampleBtn')?.addEventListener('click', () => {
            handleDownloadImportExample();
        });
        document.getElementById('routeFileInput')?.addEventListener('change', (e) => {
            handleLoadFile(e);
        });
        document.getElementById('batchEditBtn')?.addEventListener('click', () => {
            handleBatchEdit(this.ui);
        });
        document.getElementById('pluginBatchBtn')?.addEventListener('click', () => {
            handleBatchPlugin(this.ui);
        });
        document.getElementById('deleteSelectedBtn')?.addEventListener('click', () => {
            handleBatchDelete(this.ui);
        });

        // --- Route Table Sorting ---
        document.querySelectorAll('#routesTable th.sortable').forEach(th => {
            th.querySelector('button')?.addEventListener('click', () => {
                const key = th.getAttribute('data-sort');
                if (key) {
                    store.setSort(key);
                }
            });
        });

        // --- Consumer Actions ---
        document.getElementById('refreshConsumersBtn')?.addEventListener('click', (event) => {
            runAction(() => this.loadConsumersView(), { button: event.currentTarget as HTMLElement });
        });
        document.getElementById('addConsumerBtn')?.addEventListener('click', () => {
            handleAddConsumer(this.ui, viewCallbacks);
        });

        // --- Upstream Actions ---
        document.getElementById('refreshUpstreamsBtn')?.addEventListener('click', (event) => {
            runAction(() => this.loadUpstreamsView(), { button: event.currentTarget as HTMLElement });
        });
        document.getElementById('addUpstreamBtn')?.addEventListener('click', () => {
            handleAddUpstream(this.ui, viewCallbacks);
        });

        // --- Certificate Actions ---
        document.getElementById('refreshCertificatesBtn')?.addEventListener('click', (event) => {
            runAction(() => this.loadCertificatesView(), { button: event.currentTarget as HTMLElement });
        });
        document.getElementById('addCertificateBtn')?.addEventListener('click', () => {
            handleAddCertificate(this.ui, viewCallbacks);
        });

        // --- Search ---
        document.getElementById('routeSearch')?.addEventListener('input', (e) => {
            store.setSearchFilter((e.target as HTMLInputElement).value);
        });
        document.getElementById('routeMethodFilter')?.addEventListener('change', event => {
            store.setFilter('method', (event.target as HTMLSelectElement).value || null);
        });
        document.getElementById('routePluginFilter')?.addEventListener('change', event => {
            const value = (event.target as HTMLSelectElement).value;
            store.setFilter('hasPlugins', value ? value === 'yes' : null);
        });
        document.getElementById('clearRouteFilters')?.addEventListener('click', () => {
            for (const id of ['routeSearch', 'routeMethodFilter', 'routePluginFilter']) {
                (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value = '';
            }
            store.clearFilters();
            document.getElementById('routeSearch')?.focus();
        });
        document.getElementById('clearRouteSelection')?.addEventListener('click', () => store.clearSelection());
        document.getElementById('previousRoutePage')?.addEventListener('click', () => this.ui.changeRoutePage(-1));
        document.getElementById('nextRoutePage')?.addEventListener('click', () => this.ui.changeRoutePage(1));
        document.getElementById('consumerSearch')?.addEventListener('input', () => {
            this.ui.renderConsumers(store.state.consumers);
        });

        document.getElementById('selectAllRoutes')?.addEventListener('change', (e) => {
            store.selectAllRoutes((e.target as HTMLInputElement).checked);
        });

        document.getElementById('closeServiceContextBtn')?.addEventListener('click', async () => {
            await this.updateServiceContext(null);
            await this.loadServicesView();
        });

        document.getElementById('servicePluginsBtn')?.addEventListener('click', () => {
            if (this.currentService) {
                this.ui.triggerServicePlugins(this.currentService);
            }
        });

        window.addEventListener('hashchange', async () => {
            if (this.suppressHashChange || !auth.isAuthenticated()) return;
            await this.restoreStateFromUrl();
        });

        // --- Navigation ---
        document.querySelectorAll('.btn-nav').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const view = (e.currentTarget as HTMLElement).dataset.view;
                if (view) {
                    runAction(async () => {
                        if (view === 'services') await this.loadServicesView();
                        else if (view === 'routes') {
                            if (!api.getServiceId()) {
                                await this.loadServicesView();
                            } else {
                                await this.refreshRoutes();
                            }
                        }
                        else if (view === 'consumers') await this.loadConsumersView();
                        else if (view === 'upstreams') await this.loadUpstreamsView();
                        else if (view === 'certificates') await this.loadCertificatesView();
                        else if (view === 'dashboard') await this.loadDashboard();
                        else this.switchView(view);
                    }, { button: e.currentTarget as HTMLElement });
                }
            });
        });

        // Save plugin config
        document.getElementById('savePluginConfigBtn')?.addEventListener('click', () => {
            handleSavePluginConfig(this.ui);
        });

        // Add target
        document.getElementById('addTargetBtn')?.addEventListener('click', () => {
            handleAddTarget(this.ui);
        });

        // --- Consumer Triggers ---
        this.ui.triggerConsumerDelete = async (consumer: any) => {
            if (await confirmAction(i18n.t('consumers.delete_confirm', { name: consumer.username || consumer.id }))) {
                await runAction(async () => {
                    await api.deleteConsumer(consumer.id);
                    await this.loadConsumersView();
                    showToast(i18n.t('consumers.delete_success'), 'success');
                });
            }
        };

        this.ui.triggerConsumerDetails = (consumer: any) => {
            loadConsumerDetails(this.ui, consumer, { switchView: this.switchView.bind(this) });
        };

        // --- Consumer ACLs & Credentials ---
        document.getElementById('addAclBtn')?.addEventListener('click', () => {
            this.ui.openModal('aclModal');
        });

        document.getElementById('saveAclBtn')?.addEventListener('click', async (event) => {
            const consumer = getCurrentConsumer();
            if (!consumer) return;

            const button = event.currentTarget as HTMLElement;
            const modal = document.getElementById('aclModal');
            const group = (document.getElementById('acl_group') as HTMLInputElement)?.value;
            if (!group) {
                validateRequiredFields([{ id: 'acl_group', message: i18n.t('errors.group_required') }], modal || document);
                return showToast(i18n.t('errors.group_required'), 'warning');
            }

            const aclId = modal?.dataset.aclId; // if present, it's edit

            await runAction(async () => {
                if (aclId) {
                    await api.updateConsumerAcl(consumer.id, aclId, group);
                    showToast(i18n.t('consumers.acls.update_success'), 'success');
                    delete modal?.dataset.aclId;
                } else {
                    await api.addConsumerAcl(consumer.id, group);
                    showToast(i18n.t('consumers.acls.add_success'), 'success');
                }
                await loadConsumerAcls(consumer.id);
                this.ui.closeModal('aclModal');
                (document.getElementById('acl_group') as HTMLInputElement).value = '';
            }, { button });
        });

        document.getElementById('addCredentialBtn')?.addEventListener('click', () => {
            const activeTab = document.querySelector('.credential-tabs .tab-btn.active') as HTMLElement;
            const type = activeTab?.dataset.cred || 'basic-auth';
            const modal = document.getElementById('credentialModal');
            if (modal) {
                delete modal.dataset.credId; // clear edit state
                delete modal.dataset.mode;
            }
            this.ui.renderCredentialForm(type);
            this.ui.openModal('credentialModal');
        });

        document.getElementById('saveCredentialBtn')?.addEventListener('click', async (event) => {
            const consumer = getCurrentConsumer();
            if (!consumer) return;

            const button = event.currentTarget as HTMLElement;
            const activeTab = document.querySelector('.credential-tabs .tab-btn.active') as HTMLElement;
            const type = activeTab?.dataset.cred || 'basic-auth';
            const data = this.ui.getCredentialFormData(type);
            const modal = document.getElementById('credentialModal');
            const credId = modal?.dataset.credId;

            await runAction(async () => {
                if (credId) {
                    await api.updateConsumerCredential(consumer.id, type, credId, data);
                    showToast(i18n.t('consumers.credentials.update_success'), 'success');
                    delete modal?.dataset.credId;
                } else {
                    await api.createConsumerCredential(consumer.id, type, data);
                    showToast(i18n.t('consumers.credentials.add_success'), 'success');
                }

                await loadConsumerCredentials(consumer.id, type, this.ui);
                this.ui.closeModal('credentialModal');
            }, { button });
        });

        document.getElementById('addConsumerPluginBtn')?.addEventListener('click', () => {
            const consumer = getCurrentConsumer();
            if (!consumer) return;

            this.ui.openModal('pluginsModal');
            const modal = document.getElementById('pluginsModal');
            if (modal) {
                modal.dataset.entityType = 'consumer';
                modal.dataset.entityId = consumer.id;
                modal.dataset.pluginId = '';
                modal.dataset.mode = ''; // Clear batch mode
            }
            populatePluginSelect();
            const list = document.getElementById('pluginsList');
            if (list) list.style.display = 'none';
        });

        // --- Generic Plugin Add ---
        document.getElementById('addPluginBtn')?.addEventListener('click', () => {
            handleAddPlugin(this.ui);
        });

        // --- Settings Action ---
        document.getElementById('settingsBtn')?.addEventListener('click', () => {
            this.ui.openModal('settingsModal');
            api.getConnectionConfig()
                .then((config: any) => {
                    const input = document.getElementById('conf_kong_url') as HTMLInputElement;
                    if (input) input.value = config.kong_admin_url || '';
                })
                .catch((e: any) => {
                    showToast(`${i18n.t('messages.connection_error')}: ${e.message}`, 'error');
                });
        });

        document.getElementById('saveSettingsBtn')?.addEventListener('click', async (event) => {
            const button = event.currentTarget as HTMLElement;
            const url = (document.getElementById('conf_kong_url') as HTMLInputElement).value;
            if (!url) {
                validateRequiredFields([{ id: 'conf_kong_url', message: i18n.t('errors.required') }], document.getElementById('settingsModal') || document);
                return showToast(i18n.t('errors.required'), 'warning');
            }

            await runAction(async () => {
                await api.updateConnectionConfig(url);
                showToast(i18n.t('messages.connection_success'), 'success');
                this.ui.closeModal('settingsModal');
                await this.updateServiceContext(null, false);
                await this.loadServicesView();
            }, { button, errorMessage: i18n.t('messages.connection_error') });
        });

        document.getElementById('changePasswordBtn')?.addEventListener('click', async (event) => {
            const button = event.currentTarget as HTMLElement;
            const current = (document.getElementById('currentPassword') as HTMLInputElement).value;
            const newPass = (document.getElementById('newPassword') as HTMLInputElement).value;
            const confirm = (document.getElementById('confirmPassword') as HTMLInputElement).value;

            if (!validateRequiredFields([
                { id: 'currentPassword', message: i18n.t('errors.required') },
                { id: 'newPassword', message: i18n.t('errors.required') },
                { id: 'confirmPassword', message: i18n.t('errors.required') }
            ], document.getElementById('settingsModal') || document)) {
                return showToast(i18n.t('errors.required'), 'warning');
            }

            if (newPass !== confirm) return showToast(i18n.t('auth.passwords_do_not_match'), 'warning');

            await runAction(async () => {
                await auth.changePassword(current, newPass);
                showToast(i18n.t('auth.change_password_success'), 'success');
                (document.getElementById('changePasswordForm') as HTMLFormElement).reset();
                this.ui.closeModal('settingsModal');
                auth.logout();
            }, { button });
        });

        document.getElementById('logoutBtn')?.addEventListener('click', () => {
            auth.logout();
        });

        // Modal close buttons
        document.querySelectorAll('.modal-close, .close-modal, .modal [data-i18n="actions.cancel"]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const modal = btn.closest('.modal');
                if (modal) this.ui.closeModal(modal.id);
            });
        });

        this.setupConsumerTabs();
    }

    setupConsumerTabs() {
        // Main consumer tabs
        document.querySelectorAll('#view-consumer-details .tabs:not(.credential-tabs) .tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = (btn as HTMLElement).dataset.target;
                if (!target) return;

                // Update active tab
                document.querySelectorAll('#view-consumer-details .tabs:not(.credential-tabs) .tab-btn').forEach(t => t.classList.remove('active'));
                btn.classList.add('active');

                // Show target content
                document.querySelectorAll('#view-consumer-details .tab-content').forEach(c => c.classList.add('hidden'));
                document.getElementById(target)?.classList.remove('hidden');
            });
        });

        // Credential type tabs
        document.querySelectorAll('.credential-tabs .tab-btn').forEach(btn => {
            btn.addEventListener('click', (event) => {
                const type = (btn as HTMLElement).dataset.cred;
                const consumer = getCurrentConsumer();
                if (!type || !consumer) return;

                document.querySelectorAll('.credential-tabs .tab-btn').forEach(t => t.classList.remove('active'));
                btn.classList.add('active');

                runAction(() => loadConsumerCredentials(consumer.id, type, this.ui), {
                    button: event.currentTarget as HTMLElement
                });
            });
        });

        // Back button
        document.getElementById('backToConsumersBtn')?.addEventListener('click', (event) => {
            runAction(() => this.loadConsumersView(), { button: event.currentTarget as HTMLElement });
        });
    }
}
