import { redirect } from '@sveltejs/kit';
import { user } from '#lib/server/db/schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import { listOrganizationsForUser } from '#lib/server/services/organization-membership.js';
import { listPendingInvitationsForAuthUser } from '#lib/server/services/organization-invitation.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const session = locals.session;
	if (!session?.uid) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}

	const [currentUser] = await locals.db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));

	if (!currentUser) {
		throw redirect(303, '/signup');
	}

	const organizations = await listOrganizationsForUser(locals.db, currentUser.id);
	const pendingInvitations = await listPendingInvitationsForAuthUser(locals.db, {
		authUserId: session.uid,
		now: new Date()
	});
	return { organizations, pendingInvitationCount: pendingInvitations.invitations.length };
};
