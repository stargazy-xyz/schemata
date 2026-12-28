import { m } from '#lib/paraglide/messages.js';
import { error, fail, redirect } from '@sveltejs/kit';
import {
	organization,
	organizationMember,
	user,
	normalizedUserEmail
} from '#lib/server/db/schema.js';
import { eq, and, isNull, notExists, sql } from 'drizzle-orm';
import {
	canManageMembers,
	canChangeRole,
	canRemoveMember,
	canAssignRole,
	validateMemberRole,
	validateEmail,
	type MemberRole
} from '#lib/members.js';
import type { Actions, PageServerLoad } from './$types';
import { isDuplicateUserEmailError } from '#lib/server/services/unique-constraint-errors.js';
import {
	findMembershipByUserId,
	getActiveMembership,
	listOrganizationMembers
} from '#lib/server/services/organization-membership.js';
import {
	createOrganizationRepository,
	deleteOrganization,
	hasOtherActiveOwner,
	updateOrganizationMemberRole
} from '#lib/server/services/organization.js';
import {
	invitationAttemptLimitError,
	reserveInvitationAttempt
} from '#lib/server/services/organization-invitation.js';

const lastOwnerError = () => m.members_error_last_owner();
const roleChangedError = () => m.members_error_role_changed();

async function resolveCurrentUser(locals: App.Locals, orgId: number) {
	const session = locals.session;
	if (!session?.uid) return null;
	return getActiveMembership(locals.db, { authUserId: session.uid, organizationId: orgId });
}

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const session = locals.session;
	if (!session?.uid) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}

	const [org] = await locals.db
		.select()
		.from(organization)
		.where(and(eq(organization.slug, params.slug), isNull(organization.deletedAt)));

	if (!org) {
		return { error: m.organizations_error_not_found(), org: null, members: [], currentUser: null };
	}

	const currentUser = await resolveCurrentUser(locals, org.id);

	if (!currentUser) {
		throw error(403, m.members_error_no_access());
	}

	const members = await listOrganizationMembers(locals.db, org.id);

	return { org, members, currentUser };
};

export const actions: Actions = {
	add: async ({ request, params, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const data = await request.formData();
		const name = data.get('name');
		const email = data.get('email');
		const role = data.get('role');

		const [org] = await locals.db
			.select()
			.from(organization)
			.where(and(eq(organization.slug, params.slug), isNull(organization.deletedAt)));

		if (!org) {
			return fail(404, { error: m.organizations_error_not_found() });
		}

		const currentUser = await resolveCurrentUser(locals, org.id);

		if (
			!currentUser ||
			!validateMemberRole(currentUser.role) ||
			!canManageMembers(currentUser.role as MemberRole)
		) {
			return fail(403, { error: m.members_error_no_manage() });
		}

		if (!name || typeof name !== 'string' || name.trim() === '') {
			return fail(400, { error: m.signup_error_name_required() });
		}

		if (!email || typeof email !== 'string' || !validateEmail(email)) {
			return fail(400, { error: m.members_error_email_invalid() });
		}

		// Before any check on the address, so a limited caller learns nothing about it.
		const reserved = await reserveInvitationAttempt(locals.db, {
			organizationId: org.id,
			inviterAuthUserId: session.uid,
			now: new Date()
		});
		if (!reserved) {
			return fail(429, { error: invitationAttemptLimitError() });
		}

		const memberRole = typeof role === 'string' && validateMemberRole(role) ? role : 'member';
		if (memberRole !== 'member') {
			return fail(403, {
				error: m.members_error_role_needs_verification()
			});
		}

		if (!canAssignRole(currentUser.role as MemberRole, memberRole as MemberRole)) {
			return fail(403, { error: m.members_error_role_not_grantable() });
		}

		try {
			const normalizedInsertEmail = email.trim().toLowerCase();

			const [existingUser] = await locals.db
				.select({ id: user.id })
				.from(user)
				.where(and(eq(normalizedUserEmail, normalizedInsertEmail), isNull(user.deletedAt)));

			if (existingUser) {
				return fail(409, { error: m.members_error_email_registered() });
			}

			await locals.db.batch([
				locals.db.insert(user).values({
					name: name.trim(),
					email: normalizedInsertEmail,
					userType: 'corporate'
				}),
				locals.db.insert(organizationMember).values({
					organizationId: org.id,
					userId: sql`(select ${user.id} from ${user} where ${normalizedUserEmail} = ${normalizedInsertEmail} and ${user.deletedAt} is null)`,
					role: memberRole
				})
			]);
		} catch (err) {
			if (isDuplicateUserEmailError(err)) {
				return fail(409, { error: m.members_error_email_registered() });
			}
			return fail(500, { error: m.members_error_add_failed() });
		}

		return { success: true };
	},

	updateRole: async ({ request, params, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const data = await request.formData();
		const targetUserId = data.get('targetUserId');
		const newRole = data.get('role');

		const [org] = await locals.db
			.select()
			.from(organization)
			.where(and(eq(organization.slug, params.slug), isNull(organization.deletedAt)));

		if (!org) {
			return fail(404, { error: m.organizations_error_not_found() });
		}

		const currentUser = await resolveCurrentUser(locals, org.id);

		if (!currentUser) {
			return fail(403, { error: m.organizations_error_no_permission() });
		}

		if (!targetUserId) {
			return fail(400, { error: m.members_error_params_missing() });
		}

		const targetUserIdNum = Number(targetUserId);
		if (!Number.isInteger(targetUserIdNum) || targetUserIdNum <= 0) {
			return fail(400, { error: m.members_error_invalid_user_id() });
		}

		if (!newRole || typeof newRole !== 'string' || !validateMemberRole(newRole)) {
			return fail(400, { error: m.members_error_invalid_role() });
		}

		const targetUser = await findMembershipByUserId(locals.db, {
			userId: targetUserIdNum,
			organizationId: org.id
		});

		if (!targetUser) {
			return fail(404, { error: m.common_error_user_not_found() });
		}
		if (newRole !== 'member' && (!targetUser.authUserId || !targetUser.authUserEmailVerified)) {
			return fail(403, { error: m.members_error_role_after_verification() });
		}
		const expectedAuthUserId = targetUser.authUserId;

		if (
			!validateMemberRole(currentUser.role) ||
			!validateMemberRole(targetUser.role) ||
			!canChangeRole(
				currentUser.role as MemberRole,
				targetUser.role as MemberRole,
				newRole as MemberRole,
				{ targetIsRequester: targetUser.id === currentUser.id }
			) ||
			!canAssignRole(currentUser.role as MemberRole, newRole as MemberRole)
		) {
			return fail(403, { error: m.members_error_no_change_role() });
		}

		const demotesOwner = targetUser.role === 'owner' && newRole !== 'owner';
		if (
			demotesOwner &&
			!(await hasOtherActiveOwner(locals.db, { organizationId: org.id, userId: targetUserIdNum }))
		) {
			return fail(403, { error: lastOwnerError() });
		}

		try {
			const updated = await updateOrganizationMemberRole(locals.db, {
				organizationId: org.id,
				userId: targetUserIdNum,
				role: newRole,
				expectedAuthUserId,
				expectedCurrentRole: targetUser.role
			});

			if (!updated) {
				const currentTarget = await findMembershipByUserId(locals.db, {
					userId: targetUserIdNum,
					organizationId: org.id
				});
				if (!currentTarget) {
					return fail(404, { error: m.common_error_user_not_found() });
				}
				if (currentTarget.role !== targetUser.role) {
					return fail(409, { error: roleChangedError() });
				}
				if (demotesOwner) {
					return fail(403, { error: lastOwnerError() });
				}
				if (newRole !== 'member') {
					return fail(403, {
						error: m.members_error_role_after_verification()
					});
				}
				return fail(404, { error: m.common_error_user_not_found() });
			}
		} catch {
			return fail(500, { error: m.members_error_change_role_failed() });
		}

		return { success: true };
	},

	remove: async ({ request, params, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const data = await request.formData();
		const targetUserId = data.get('targetUserId');

		const [org] = await locals.db
			.select()
			.from(organization)
			.where(and(eq(organization.slug, params.slug), isNull(organization.deletedAt)));

		if (!org) {
			return fail(404, { error: m.organizations_error_not_found() });
		}

		const currentUser = await resolveCurrentUser(locals, org.id);

		if (!currentUser) {
			return fail(403, { error: m.organizations_error_no_permission() });
		}

		if (!targetUserId) {
			return fail(400, { error: m.members_error_params_missing() });
		}

		const targetUserIdNum = Number(targetUserId);
		if (!Number.isInteger(targetUserIdNum) || targetUserIdNum <= 0) {
			return fail(400, { error: m.members_error_invalid_user_id() });
		}

		const targetUser = await findMembershipByUserId(locals.db, {
			userId: targetUserIdNum,
			organizationId: org.id
		});

		if (!targetUser) {
			return fail(404, { error: m.common_error_user_not_found() });
		}

		if (
			!validateMemberRole(currentUser.role) ||
			!validateMemberRole(targetUser.role) ||
			!canRemoveMember(currentUser.role as MemberRole, targetUser.role as MemberRole)
		) {
			return fail(403, { error: m.members_error_no_remove() });
		}

		try {
			const removedAt = new Date();
			// Only this organization's membership ends; the user keeps any other memberships.
			// The role was authorized above, so a concurrent role change must not be overridden.
			const [removed] = await locals.db.batch([
				locals.db
					.update(organizationMember)
					.set({ deletedAt: removedAt })
					.where(
						and(
							eq(organizationMember.userId, targetUserIdNum),
							eq(organizationMember.organizationId, org.id),
							eq(organizationMember.role, targetUser.role),
							isNull(organizationMember.deletedAt)
						)
					)
					.returning({ id: organizationMember.id }),
				// A pre-registered member who never signed in has no other use for the user row; release the
				// email so it can be added again. Users with a sign-in or another membership are kept.
				locals.db
					.update(user)
					.set({ deletedAt: removedAt })
					.where(
						and(
							eq(user.id, targetUserIdNum),
							isNull(user.authUserId),
							isNull(user.deletedAt),
							notExists(
								locals.db
									.select({ id: organizationMember.id })
									.from(organizationMember)
									.where(
										and(
											eq(organizationMember.userId, targetUserIdNum),
											isNull(organizationMember.deletedAt)
										)
									)
							)
						)
					)
			]);

			if (removed.length === 0) {
				const currentTarget = await findMembershipByUserId(locals.db, {
					userId: targetUserIdNum,
					organizationId: org.id
				});
				return currentTarget
					? fail(409, { error: roleChangedError() })
					: fail(404, { error: m.common_error_user_not_found() });
			}
		} catch {
			return fail(500, { error: m.members_error_remove_failed() });
		}

		return { success: true };
	},

	delete: async ({ params, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const [org] = await locals.db
			.select()
			.from(organization)
			.where(and(eq(organization.slug, params.slug), isNull(organization.deletedAt)));

		if (!org) {
			return fail(404, { error: m.organizations_error_not_found() });
		}

		const currentUser = await resolveCurrentUser(locals, org.id);

		if (!currentUser) {
			return fail(403, { error: m.organizations_error_no_permission() });
		}

		const result = await deleteOrganization(createOrganizationRepository(locals.db), {
			organizationId: org.id,
			requestingUserId: currentUser.id
		});

		if (!result.success) {
			return fail(403, { error: result.error });
		}

		throw redirect(303, '/organizations');
	}
};
