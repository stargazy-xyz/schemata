import { m } from '#lib/paraglide/messages.js';
import { error, fail, redirect } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { organization } from '#lib/server/db/schema.js';
import { getActiveMembership } from '#lib/server/services/organization-membership.js';
import { canManageMembers, validateEmail, validateMemberRole } from '#lib/members.js';
import { getRuntimeEnvironment } from '#lib/server/runtime-environment.js';
import { sendOrganizationInvitationEmail } from '#lib/server/invitation-email.js';
import {
	createOrganizationInvitation,
	invitationAttemptLimitError,
	listOrganizationPendingInvitations,
	revokeOrganizationInvitation,
	type InvitationCreationResult
} from '#lib/server/services/organization-invitation.js';
import type { Actions, PageServerLoad } from './$types';

const creationFailures = (): Record<
	Extract<InvitationCreationResult, { ok: false }>['reason'],
	{ status: number; message: string }
> => ({
	'role-not-allowed': { status: 403, message: m.invitations_org_error_role_not_allowed() },
	'user-not-found': {
		status: 404,
		message: m.invitations_org_error_user_not_found()
	},
	'email-unverified': {
		status: 400,
		message: m.invitations_org_error_email_unverified()
	},
	'already-affiliated': { status: 409, message: m.invitations_org_error_already_affiliated() },
	duplicate: { status: 409, message: m.invitations_org_error_duplicate() },
	'rate-limited': {
		status: 429,
		message: invitationAttemptLimitError()
	}
});

/** The organization and the signed-in user's membership in it, or null when either is missing. */
async function resolveManagedOrganization(locals: App.Locals, slug: string) {
	const session = locals.session;
	if (!session?.uid) return { session: null, organization: null, currentUser: null };

	const [currentOrganization] = await locals.db
		.select({ id: organization.id, name: organization.name, slug: organization.slug })
		.from(organization)
		.where(and(eq(organization.slug, slug), isNull(organization.deletedAt)));
	if (!currentOrganization) return { session, organization: null, currentUser: null };

	const currentUser = await getActiveMembership(locals.db, {
		authUserId: session.uid,
		organizationId: currentOrganization.id
	});
	return { session, organization: currentOrganization, currentUser };
}

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const resolved = await resolveManagedOrganization(locals, params.slug);
	if (!resolved.session) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}
	if (!resolved.organization) throw error(404, m.organizations_error_not_found());
	const currentUser = resolved.currentUser;
	if (
		!currentUser ||
		!validateMemberRole(currentUser.role) ||
		!canManageMembers(currentUser.role)
	) {
		throw error(403, m.invitations_org_error_no_manage());
	}

	const invitations = await listOrganizationPendingInvitations(locals.db, {
		organizationId: resolved.organization.id,
		now: new Date()
	});
	return {
		org: resolved.organization,
		invitations,
		canInviteAdmin: currentUser.role === 'owner'
	};
};

export const actions: Actions = {
	create: async ({ request, params, locals }) => {
		const resolved = await resolveManagedOrganization(locals, params.slug);
		if (!resolved.session) return fail(401, { error: m.common_error_auth_required() });
		if (!resolved.organization) return fail(404, { error: m.organizations_error_not_found() });
		const currentUser = resolved.currentUser;
		if (
			!currentUser ||
			!validateMemberRole(currentUser.role) ||
			!canManageMembers(currentUser.role)
		) {
			return fail(403, { error: m.invitations_org_error_no_manage() });
		}

		const data = await request.formData();
		const email = data.get('email');
		const role = data.get('role');
		if (typeof email !== 'string' || !validateEmail(email)) {
			return fail(400, { error: m.members_error_email_invalid() });
		}
		if (typeof role !== 'string' || !validateMemberRole(role)) {
			return fail(400, { error: m.members_error_invalid_role() });
		}

		const result = await createOrganizationInvitation(locals.db, {
			organizationId: resolved.organization.id,
			inviter: { id: currentUser.id, authUserId: resolved.session.uid, role: currentUser.role },
			email,
			role,
			now: new Date()
		});
		if (!result.ok) {
			const failure = creationFailures()[result.reason];
			return fail(failure.status, { error: failure.message });
		}

		const emailSent = await sendOrganizationInvitationEmail(getRuntimeEnvironment(), {
			to: result.email,
			organizationName: resolved.organization.name
		});
		return { success: true, result: 'created' as const, emailSent };
	},

	revoke: async ({ request, params, locals }) => {
		const resolved = await resolveManagedOrganization(locals, params.slug);
		if (!resolved.session) return fail(401, { error: m.common_error_auth_required() });
		if (!resolved.organization) return fail(404, { error: m.organizations_error_not_found() });
		const currentUser = resolved.currentUser;
		if (
			!currentUser ||
			!validateMemberRole(currentUser.role) ||
			!canManageMembers(currentUser.role)
		) {
			return fail(403, { error: m.invitations_org_error_no_manage() });
		}

		const data = await request.formData();
		const invitationId = Number(data.get('invitationId'));
		if (!Number.isInteger(invitationId) || invitationId <= 0) {
			return fail(400, { error: m.invitations_error_invalid_id() });
		}

		const revoked = await revokeOrganizationInvitation(locals.db, {
			organizationId: resolved.organization.id,
			invitationId,
			now: new Date()
		});
		if (!revoked) return fail(404, { error: m.invitations_org_error_not_found() });
		return { success: true, result: 'revoked' as const };
	}
};
