import Swal from 'sweetalert2';
import { i18n } from '../services/i18n';
/**
 * Shared utilities for views
 */

// Confirmation dialog using SweetAlert
export async function confirmAction(
    title: string,
    text: string = '',
    icon: 'warning' | 'error' | 'question' = 'warning'
): Promise<boolean> {
    const result = await Swal.fire({
        titleText: title,
        text,
        icon,
        showCancelButton: true,
        confirmButtonColor: '#3085d6',
        cancelButtonColor: '#d33',
        confirmButtonText: i18n.t('actions.confirm'),
        cancelButtonText: i18n.t('actions.cancel')
    });
    return result.isConfirmed;
}
