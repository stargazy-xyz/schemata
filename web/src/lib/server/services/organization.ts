import { m } from '#lib/paraglide/messages.js';
import { eq, and, exists, isNull, ne, or } from 'drizzle-orm';
import {
	authUser,
	organization,
	organizationInvitation,
	organizationMember,
	user
} from '#lib/server/db/schema.js';
import type { DbClient } from '#lib/server/db/index.js';
import { findMembershipByUserId, otherActiveOwnerCondition } from './organization-membership';

export type OrganizationRole = 'owner' | 'admin';

/**
 * Check if a user with the given role can delete the organization.
 */
export function canDeleteOrganization(role: string | null): boolean {
	return role === 'owner';
}

export interface OrganizationRepository {
	findOrganizationById(id: number): Promise<{ id: number } | undefined>;
	findUserInOrganization(
		userId: number,
		organizationId: number
	): Promise<{ id: number; role: string | null } | undefined>;
	softDeleteOrganization(organizationId: number, deletedAt: Date): Promise<void>;
}

/**
 * Create a repository implementation backed by a real Drizzle DB client.
 */
export function createOrganizationRepository(db: DbClient): OrganizationRepository {
	return {
		async findOrganizationById(id: number) {
			const [org] = await db
				.select({ id: organization.id })
				.from(organization)
				.where(and(eq(organization.id, id), isNull(organization.deletedAt)));
			return org;
		},
		async findUserInOrganization(userId: number, organizationId: number) {
			const member = await findMembershipByUserId(db, { userId, organizationId });
			return member ? { id: member.id, role: member.role } : undefined;
		},
		async softDeleteOrganization(organizationId: number, deletedAt: Date) {
			// D1 runs a batch as one transaction, so a failure leaves every row unchanged.
			// Members' projects are kept: only the memberships, pending invitations and the organization go.
			await db.batch([
				db
					.update(organizationMember)
					.set({ deletedAt })
					.where(
						and(
							eq(organizationMember.organizationId, organizationId),
							isNull(organizationMember.deletedAt)
						)
					),
				db
					.update(organizationInvitation)
					.set({ status: 'revoked', respondedAt: deletedAt })
					.where(
						and(
							eq(organizationInvitation.organizationId, organizationId),
							eq(organizationInvitation.status, 'pending')
						)
					),
				db
					.update(organization)
					.set({ deletedAt })
					.where(and(eq(organization.id, organizationId), isNull(organization.deletedAt)))
			]);
		}
	};
}

/**
 * Whether the organization keeps an active owner other than the given user.
 */
export async function hasOtherActiveOwner(
	db: DbClient,
	params: { organizationId: number; userId: number }
): Promise<boolean> {
	const [otherOwner] = await db
		.select({ id: organizationMember.id })
		.from(organizationMember)
		.where(otherActiveOwnerCondition(db, params.organizationId, params.userId))
		.limit(1);
	return otherOwner !== undefined;
}

export async function updateOrganizationMemberRole(
	db: DbClient,
	params: {
		organizationId: number;
		userId: number;
		role: string;
		expectedAuthUserId: string | null;
		/** The target's role when the request was authorized; the update is skipped if it changed. */
		expectedCurrentRole: string;
	}
): Promise<boolean> {
	const { organizationId, userId, role, expectedAuthUserId, expectedCurrentRole } = params;
	if (role !== 'member' && !expectedAuthUserId) return false;

	const verifiedIdentityCondition =
		role === 'member' || expectedAuthUserId === null
			? undefined
			: exists(
					db
						.select({ id: user.id })
						.from(user)
						.where(
							and(
								eq(user.id, userId),
								eq(user.authUserId, expectedAuthUserId),
								exists(
									db
										.select({ id: authUser.id })
										.from(authUser)
										.where(
											and(eq(authUser.id, expectedAuthUserId), eq(authUser.emailVerified, true))
										)
								)
							)
						)
				);

	// Checked in the same UPDATE so concurrent demotions cannot leave the organization without an owner.
	const remainingOwnerCondition =
		role === 'owner'
			? undefined
			: or(
					ne(organizationMember.role, 'owner'),
					exists(
						db
							.select({ id: organizationMember.id })
							.from(organizationMember)
							.where(otherActiveOwnerCondition(db, organizationId, userId))
					)
				);

	const updated = await db
		.update(organizationMember)
		.set({ role })
		.where(
			and(
				eq(organizationMember.userId, userId),
				eq(organizationMember.organizationId, organizationId),
				eq(organizationMember.role, expectedCurrentRole),
				isNull(organizationMember.deletedAt),
				verifiedIdentityCondition,
				remainingOwnerCondition
			)
		)
		.returning({ id: organizationMember.id });

	return updated.length > 0;
}

export async function deleteOrganization(
	repo: OrganizationRepository,
	params: {
		organizationId: number;
		requestingUserId: number;
	}
): Promise<{ success: boolean; error?: string }> {
	const { organizationId, requestingUserId } = params;

	// Check that the organization exists and is not deleted
	const org = await repo.findOrganizationById(organizationId);
	if (!org) {
		return { success: false, error: m.organizations_error_not_found() };
	}

	// Check requesting user's role
	const requestingUser = await repo.findUserInOrganization(requestingUserId, organizationId);
	if (!requestingUser) {
		return { success: false, error: m.organizations_error_no_permission() };
	}

	if (!canDeleteOrganization(requestingUser.role)) {
		return { success: false, error: m.organizations_error_no_delete_permission() };
	}

	await repo.softDeleteOrganization(organizationId, new Date());

	return { success: true };
}
