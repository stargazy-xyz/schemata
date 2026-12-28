import { eq, and, exists, isNull, ne, or } from 'drizzle-orm';
import { canChangeRole, validateMemberRole } from '#lib/members.js';
import {
	authUser,
	organization,
	organizationInvitation,
	organizationMember,
	user,
	normalizedUserEmail
} from '#lib/server/db/schema.js';
import type { DbClient } from '#lib/server/db/index.js';
import { findMembershipByUserId, otherActiveOwnerCondition } from './organization-membership';

export type OrganizationRole = 'owner' | 'admin';

/**
 * Check if a user with the given role can add an admin to the organization.
 */
export function canAddAdmin(role: string | null): boolean {
	return role === 'owner' || role === 'admin';
}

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
	/** The user registered with the email, with the role held in the given organization (null if not a member). */
	findUserByEmail(
		email: string,
		organizationId: number
	): Promise<
		| {
				id: number;
				role: string | null;
				authUserId: string | null;
				authUserEmailVerified: boolean | null;
		  }
		| undefined
	>;
	updateUserRole(
		userId: number,
		role: string,
		organizationId: number,
		expectedAuthUserId: string,
		expectedCurrentRole: string
	): Promise<{ id: number }[]>;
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
		async findUserByEmail(email: string, organizationId: number) {
			const normalizedEmail = email.trim().toLowerCase();
			const [u] = await db
				.select({
					id: user.id,
					role: organizationMember.role,
					authUserId: user.authUserId,
					authUserEmailVerified: authUser.emailVerified
				})
				.from(user)
				.leftJoin(authUser, eq(user.authUserId, authUser.id))
				.leftJoin(
					organizationMember,
					and(
						eq(organizationMember.userId, user.id),
						eq(organizationMember.organizationId, organizationId),
						isNull(organizationMember.deletedAt)
					)
				)
				.where(and(eq(normalizedUserEmail, normalizedEmail), isNull(user.deletedAt)));
			return u;
		},
		/** Promotes a member who already belongs to the organization; never adds a user to it. */
		async updateUserRole(
			userId: number,
			role: string,
			organizationId: number,
			expectedAuthUserId: string,
			expectedCurrentRole: string
		) {
			return db
				.update(organizationMember)
				.set({ role })
				.where(
					and(
						eq(organizationMember.userId, userId),
						eq(organizationMember.organizationId, organizationId),
						eq(organizationMember.role, expectedCurrentRole),
						isNull(organizationMember.deletedAt),
						exists(
							db
								.select({ id: user.id })
								.from(user)
								.where(
									and(
										eq(user.id, userId),
										eq(user.authUserId, expectedAuthUserId),
										isNull(user.deletedAt),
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
						)
					)
				)
				.returning({ id: organizationMember.userId });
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

export async function addOrganizationAdmin(
	repo: OrganizationRepository,
	params: {
		organizationId: number;
		requestingUserId: number;
		targetUserEmail: string;
	}
): Promise<{ success: boolean; error?: string }> {
	const { organizationId, requestingUserId, targetUserEmail } = params;

	// Check that the organization exists and is not deleted
	const org = await repo.findOrganizationById(organizationId);
	if (!org) {
		return { success: false, error: '組織が見つかりません' };
	}

	// Check requesting user's role
	const requestingUser = await repo.findUserInOrganization(requestingUserId, organizationId);
	if (!requestingUser) {
		return { success: false, error: '権限がありません' };
	}

	if (!canAddAdmin(requestingUser.role)) {
		return { success: false, error: '組織管理者を追加する権限がありません' };
	}

	// Find target user by email
	const targetUser = await repo.findUserByEmail(targetUserEmail, organizationId);
	if (!targetUser) {
		return { success: false, error: '指定されたメールアドレスのユーザーが見つかりません' };
	}

	// Prevent self-role update (owner downgrading themselves to admin)
	if (targetUser.id === requestingUserId) {
		return { success: false, error: '自分自身のロールは変更できません' };
	}
	// Joining an organization needs the user's own acceptance of an invitation.
	if (targetUser.role === null) {
		return { success: false, error: 'このユーザーは組織のメンバーではありません' };
	}
	const requestingUserRole = requestingUser.role ?? '';
	const targetUserRole = targetUser.role;
	if (
		!validateMemberRole(requestingUserRole) ||
		!validateMemberRole(targetUserRole) ||
		!canChangeRole(requestingUserRole, targetUserRole, 'admin')
	) {
		return { success: false, error: 'このユーザーのロールを変更する権限がありません' };
	}
	if (!targetUser.authUserId || !targetUser.authUserEmailVerified) {
		return {
			success: false,
			error: 'メール確認が完了していないユーザーには管理者権限を付与できません'
		};
	}

	// Update target user's role and organization
	const updated = await repo.updateUserRole(
		targetUser.id,
		'admin',
		organizationId,
		targetUser.authUserId,
		targetUser.role
	);
	if (updated.length === 0) {
		return { success: false, error: 'ユーザーの更新に失敗しました' };
	}

	return { success: true };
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
		return { success: false, error: '組織が見つかりません' };
	}

	// Check requesting user's role
	const requestingUser = await repo.findUserInOrganization(requestingUserId, organizationId);
	if (!requestingUser) {
		return { success: false, error: '権限がありません' };
	}

	if (!canDeleteOrganization(requestingUser.role)) {
		return { success: false, error: '組織を削除する権限がありません' };
	}

	await repo.softDeleteOrganization(organizationId, new Date());

	return { success: true };
}
