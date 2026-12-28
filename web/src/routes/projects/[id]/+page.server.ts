import { m } from '#lib/paraglide/messages.js';
import { validateDbml } from '@schemata/dbml-editor';
import { project, user } from '#lib/server/db/schema.js';
import {
	canEditProject,
	canManageProjectShares,
	findProjectAccess,
	isProjectSharePermission,
	listProjectShares,
	removeProjectShare,
	shareProjectWithMember
} from '#lib/server/services/project-access.js';
import { and, eq, isNull } from 'drizzle-orm';
import { fail, redirect, type ActionFailure } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const saveConflictError = () => m.projects_error_conflict();

export const load: PageServerLoad = async ({ params, locals }) => {
	const session = locals.session;
	if (!session?.uid) {
		throw redirect(303, '/login');
	}

	const projectId = Number(params.id);
	if (!Number.isInteger(projectId) || projectId <= 0) {
		throw redirect(303, '/projects');
	}

	const [currentUser] = await locals.db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
	if (!currentUser) {
		throw redirect(303, '/signup');
	}

	const found = await findProjectAccess(locals.db, projectId, currentUser.id);
	if (!found) {
		throw redirect(303, '/projects');
	}

	const shares = canManageProjectShares(found.access)
		? await listProjectShares(locals.db, projectId)
		: [];

	return { project: found.project, access: found.access, shares };
};

export const actions: Actions = {
	save: async ({ request, params, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const projectId = Number(params.id);
		if (!Number.isInteger(projectId) || projectId <= 0) {
			return fail(400, { error: m.projects_error_invalid_id() });
		}

		const [currentUser] = await locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
		if (!currentUser) {
			return fail(401, { error: m.common_error_user_not_found() });
		}

		const data = await request.formData();
		const dbmlContent = data.get('dbmlContent');

		const version = data.get('version');

		if (
			typeof dbmlContent !== 'string' ||
			typeof version !== 'string' ||
			!/^\d{1,15}$/.test(version)
		) {
			return fail(400, { error: m.projects_error_invalid_data() });
		}
		const baseVersion = Number(version);

		const found = await findProjectAccess(locals.db, projectId, currentUser.id);
		if (!found || !canEditProject(found.access)) {
			return fail(403, { error: m.projects_error_no_edit_permission() });
		}

		const validation = validateDbml(dbmlContent, m.projects_error_dbml_empty());
		if (!validation.valid) {
			const location = validation.position
				? m.projects_error_dbml_location({
						line: validation.position.line,
						column: validation.position.column
					})
				: '';
			return fail(400, {
				error: m.projects_error_dbml_invalid({ location, reason: validation.error ?? '' })
			});
		}

		// 版は updated_at。同じミリ秒の保存でも版が進むように、基準の版より必ず大きくする。
		const nextVersion = Math.max(Date.now(), baseVersion + 1);
		const updatedProjects = await locals.db
			.update(project)
			.set({
				dbmlContent,
				updatedAt: new Date(nextVersion)
			})
			.where(
				and(
					eq(project.id, projectId),
					eq(project.updatedAt, new Date(baseVersion)),
					isNull(project.deletedAt)
				)
			)
			.returning({ id: project.id });

		if (updatedProjects.length === 0) {
			const [current] = await locals.db
				.select({ dbmlContent: project.dbmlContent, updatedAt: project.updatedAt })
				.from(project)
				.where(and(eq(project.id, projectId), isNull(project.deletedAt)));
			if (!current) {
				return fail(404, { error: m.projects_error_not_found() });
			}
			// 保存済みの内容と同じなら失うものはない(応答を受け取れなかった保存の再送など)。
			if (current.dbmlContent === dbmlContent) {
				return { success: true, version: current.updatedAt.getTime() };
			}
			return fail(409, { error: saveConflictError() });
		}

		return { success: true, version: nextVersion };
	},
	share: async ({ request, params, locals }) => {
		const owned = await requireOwnedProject(params.id, locals);
		if ('failure' in owned) return owned.failure;

		const data = await request.formData();
		const email = data.get('email');
		const permission = data.get('permission');
		if (typeof email !== 'string' || email.trim() === '' || !isProjectSharePermission(permission)) {
			return fail(400, { shareError: m.projects_error_share_required() });
		}

		const result = await shareProjectWithMember(locals.db, {
			projectId: owned.projectId,
			ownerUserId: owned.userId,
			email,
			permission
		});
		if (!result.ok) {
			return fail(400, {
				shareError:
					result.reason === 'self'
						? m.projects_error_share_self()
						: m.projects_error_share_not_found()
			});
		}
		return { shared: true };
	},

	unshare: async ({ request, params, locals }) => {
		const owned = await requireOwnedProject(params.id, locals);
		if ('failure' in owned) return owned.failure;

		const shareId = Number((await request.formData()).get('shareId'));
		if (!Number.isInteger(shareId) || shareId <= 0) {
			return fail(400, { shareError: m.projects_error_share_invalid() });
		}
		await removeProjectShare(locals.db, owned.projectId, shareId);
		return { unshared: true };
	}
};

async function requireOwnedProject(
	rawProjectId: string,
	locals: App.Locals
): Promise<
	{ projectId: number; userId: number } | { failure: ActionFailure<{ shareError: string }> }
> {
	const session = locals.session;
	if (!session?.uid) return { failure: fail(401, { shareError: m.common_error_auth_required() }) };

	const projectId = Number(rawProjectId);
	if (!Number.isInteger(projectId) || projectId <= 0) {
		return { failure: fail(400, { shareError: m.projects_error_invalid_id() }) };
	}

	const [currentUser] = await locals.db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
	if (!currentUser) return { failure: fail(401, { shareError: m.common_error_user_not_found() }) };

	const found = await findProjectAccess(locals.db, projectId, currentUser.id);
	if (!found || !canManageProjectShares(found.access)) {
		return {
			failure: fail(403, { shareError: m.projects_error_share_no_permission() })
		};
	}
	return { projectId, userId: currentUser.id };
}
