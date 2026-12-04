import { Route, Consumer, RoutePluginSummary } from './types/kong';

interface State {
    routes: (Route & { source?: string, raw?: any })[];
    consumers: Consumer[];
    plugins: RoutePluginSummary[];
    enabledPlugins: string[];

    // Selection
    selectedRoutes: Set<string>;

    // UI State
    isLoading: boolean;
    routePluginsAvailable: boolean;
    currentView: string;

    // Filters
    filters: {
        search: string;
        method: string | null;
        access: 'publico' | 'privado' | null;
        hasPlugins: boolean | null;
    };
}

class Store {
    public state: State;
    private listeners: Function[];
    private pluginsByRoute = new Map<string, RoutePluginSummary[]>();
    private serviceId = '';
    public sortKey: string = 'created_at';
    public sortOrder: 'asc' | 'desc' = 'desc';

    constructor() {
        this.state = {
            routes: [],
            consumers: [],
            plugins: [],
            enabledPlugins: [],

            selectedRoutes: new Set(),

            isLoading: false,
            routePluginsAvailable: true,
            currentView: 'routes',

            filters: {
                search: '',
                method: null,
                access: null,
                hasPlugins: null
            }
        };

        this.listeners = [];
    }

    subscribe(listener: Function) {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    notify() {
        this.listeners.forEach(fn => fn(this.state));
    }

    setLoading(loading: boolean) {
        this.state.isLoading = loading;
        this.notify();
    }

    setCurrentView(view: string) {
        this.state.currentView = view;
        this.notify();
    }

    private replaceRoutes(routes: Route[]) {
        this.state.routes = routes.map(route => ({
            ...route,
            source: route.source || 'remote',
            raw: route.raw || route
        }));
        this.state.selectedRoutes.clear();
    }

    setRoutes(routes: Route[]) {
        this.replaceRoutes(routes);
        this.notify();
    }

    beginRoutesRefresh(serviceId: string) {
        if (serviceId !== this.serviceId) {
            this.serviceId = serviceId;
            this.replaceRoutes([]);
            this.indexPlugins([]);
            this.state.routePluginsAvailable = true;
        }
        this.setLoading(true);
    }

    setRoutesAndPlugins(routes: Route[], plugins: RoutePluginSummary[] | null) {
        this.replaceRoutes(routes);
        this.state.routePluginsAvailable = plugins !== null;
        this.indexPlugins(plugins || []);
        this.setLoading(false);
    }

    addRoute(route: Route) {
        this.state.routes = [...this.state.routes, {
            ...route,
            source: (route as any).source || 'local',
            raw: (route as any).raw || route
        }];
        this.notify();
    }

    updateRoute(routeId: string, updates: Partial<Route>) {
        const index = this.state.routes.findIndex(r => r.id === routeId);
        if (index !== -1) {
            this.state.routes = [...this.state.routes];
            this.state.routes[index] = {
                ...this.state.routes[index],
                ...(updates as any).raw || updates,
                raw: (updates as any).raw || { ...this.state.routes[index].raw, ...updates }
            };
            this.notify();
        }
    }

    removeRoute(routeId: string) {
        this.state.routes = this.state.routes.filter(r => r.id !== routeId);
        this.state.selectedRoutes.delete(routeId);
        this.notify();
    }

    addLocalRoutes(routes: Route[]) {
        const localRoutes: Route[] = routes.map(r => ({
            ...r,
            id: r.id || `local-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
            source: 'local' as const, // Fix type inference
            plugins: (r as any).plugins || [],
            raw: { ...r, plugins: (r as any).plugins || [] }
        }));

        this.state.routes = [...this.state.routes, ...localRoutes];
        localRoutes.forEach(r => {
            if (r.id) this.state.selectedRoutes.add(r.id);
        });
        this.notify();
    }

    clearLocalRoutes() {
        this.state.routes = this.state.routes.filter(r => r.source !== 'local');
        this.state.selectedRoutes = new Set(
            Array.from(this.state.selectedRoutes).filter(routeId =>
                this.state.routes.some(r => r.id === routeId)
            )
        );
        this.notify();
    }

    get localRoutes() {
        return this.state.routes.filter(r => r.source === 'local');
    }

    get remoteRoutes() {
        return this.state.routes.filter(r => r.source === 'remote');
    }

    selectRoute(routeId: string, isSelected: boolean) {
        if (isSelected) {
            this.state.selectedRoutes.add(routeId);
        } else {
            this.state.selectedRoutes.delete(routeId);
        }
        this.notify();
    }

    selectAllRoutes(isSelected: boolean) {
        if (isSelected) {
            this.filteredRoutes.forEach(r => {
                if (r.id) this.state.selectedRoutes.add(r.id);
            });
        } else {
            this.filteredRoutes.forEach(r => {
                if (r.id) this.state.selectedRoutes.delete(r.id);
            });
        }
        this.notify();
    }

    clearSelection() {
        this.state.selectedRoutes.clear();
        this.notify();
    }

    setConsumers(consumers: Consumer[]) {
        this.state.consumers = consumers;
        this.notify();
    }

    addConsumer(consumer: Consumer) {
        this.state.consumers.push(consumer);
        this.notify();
    }

    removeConsumer(consumerId: string) {
        this.state.consumers = this.state.consumers.filter(c => c.id !== consumerId);
        this.notify();
    }

    private indexPlugins(plugins: RoutePluginSummary[]) {
        this.state.plugins = plugins;
        this.pluginsByRoute.clear();
        for (const plugin of plugins) {
            if (!plugin.route) continue;
            const routePlugins = this.pluginsByRoute.get(plugin.route.id) || [];
            routePlugins.push(plugin);
            this.pluginsByRoute.set(plugin.route.id, routePlugins);
        }
    }

    setPlugins(plugins: RoutePluginSummary[]) {
        this.state.routePluginsAvailable = true;
        this.indexPlugins(plugins);
        this.notify();
    }

    setEnabledPlugins(plugins: string[]) {
        this.state.enabledPlugins = plugins;
        this.notify();
    }

    getRoutePlugins(routeId: string, includeDisabled = false) {
        const plugins = this.pluginsByRoute.get(routeId) || [];
        return includeDisabled ? plugins : plugins.filter(plugin => plugin.enabled);
    }

    setFilter(key: keyof State['filters'], value: any) {
        (this.state.filters as any)[key] = value;
        this.notify();
    }

    setSearchFilter(term: string) {
        this.state.filters.search = term.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
        this.notify();
    }

    clearFilters() {
        this.state.filters = {
            search: '',
            method: null,
            access: null,
            hasPlugins: null
        };
        this.notify();
    }

    setSort(key: string) {
        if (this.sortKey === key) {
            this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
        } else {
            this.sortKey = key;
            this.sortOrder = (key === 'created_at' || key === 'strip_path') ? 'desc' : 'asc';
        }
        this.notify();
    }

    get filteredRoutes() {
        const { search, method, access, hasPlugins } = this.state.filters;

        const filtered = this.state.routes.filter(r => {
            const raw = r.raw || r;

            if (search) {
                const searchableText = [
                    r.name || '',
                    r.id || '',
                    (raw.paths || []).join(' '),
                    (raw.methods || []).join(' '),
                    (raw.tags || []).join(' '),
                    (raw.hosts || []).join(' '),
                    raw.expression || '',
                    this.getRoutePlugins(r.id, true).map(plugin => plugin.name).join(' ')
                ].join(' ').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

                if (!searchableText.includes(search)) return false;
            }

            if (method === 'any' && raw.methods?.length) return false;
            if (method && method !== 'any' && !raw.methods?.includes(method)) return false;

            if (access) {
                const tags = raw.tags || [];
                const isPublic = tags.includes('publico');
                if (access === 'publico' && !isPublic) return false;
                if (access === 'privado' && isPublic) return false;
            }

            if (hasPlugins !== null && this.state.routePluginsAvailable) {
                const routePlugins = this.getRoutePlugins(r.id, true);
                if (hasPlugins && routePlugins.length === 0) return false;
                if (!hasPlugins && routePlugins.length > 0) return false;
            }

            return true;
        });

        return filtered.sort((a, b) => {
            const rawA = a.raw || a;
            const rawB = b.raw || b;

            let valA: any;
            let valB: any;

            switch (this.sortKey) {
                case 'name':
                    valA = (rawA.name || rawA.id || '').toLowerCase();
                    valB = (rawB.name || rawB.id || '').toLowerCase();
                    break;
                case 'paths':
                    valA = (rawA.paths || []).join(', ').toLowerCase();
                    valB = (rawB.paths || []).join(', ').toLowerCase();
                    break;
                case 'hosts':
                    valA = (rawA.hosts || []).join(', ').toLowerCase();
                    valB = (rawB.hosts || []).join(', ').toLowerCase();
                    break;
                case 'methods':
                    valA = (rawA.methods || []).join(', ');
                    valB = (rawB.methods || []).join(', ');
                    break;
                case 'plugins':
                    valA = this.getRoutePlugins(a.id, true).length;
                    valB = this.getRoutePlugins(b.id, true).length;
                    break;
                case 'strip_path':
                    valA = rawA.strip_path !== false ? 1 : 0;
                    valB = rawB.strip_path !== false ? 1 : 0;
                    break;
                case 'source':
                    valA = (a.source || '').toLowerCase();
                    valB = (b.source || '').toLowerCase();
                    break;
                case 'created_at':
                default:
                    valA = rawA.created_at || a.created_at || 0;
                    valB = rawB.created_at || b.created_at || 0;
                    break;
            }

            if (valA < valB) return this.sortOrder === 'asc' ? -1 : 1;
            if (valA > valB) return this.sortOrder === 'asc' ? 1 : -1;
            return 0;
        });
    }

    get selectedCount() {
        return this.state.selectedRoutes.size;
    }

    get selectedIds() {
        return Array.from(this.state.selectedRoutes).filter(Boolean);
    }

    get selectedRoutesArray() {
        return this.state.routes.filter(r => r.id && this.state.selectedRoutes.has(r.id));
    }

    get stats() {
        const routes = this.state.routes;
        const total = routes.length;
        const remote = routes.filter(r => r.source === 'remote').length;
        const local = routes.filter(r => r.source !== 'remote').length;
        const publicRoutes = routes.filter(r =>
            ((r as any).raw?.tags || r.tags || []).includes('publico')
        ).length;
        const withPlugins = routes.filter(r =>
            this.getRoutePlugins(r.id, true).length > 0
        ).length;

        return {
            total,
            remote,
            local,
            public: publicRoutes,
            private: total - publicRoutes,
            withPlugins,
            selected: this.selectedCount
        };
    }
}

export const store = new Store();
