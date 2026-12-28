import { and, asc, eq, exists, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { canInviteWithRole, type MemberRole } from '#lib/members.js';
import {
	authUser,
	normalizedUserEmail,
	organization,
	organizationInvitation,
	organizationMember,
	user
} from '#lib/server/db/schema.js';
import type { DbClient } from '#lib/server/db/index.js';
import {
	isDuplicateOrganizationMemberError,
	isDuplicatePendingInvitationError
} from './unique-constraint-errors';

export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export type InvitationCreationResult =
	| { ok: true; invitationId: number; email: string }
	| {
			ok: false;
			reason:
				| 'role-not-allowed'
				| 'user-not-found'
				| 'email-unverified'
				| 'already-affiliated'
				| 'duplicate';
	  };

export type InvitationAcceptanceResult =
	{ ok: true } | { ok: false; reason: 'not-found' | 'already-affiliated' };
// `already-affiliated` means the user already belongs to the invited organization; belonging to
// other organizations never blocks an invitation.

/**
 * Create a pending invitation for a registered, verified user who is not yet a member of the organization.
 * The caller must already have confirmed that the inviter is an active member of the organization.
 */
export async function createOrganizationInvitation(
	db: DbClient,
	params: {
		organizationId: number;
		inviter: { id: number; role: MemberRole };
		email: string;
		role: MemberRole;
		now: Date;
	}
): Promise<InvitationCreationResult> {
	if (!canInviteWithRole(params.inviter.role, params.role)) {
		return { ok: false, reason: 'role-not-allowed' };
	}

	const email = params.email.trim().toLowerCase();
	const [invitee] = await db
		.select({
			id: user.id,
			authUserId: user.authUserId,
			emailVerified: authUser.emailVerified
		})
		.from(user)
		.leftJoin(authUser, eq(user.authUserId, authUser.id))
		.where(and(eq(normalizedUserEmail, email), isNull(user.deletedAt)))
		.limit(1);

	if (!invitee) return { ok: false, reason: 'user-not-found' };
	if (!invitee.authUserId || !invitee.emailVerified) {
		return { ok: false, reason: 'email-unverified' };
	}
	const [existingMember] = await db
		.select({ id: organizationMember.id })
		.from(organizationMember)
		.where(
			and(
				eq(organizationMember.organizationId, params.organizationId),
				eq(organizationMember.userId, invitee.id),
				isNull(organizationMember.deletedAt)
			)
		)
		.limit(1);
	if (existingMember) return { ok: false, reason: 'already-affiliated' };

	try {
		const [, insertedInvitations] = await db.batch([
			// An expired invitation stays `pending` until replaced; retire it so the
			// one-pending-invitation index admits the new one.
			db
				.update(organizationInvitation)
				.set({ status: 'expired' })
				.where(
					and(
						eq(organizationInvitation.organizationId, params.organizationId),
						eq(organizationInvitation.email, email),
						eq(organizationInvitation.status, 'pending'),
						lte(organizationInvitation.expiresAt, params.now)
					)
				),
			db
				.insert(organizationInvitation)
				.values({
					organizationId: params.organizationId,
					email,
					role: params.role,
					invitedByUserId: params.inviter.id,
					expiresAt: new Date(params.now.getTime() + INVITATION_LIFETIME_MS),
					createdAt: params.now
				})
				.returning({ id: organizationInvitation.id })
		]);
		return { ok: true, invitationId: insertedInvitations[0].id, email };
	} catch (error) {
		if (isDuplicatePendingInvitationError(error)) return { ok: false, reason: 'duplicate' };
		throw error;
	}
}

export async function listOrganizationPendingInvitations(
	db: DbClient,
	params: { organizationId: number; now: Date }
) {
	return db
		.select({
			id: organizationInvitation.id,
			email: organizationInvitation.email,
			role: organizationInvitation.role,
			expiresAt: organizationInvitation.expiresAt,
			invitedByName: user.name,
			// False when the inviter lost the authority to send it; the invitee can no longer accept it.
			acceptable: sql<number>`${inviterStillAuthorizedCondition(db)}`.mapWith(Boolean)
		})
		.from(organizationInvitation)
		.innerJoin(user, eq(organizationInvitation.invitedByUserId, user.id))
		.where(
			and(
				eq(organizationInvitation.organizationId, params.organizationId),
				eq(organizationInvitation.status, 'pending'),
				gt(organizationInvitation.expiresAt, params.now)
			)
		)
		.orderBy(asc(organizationInvitation.createdAt), asc(organizationInvitation.id));
}

export async function revokeOrganizationInvitation(
	db: DbClient,
	params: { organizationId: number; invitationId: number; now: Date }
): Promise<boolean> {
	const revoked = await db
		.update(organizationInvitation)
		.set({ status: 'revoked', respondedAt: params.now })
		.where(
			and(
				eq(organizationInvitation.id, params.invitationId),
				eq(organizationInvitation.organizationId, params.organizationId),
				eq(organizationInvitation.status, 'pending')
			)
		)
		.returning({ id: organizationInvitation.id });
	return revoked.length > 0;
}

/** The business user signed in as `authUserId`, with the verification state of that sign-in. */
async function findInvitee(db: DbClient, authUserId: string) {
	const [invitee] = await db
		.select({
			id: user.id,
			email: sql<string>`${normalizedUserEmail}`,
			emailVerified: authUser.emailVerified
		})
		.from(user)
		.innerJoin(authUser, eq(user.authUserId, authUser.id))
		.where(and(eq(user.authUserId, authUserId), isNull(user.deletedAt)))
		.limit(1);
	return invitee?.emailVerified ? invitee : null;
}

function respondableInvitationCondition(now: Date) {
	return and(
		eq(organizationInvitation.status, 'pending'),
		gt(organizationInvitation.expiresAt, now)
	);
}

/**
 * The inviter is still an active member of the organization whose current role may send an
 * invitation with this role, so a demoted or removed inviter's invitations can no longer be used.
 * The role rule mirrors `canInviteWithRole` in `#lib/members.js`; change both together.
 */
function inviterStillAuthorizedCondition(db: DbClient) {
	const inviterMembership = alias(organizationMember, 'inviter_membership');
	return exists(
		db
			.select({ id: inviterMembership.id })
			.from(inviterMembership)
			.innerJoin(user, eq(inviterMembership.userId, user.id))
			.where(
				and(
					eq(inviterMembership.userId, organizationInvitation.invitedByUserId),
					eq(inviterMembership.organizationId, organizationInvitation.organizationId),
					isNull(inviterMembership.deletedAt),
					isNull(user.deletedAt),
					or(
						eq(inviterMembership.role, 'owner'),
						and(eq(inviterMembership.role, 'admin'), eq(organizationInvitation.role, 'member'))
					)
				)
			)
	);
}

export async function listPendingInvitationsForAuthUser(
	db: DbClient,
	params: { authUserId: string; now: Date }
) {
	const invitee = await findInvitee(db, params.authUserId);
	if (!invitee) return { invitations: [] };

	const inviter = alias(user, 'inviter');
	const invitations = await db
		.select({
			id: organizationInvitation.id,
			role: organizationInvitation.role,
			expiresAt: organizationInvitation.expiresAt,
			organizationName: organization.name,
			invitedByName: inviter.name,
			// Already a member of the invited organization: it can only be declined.
			alreadyMember: sql<number>`${exists(
				db
					.select({ id: organizationMember.id })
					.from(organizationMember)
					.where(
						and(
							eq(organizationMember.organizationId, organizationInvitation.organizationId),
							eq(organizationMember.userId, invitee.id),
							isNull(organizationMember.deletedAt)
						)
					)
			)}`.mapWith(Boolean)
		})
		.from(organizationInvitation)
		.innerJoin(organization, eq(organizationInvitation.organizationId, organization.id))
		.innerJoin(inviter, eq(organizationInvitation.invitedByUserId, inviter.id))
		.where(
			and(
				eq(organizationInvitation.email, invitee.email),
				respondableInvitationCondition(params.now),
				isNull(organization.deletedAt),
				inviterStillAuthorizedCondition(db)
			)
		)
		.orderBy(asc(organizationInvitation.createdAt), asc(organizationInvitation.id));

	return { invitations };
}

/**
 * Join the invited organization. The membership insert re-checks every condition in one statement
 * so a concurrent acceptance, revocation, or organization deletion cannot admit the user wrongly;
 * the unique index on live memberships rejects a second membership in the same organization.
 */
export async function acceptOrganizationInvitation(
	db: DbClient,
	params: { authUserId: string; invitationId: number; now: Date }
): Promise<InvitationAcceptanceResult> {
	const invitee = await findInvitee(db, params.authUserId);
	if (!invitee) return { ok: false, reason: 'not-found' };

	const liveOrganizationCondition = exists(
		db
			.select({ id: organization.id })
			.from(organization)
			.where(
				and(
					eq(organization.id, organizationInvitation.organizationId),
					isNull(organization.deletedAt)
				)
			)
	);
	const [invitation] = await db
		.select({
			id: organizationInvitation.id,
			organizationId: organizationInvitation.organizationId
		})
		.from(organizationInvitation)
		.where(
			and(
				eq(organizationInvitation.id, params.invitationId),
				eq(organizationInvitation.email, invitee.email),
				respondableInvitationCondition(params.now),
				liveOrganizationCondition,
				inviterStillAuthorizedCondition(db)
			)
		);
	if (!invitation) return { ok: false, reason: 'not-found' };

	const [existingMember] = await db
		.select({ id: organizationMember.id })
		.from(organizationMember)
		.where(
			and(
				eq(organizationMember.organizationId, invitation.organizationId),
				eq(organizationMember.userId, invitee.id),
				isNull(organizationMember.deletedAt)
			)
		);
	if (existingMember) return { ok: false, reason: 'already-affiliated' };

	const invitationColumn = (
		column: typeof organizationInvitation.organizationId | typeof organizationInvitation.role
	) =>
		sql`(${db
			.select({ value: column })
			.from(organizationInvitation)
			.where(eq(organizationInvitation.id, params.invitationId))})`;

	try {
		const [joinedMembers] = await db.batch([
			db
				.insert(organizationMember)
				.select(
					db
						.select({
							id: sql<number | null>`null`.as('id'),
							organizationId:
								sql<number>`${invitationColumn(organizationInvitation.organizationId)}`.as(
									'organizationId'
								),
							userId: user.id,
							role: sql<string>`${invitationColumn(organizationInvitation.role)}`.as('role'),
							createdAt: sql<number>`(unixepoch() * 1000)`.as('createdAt'),
							deletedAt: sql<Date | null>`null`.as('deletedAt')
						})
						.from(user)
						.where(
							and(
								eq(user.authUserId, params.authUserId),
								isNull(user.deletedAt),
								exists(
									db
										.select({ id: authUser.id })
										.from(authUser)
										.where(
											and(eq(authUser.id, params.authUserId), eq(authUser.emailVerified, true))
										)
								),
								exists(
									db
										.select({ id: organizationInvitation.id })
										.from(organizationInvitation)
										.where(
											and(
												eq(organizationInvitation.id, params.invitationId),
												eq(organizationInvitation.email, normalizedUserEmail),
												respondableInvitationCondition(params.now),
												liveOrganizationCondition,
												inviterStillAuthorizedCondition(db)
											)
										)
								)
							)
						)
				)
				.returning({ id: organizationMember.id }),
			// Runs after the membership insert and only marks the invitation when that insert joined the user.
			db
				.update(organizationInvitation)
				.set({ status: 'accepted', respondedAt: params.now })
				.where(
					and(
						eq(organizationInvitation.id, params.invitationId),
						eq(organizationInvitation.status, 'pending'),
						exists(
							db
								.select({ id: organizationMember.id })
								.from(organizationMember)
								.innerJoin(user, eq(organizationMember.userId, user.id))
								.where(
									and(
										eq(organizationMember.organizationId, organizationInvitation.organizationId),
										isNull(organizationMember.deletedAt),
										eq(user.authUserId, params.authUserId),
										isNull(user.deletedAt),
										eq(normalizedUserEmail, organizationInvitation.email)
									)
								)
						)
					)
				)
		]);

		return joinedMembers.length > 0 ? { ok: true } : { ok: false, reason: 'not-found' };
	} catch (error) {
		// A concurrent acceptance already created this membership; the batch left nothing changed.
		if (isDuplicateOrganizationMemberError(error))
			return { ok: false, reason: 'already-affiliated' };
		throw error;
	}
}

export async function declineOrganizationInvitation(
	db: DbClient,
	params: { authUserId: string; invitationId: number; now: Date }
): Promise<boolean> {
	const invitee = await findInvitee(db, params.authUserId);
	if (!invitee) return false;

	const declined = await db
		.update(organizationInvitation)
		.set({ status: 'declined', respondedAt: params.now })
		.where(
			and(
				eq(organizationInvitation.id, params.invitationId),
				eq(organizationInvitation.email, invitee.email),
				respondableInvitationCondition(params.now)
			)
		)
		.returning({ id: organizationInvitation.id });
	return declined.length > 0;
}
