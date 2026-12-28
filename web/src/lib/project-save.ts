import { m } from '#lib/paraglide/messages.js';
import type { ActionResult } from '$app/forms';

export const saveFailedMessage = () => m.projects_save_failed();
export const sessionExpiredMessage = () => m.projects_save_session_expired();

export type SaveOutcome = { saved: true; version?: number } | { saved: false; message: string };

/**
 * Interprets the result of the project `save` form action.
 * JSON action responses report failures with HTTP 200, so only the result type tells whether it saved.
 */
export function interpretSaveResult(result: ActionResult): SaveOutcome {
	switch (result.type) {
		case 'success': {
			const version: unknown = result.data?.version;
			return typeof version === 'number' ? { saved: true, version } : { saved: true };
		}
		case 'failure': {
			const error: unknown = result.data?.error;
			return {
				saved: false,
				message:
					typeof error === 'string' && error
						? m.projects_save_failed_with_reason({ reason: error })
						: saveFailedMessage()
			};
		}
		case 'redirect':
			return { saved: false, message: sessionExpiredMessage() };
		default:
			// Covers 'error' and any response that is not a well-formed ActionResult.
			return { saved: false, message: saveFailedMessage() };
	}
}
