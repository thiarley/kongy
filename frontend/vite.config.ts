import { cp } from 'node:fs/promises';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [{
        name: 'kongy-copy-locales',
        apply: 'build',
        async writeBundle({ dir }) {
            await cp('locales', `${dir}/locales`, { recursive: true });
        }
    }],
    server: {
        host: '0.0.0.0',
        port: 8081,
        proxy: {
            '/api': {
                target: process.env.BACKEND_URL || 'http://backend:8000', // Docker service name or local override
                changeOrigin: true
            }
        }
    },
    build: {
        target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
        outDir: 'dist',
        assetsDir: 'assets',
        emptyOutDir: true,
        rolldownOptions: {
            input: {
                main: 'index.html',
                login: 'login.html'
            }
        }
    }
})
