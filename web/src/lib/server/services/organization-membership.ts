import { and, asc, eq, exists, isNull, ne } from 'drizzle-orm';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import type { DbClient } from '#lib/server/db/index.js';

/** Condition for a live membership row whose user and organization are also live. */
export function liveMembershipCondition() {
	return and(
		isNull(organizationMember.deletedAt),
		isNull(user.deletedAt),
		isNull(organization.deletedAt)
	);
}

/**
 * The signed-in user's live membership in the organization, or null when the user is not a member.
 * Every organization page and action resolves authority through this, scoped to one organization,
 * so a role held in one organization never grants anything in another.
 */
export async function getActiveMembership(
	db: DbClient,
	params: { authUserId: string; organizationId: number }
) {
	const [membership] = await db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			role: organizationMember.role
		})
		.from(organizationMember)
		.innerJoin(user, eq(organizationMember.userId, user.id))
		.innerJoin(organization, eq(organizationMember.organizationId, organization.id))
		.where(
			and(
				eq(organizationMember.organizationId, params.organizationId),
				eq(user.authUserId, params.authUserId),
				liveMembershipCondition()
			)
		);
	return membership ?? null;
}

/** Membership of a business user (by `user.id`) in the organization. */
export async function findMembershipByUserId(
	db: DbClient,
	params: { userId: number; organizationId: number }
) {
	const [membership] = await db
		.select({
			id: user.id,
			role: organizationMember.role,
			authUserId: user.authUserId,
			authUserEmailVerified: authUser.emailVerified
		})
		.from(organizationMember)
		.innerJoin(user, eq(organizationMember.userId, user.id))
		.leftJoin(authUser, eq(user.authUserId, authUser.id))
		.where(
			and(
				eq(organizationMember.organizationId, params.organizationId),
				eq(organizationMember.userId, params.userId),
				isNull(organizationMember.deletedAt),
				isNull(user.deletedAt)
			)
		);
	return membership ?? null;
}

export async function listOrganizationMembers(db: DbClient, organizationId: number) {
	return db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			role: organizationMember.role
		})
		.from(organizationMember)
		.innerJoin(user, eq(organizationMember.userId, user.id))
		.where(
			and(
				eq(organizationMember.organizationId, organizationId),
				isNull(organizationMember.deletedAt),
				isNull(user.deletedAt)
			)
		)
		.orderBy(asc(organizationMember.id));
}

/** Live organizations the user belongs to, oldest first, with the role held in each. */
export async function listOrganizationsForUser(db: DbClient, userId: number) {
	return db
		.select({
			id: organization.id,
			name: organization.name,
			slug: organization.slug,
			createdAt: organization.createdAt,
			role: organizationMember.role
		})
		.from(organizationMember)
		.innerJoin(organization, eq(organizationMember.organizationId, organization.id))
		.where(
			and(
				eq(organizationMember.userId, userId),
				isNull(organizationMember.deletedAt),
				isNull(organization.deletedAt)
			)
		)
		.orderBy(asc(organization.createdAt), asc(organization.id));
}

/** Condition selecting live owner memberships of the organization other than the given user. */
export function otherActiveOwnerCondition(db: DbClient, organizationId: number, userId: number) {
	return and(
		eq(organizationMember.organizationId, organizationId),
		eq(organizationMember.role, 'owner'),
		ne(organizationMember.userId, userId),
		isNull(organizationMember.deletedAt),
		exists(
			db
				.select({ id: user.id })
				.from(user)
				.where(and(eq(user.id, organizationMember.userId), isNull(user.deletedAt)))
		)
	);
}
