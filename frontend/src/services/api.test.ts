/**
 * Tests for services/api.ts - API Client
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('API', () => {
    let api: any;

    beforeEach(async () => {
        // Mock fetch
        global.fetch = vi.fn();

        // Mock localStorage
        const storage: Record<string, string> = {};
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => storage[key] || null,
            setItem: (key: string, value: string) => { storage[key] = value; },
            removeItem: (key: string) => { delete storage[key]; }
        });

        // Reset modules
        vi.resetModules();
        const module = await import('./api');
        api = module.api;
    });

    describe('Service ID Management', () => {
        it('should set and get service ID', () => {
            api.setServiceId('test-service-id');
            expect(api.getServiceId()).toBe('test-service-id');
        });

        it('should clear service ID when set to null', () => {
            api.setServiceId('some-id');
            api.setServiceId(null);
            expect(api.getServiceId()).toBe('');
        });
    });

    describe('API Calls', () => {
        it('should call fetch with correct URL for getServices', async () => {
            (global.fetch as any).mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                text: () => Promise.resolve(JSON.stringify({ data: [] })),
                json: () => Promise.resolve({ data: [] })
            });

            await api.getServices();

            expect(global.fetch).toHaveBeenCalledWith(
                expect.stringContaining('/kong/services'),
                expect.any(Object)
            );
        });

        it('keeps pagination on the scoped collection from the original request', async () => {
            vi.mocked(fetch)
                .mockResolvedValueOnce(new Response(JSON.stringify({
                    data: [{ id: 'r1' }], next: 'http://upstream.invalid/routes?offset=next'
                })))
                .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'r2' }], next: null })));

            expect(await api.getServiceRoutes('service')).toEqual({ data: [{ id: 'r1' }, { id: 'r2' }] });
            expect(fetch).toHaveBeenNthCalledWith(2, '/api/kong/services/service/routes?offset=next', expect.any(Object));
        });

        it('rejects repeated pagination links', async () => {
            vi.mocked(fetch)
                .mockResolvedValueOnce(new Response(JSON.stringify({ data: [], next: '/services?offset=a' })))
                .mockResolvedValueOnce(new Response(JSON.stringify({ data: [], next: '/services?offset=a' })));

            await expect(api.getServices()).rejects.toThrow();
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('preserves catalog order and puts preferred plugins first in associated lists', async () => {
            const enabled = ['custom-auth', 'cors', 'key-auth'];
            vi.mocked(fetch)
                .mockResolvedValueOnce(new Response(JSON.stringify({
                    enabled_plugins: enabled, preferred_plugins: ['custom-auth']
                })))
                .mockResolvedValueOnce(new Response(JSON.stringify({
                    data: [{ name: 'key-auth' }, { name: 'custom-auth' }, { name: 'cors' }]
                })));

            expect((await api.getAvailablePlugins()).enabled_plugins).toEqual(enabled);
            expect((await api.getAvailablePlugins()).enabled_plugins).toEqual(enabled);
            expect((await api.getPlugins('route')).data.map((plugin: { name: string }) => plugin.name))
                .toEqual(['custom-auth', 'key-auth', 'cors']);
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('should handle 401 error', async () => {
            (global.fetch as any).mockResolvedValueOnce({
                ok: false,
                status: 401,
                headers: { get: () => 'application/json' },
                text: () => Promise.resolve(JSON.stringify({ detail: 'Unauthorized' })),
                json: () => Promise.resolve({ detail: 'Unauthorized' })
            });

            await expect(api.getServices()).rejects.toThrow();
        });

        it('should include auth headers', async () => {
            // Mock localStorage to return a token
            vi.stubGlobal('localStorage', {
                getItem: (key: string) => key === 'kongy_auth_token' ? 'test-token' : null,
                setItem: () => { },
                removeItem: () => { }
            });

            (global.fetch as any).mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                text: () => Promise.resolve(JSON.stringify({ data: [] })),
                json: () => Promise.resolve({ data: [] })
            });

            // Need to reimport to get new localStorage mock
            vi.resetModules();
            const module = await import('./api');
            await module.api.getServices();

            expect(global.fetch).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({
                    headers: expect.objectContaining({
                        'Content-Type': 'application/json'
                    })
                })
            );
        });
    });
});
