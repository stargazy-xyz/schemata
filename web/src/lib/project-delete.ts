import { m } from '#lib/paraglide/messages.js';
import { deserialize } from '$app/forms';

export const deleteFailedMessage = () => m.projects_delete_failed();

export type DeleteOutcome =
	{ deleted: true } | { deleted: false; message: string; notFound: boolean };

/** `/projects?/delete` を JSON アクション要求として送り、結果を解釈する。 */
export async function requestProjectDelete(projectId: number): Promise<DeleteOutcome> {
	const body = new FormData();
	body.set('projectId', String(projectId));
	try {
		const response = await fetch('/projects?/delete', {
			method: 'POST',
			headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
			body
		});
		const result = deserialize(await response.text());
		if (result.type === 'success') return { deleted: true };
		if (result.type === 'failure') {
			const error: unknown = result.data?.error;
			return {
				deleted: false,
				message: typeof error === 'string' && error ? error : deleteFailedMessage(),
				notFound: response.status === 404 || result.status === 404
			};
		}
		return { deleted: false, message: deleteFailedMessage(), notFound: false };
	} catch {
		return {
			deleted: false,
			message: m.projects_delete_failed_network(),
			notFound: false
		};
	}
}
