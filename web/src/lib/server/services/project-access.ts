import { and, asc, eq, isNull, sql, type SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { DbClient } from '#lib/server/db/index.js';
import {
	PROJECT_SHARE_PERMISSIONS,
	normalizedUserEmail,
	organization,
	organizationMember,
	project,
	projectShare,
	user,
	type ProjectSharePermission
} from '#lib/server/db/schema.js';

/**
 * True when both users are active members of at least one common, active organization.
 * Accepts SQL expressions so it can be used with a value or with a joined column.
 */
function inCommonOrganization(ownerUserId: SQLWrapper, otherUserId: SQLWrapper) {
	return sql`EXISTS (
		SELECT 1 FROM ${organizationMember} AS om_owner
		INNER JOIN ${organizationMember} AS om_other ON om_other.organization_id = om_owner.organization_id
		INNER JOIN ${organization} AS org ON org.id = om_owner.organization_id
		WHERE om_owner.user_id = ${ownerUserId} AND om_other.user_id = ${otherUserId}
			AND om_owner.deleted_at IS NULL AND om_other.deleted_at IS NULL AND org.deleted_at IS NULL
	)`;
}

export type ProjectAccessLevel = 'owner' | ProjectSharePermission;

export function isProjectSharePermission(value: unknown): value is ProjectSharePermission {
	return PROJECT_SHARE_PERMISSIONS.some((permission) => permission === value);
}

export function canEditProject(access: ProjectAccessLevel): boolean {
	return access === 'owner' || access === 'edit';
}

export function canManageProjectShares(access: ProjectAccessLevel): boolean {
	return access === 'owner';
}

/**
 * Resolve what `userId` may do with a project. A share only counts while the project owner and the
 * shared user are active members of a common organization, so leaving it ends the share.
 */
export async function findProjectAccess(db: DbClient, projectId: number, userId: number) {
	const [found] = await db
		.select()
		.from(project)
		.where(and(eq(project.id, projectId), isNull(project.deletedAt)));
	if (!found) return null;
	if (found.userId === userId) return { project: found, access: 'owner' as const };

	const [share] = await db
		.select({ permission: projectShare.permission })
		.from(projectShare)
		.innerJoin(user, eq(user.id, projectShare.sharedWithUserId))
		.where(
			and(
				eq(projectShare.projectId, projectId),
				eq(projectShare.sharedWithUserId, userId),
				isNull(user.deletedAt),
				inCommonOrganization(sql`${found.userId}`, sql`${userId}`)
			)
		);
	if (!share || !isProjectSharePermission(share.permission)) return null;
	return { project: found, access: share.permission };
}

export async function listProjectsSharedWith(db: DbClient, userId: number) {
	const owner = alias(user, 'project_owner');
	const rows = await db
		.select({
			id: project.id,
			name: project.name,
			createdAt: project.createdAt,
			permission: projectShare.permission,
			ownerName: owner.name
		})
		.from(projectShare)
		.innerJoin(project, eq(project.id, projectShare.projectId))
		.innerJoin(user, eq(user.id, projectShare.sharedWithUserId))
		.innerJoin(owner, eq(owner.id, project.userId))
		.where(
			and(
				eq(projectShare.sharedWithUserId, userId),
				isNull(project.deletedAt),
				isNull(user.deletedAt),
				isNull(owner.deletedAt),
				inCommonOrganization(sql`${project.userId}`, sql`${projectShare.sharedWithUserId}`)
			)
		)
		.orderBy(asc(project.createdAt));
	return rows.flatMap((row) =>
		isProjectSharePermission(row.permission) ? [{ ...row, permission: row.permission }] : []
	);
}

export async function listProjectShares(db: DbClient, projectId: number) {
	return db
		.select({
			id: projectShare.id,
			permission: projectShare.permission,
			userName: user.name,
			userEmail: user.email
		})
		.from(projectShare)
		.innerJoin(user, eq(user.id, projectShare.sharedWithUserId))
		.where(and(eq(projectShare.projectId, projectId), isNull(user.deletedAt)))
		.orderBy(asc(projectShare.id));
}

export type ShareProjectResult = { ok: true } | { ok: false; reason: 'user-not-found' | 'self' };

/**
 * Share a project with an active member of an organization the owner belongs to, or change that member's
 * permission. The caller must already have confirmed that `ownerUserId` owns the project.
 */
export async function shareProjectWithMember(
	db: DbClient,
	params: {
		projectId: number;
		ownerUserId: number;
		email: string;
		permission: ProjectSharePermission;
	}
): Promise<ShareProjectResult> {
	const email = params.email.trim().toLowerCase();
	const [target] = await db
		.select({ id: user.id })
		.from(user)
		.where(
			and(
				eq(normalizedUserEmail, email),
				isNull(user.deletedAt),
				inCommonOrganization(sql`${params.ownerUserId}`, sql`${user.id}`)
			)
		);
	// Unknown address and other-organization address look the same so addresses cannot be probed.
	if (!target) return { ok: false, reason: 'user-not-found' };
	if (target.id === params.ownerUserId) return { ok: false, reason: 'self' };

	await db
		.insert(projectShare)
		.values({
			projectId: params.projectId,
			sharedWithUserId: target.id,
			permission: params.permission
		})
		.onConflictDoUpdate({
			target: [projectShare.projectId, projectShare.sharedWithUserId],
			set: { permission: params.permission }
		});
	return { ok: true };
}

export async function removeProjectShare(db: DbClient, projectId: number, shareId: number) {
	const removed = await db
		.delete(projectShare)
		.where(and(eq(projectShare.id, shareId), eq(projectShare.projectId, projectId)))
		.returning({ id: projectShare.id });
	return removed.length > 0;
}
