import { m } from '#lib/paraglide/messages.js';
import { fail, redirect } from '@sveltejs/kit';
import {
	acceptOrganizationInvitation,
	declineOrganizationInvitation,
	listPendingInvitationsForAuthUser
} from '#lib/server/services/organization-invitation.js';
import type { Actions, PageServerLoad } from './$types';

function readInvitationId(data: FormData): number | null {
	const invitationId = Number(data.get('invitationId'));
	return Number.isInteger(invitationId) && invitationId > 0 ? invitationId : null;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const session = locals.session;
	if (!session?.uid) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}

	return listPendingInvitationsForAuthUser(locals.db, {
		authUserId: session.uid,
		now: new Date()
	});
};

export const actions: Actions = {
	accept: async ({ request, locals }) => {
		const session = locals.session;
		if (!session?.uid) return fail(401, { error: m.common_error_auth_required() });

		const invitationId = readInvitationId(await request.formData());
		if (invitationId === null) return fail(400, { error: m.invitations_error_invalid_id() });

		const result = await acceptOrganizationInvitation(locals.db, {
			authUserId: session.uid,
			invitationId,
			now: new Date()
		});
		if (!result.ok) {
			return result.reason === 'already-affiliated'
				? fail(409, { error: m.invitations_error_already_member() })
				: fail(404, { error: m.invitations_error_not_found() });
		}

		throw redirect(303, '/organizations');
	},

	decline: async ({ request, locals }) => {
		const session = locals.session;
		if (!session?.uid) return fail(401, { error: m.common_error_auth_required() });

		const invitationId = readInvitationId(await request.formData());
		if (invitationId === null) return fail(400, { error: m.invitations_error_invalid_id() });

		const declined = await declineOrganizationInvitation(locals.db, {
			authUserId: session.uid,
			invitationId,
			now: new Date()
		});
		if (!declined) return fail(404, { error: m.invitations_error_not_found() });
		return { success: true };
	}
};
