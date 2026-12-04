import Swal from 'sweetalert2';
import { api } from '../services/api';
import { i18n } from '../services/i18n';
import { escapeHtml, showToast } from '../utils';

interface FieldChange {
    name: string;
    before: unknown;
    after: unknown;
    omitted: boolean;
}

interface ReviewRoute {
    label: string;
    status: 'create' | 'overwrite' | 'blocked';
    reason?: string;
    message?: string;
    fields: FieldChange[];
    plugins: {
        name: string;
        status: 'create' | 'update' | 'remove';
        scope: (string | null)[];
        fields: string[];
    }[];
}

interface Review {
    service: { id: string; name?: string };
    revision: string;
    routes: ReviewRoute[];
}

interface ImportResult {
    routes: {
        label: string;
        status: 'created' | 'overwritten' | 'ignored' | 'failed' | 'not_applied';
        plugins?: number;
        removed?: number;
        step?: string;
        message?: string;
        recovery?: string;
    }[];
}

const t = (key: string, params?: Record<string, string | number>) => i18n.t(`route_import.${key}`, params);
const modalOptions = { width: 'min(840px, 96vw)', customClass: { popup: 'route-import-popup' } };

function fieldValue(value: unknown) {
    return value == null ? '—' : escapeHtml(JSON.stringify(value));
}

function renderReviewDetails(route: ReviewRoute) {
    const fields = route.fields.map(field => `
        <li><strong>${escapeHtml(field.name)}</strong>
            ${route.status === 'overwrite' ? `<code>${fieldValue(field.before)}</code><span aria-hidden="true">→</span>` : ''}
            <code>${field.omitted ? t('kong_default') : fieldValue(field.after)}</code>
        </li>`).join('');
    const plugins = route.plugins.map(plugin => `
        <li><strong>${escapeHtml(plugin.name)}</strong>
            <span>${t(`plugin_${plugin.status}`)}</span>
            ${plugin.fields.length ? `<code>${escapeHtml(plugin.fields.join(', '))}</code>` : ''}
            ${plugin.scope.some(Boolean) ? `<code>${escapeHtml(plugin.scope.map((id, index) =>
                id ? `${['service', 'consumer', 'consumer_group'][index]}: ${id}` : '').filter(Boolean).join(' · '))}</code>` : ''}
        </li>`).join('');
    return `
        <details class="import-route-details">
            <summary>${t('details', { fields: route.fields.length, plugins: route.plugins.length })}</summary>
            <h3>${t('fields')}</h3>
            ${fields ? `<ul>${fields}</ul>` : `<p>${t('no_fields')}</p>`}
            <h3>${t('plugins')}</h3>
            ${plugins ? `<ul>${plugins}</ul>` : `<p>${t('no_plugins')}</p>`}
        </details>`;
}

async function showReview(review: Review) {
    const conflicts = review.routes.filter(route => route.status === 'overwrite').length;
    const blocked = review.routes.filter(route => route.status === 'blocked').length;
    const items = review.routes.map((route, index) => `
        <li class="import-route">
            <div class="import-route-heading">
                <div class="import-route-identity">
                    <div class="import-route-name">${escapeHtml(route.label)}</div>
                    <span class="import-status import-status-${route.status}">${t(route.status)}</span>
                </div>
                ${route.status === 'blocked' ? '' : `
                    <select class="route-filter import-decision" data-index="${index}" data-conflict="${route.status === 'overwrite'}"
                        aria-label="${escapeHtml(t('choice_label', { name: route.label }))}">
                        <option value="ignore">${t('ignore')}</option>
                        <option value="apply" ${route.status === 'create' ? 'selected' : ''}>
                            ${t(route.status === 'create' ? 'create' : 'replace')}
                        </option>
                    </select>`}
            </div>
            ${route.status === 'blocked'
                ? `<p>${t(route.reason || 'blocked')}</p>${route.message ? `<p>${escapeHtml(route.message)}</p>` : ''}`
                : renderReviewDetails(route)}
        </li>`).join('');

    return Swal.fire<number[]>({
        ...modalOptions,
        titleText: t('title'),
        html: `
            <div class="import-review">
                <div class="import-overview">
                    <div><span>${t('destination')}</span><strong>${escapeHtml(review.service.name || review.service.id)}</strong></div>
                    <div><span>${t('create')}</span><strong>${review.routes.length - conflicts - blocked}</strong></div>
                    <div><span>${t('overwrite')}</span><strong>${conflicts}</strong></div>
                    <div><span>${t('blocked')}</span><strong>${blocked}</strong></div>
                </div>
                ${conflicts ? `
                    <p class="import-note">${t('replace_warning')}</p>
                    <div class="import-bulk">
                        <button type="button" class="btn btn-secondary" data-choice="ignore">${t('ignore_all')}</button>
                        <button type="button" class="btn btn-secondary" data-choice="apply">${t('replace_all')}</button>
                    </div>` : ''}
                <ul class="import-routes">${items}</ul>
            </div>`,
        showCancelButton: true,
        confirmButtonText: t('apply'),
        cancelButtonText: i18n.t('actions.cancel'),
        focusConfirm: false,
        didOpen: popup => {
            const decisions = [...popup.querySelectorAll<HTMLSelectElement>('.import-decision')];
            const update = () => {
                const count = decisions.filter(input => input.value === 'apply').length;
                const confirm = Swal.getConfirmButton();
                if (confirm) {
                    confirm.disabled = count === 0;
                    confirm.textContent = t('apply_count', { count });
                }
            };
            decisions.forEach(input => input.addEventListener('change', update));
            popup.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach(button => {
                button.onclick = () => {
                    decisions.filter(input => input.dataset.conflict === 'true').forEach(input => {
                        input.value = button.dataset.choice || 'ignore';
                    });
                    update();
                };
            });
            update();
        },
        preConfirm: () => Array.from(Swal.getHtmlContainer()?.querySelectorAll<HTMLSelectElement>('.import-decision') || [])
            .filter(input => input.value === 'apply').map(input => Number(input.dataset.index))
    });
}

async function showResult(result: ImportResult) {
    const failed = result.routes.filter(route => route.status === 'failed').length;
    const applied = result.routes.filter(route => route.status === 'created' || route.status === 'overwritten').length;
    const items = result.routes.map(route => `
        <li class="import-result-item">
            <strong>${escapeHtml(route.label)}</strong>
            <span>${t(route.status)}</span>
            ${route.status === 'failed' ? `
                <p><code>${escapeHtml(route.step === 'route' ? i18n.t('routes.title') : route.step)}</code>
                    ${escapeHtml(route.message)}</p>
                <p>${t(route.recovery || 'uncertain')}</p>` : ''}
            ${route.plugins !== undefined ? `<p>${t('result_plugins', { count: route.plugins, removed: route.removed || 0 })}</p>` : ''}
        </li>`).join('');
    await Swal.fire({
        ...modalOptions,
        icon: failed ? 'warning' : 'success',
        titleText: t('result'),
        html: `<p>${t('result_summary', { success: applied, failed })}</p>
            <ul class="import-result import-routes">${items}</ul>`,
        confirmButtonText: i18n.t('actions.close')
    });
}

export async function handleRouteFile(event: Event, refresh: () => Promise<void>) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const button = document.querySelector<HTMLButtonElement>('#loadFileBtn');
    if (button?.disabled) return;
    if (button) button.disabled = true;

    try {
        const serviceId = api.getServiceId();
        if (!serviceId) throw new Error(t('missing_service'));
        if (file.size > 768 * 1024) throw new Error(t('file_limit'));

        let raw: unknown;
        try {
            raw = JSON.parse(await file.text());
        } catch {
            throw new Error(t('invalid_file'));
        }
        const routes = Array.isArray(raw) ? raw : (raw as { routes?: unknown } | null)?.routes;
        if (!Array.isArray(routes) || !routes.length || routes.length > 200 ||
            routes.some(route => !route || typeof route !== 'object' || Array.isArray(route))) {
            throw new Error(t('invalid_file'));
        }

        const bundle = { service_id: serviceId, routes };
        const review: Review = await api.fetchKong('POST', '/route-import/preview', bundle);
        const decision = await showReview(review);
        if (!decision.isConfirmed || !decision.value?.length) return;
        if (serviceId !== api.getServiceId()) throw new Error(t('review_changed'));

        const progress = Swal.fire({
            ...modalOptions,
            titleText: t('applying'),
            allowOutsideClick: false,
            allowEscapeKey: false,
            didOpen: () => Swal.showLoading()
        });
        let result: ImportResult;
        try {
            result = await api.fetchKong('POST', '/route-import/apply', {
                ...bundle, revision: review.revision, selected: decision.value
            });
        } finally {
            Swal.close();
            await progress;
        }
        await refresh();
        await showResult(result);
    } catch (error) {
        const message = error instanceof Error ? error.message : t('invalid_file');
        const localized = message === 'route_import_review_changed' ? t('review_changed')
            : message === 'route_import_plugin_limit' ? t('plugin_limit') : message;
        showToast(localized, 'error');
    } finally {
        if (button) button.disabled = false;
    }
}
