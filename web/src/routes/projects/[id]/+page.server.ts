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
			return fail(401, { error: '認証が必要です' });
		}

		const projectId = Number(params.id);
		if (!Number.isInteger(projectId) || projectId <= 0) {
			return fail(400, { error: '無効なプロジェクトIDです' });
		}

		const [currentUser] = await locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
		if (!currentUser) {
			return fail(401, { error: 'ユーザーが見つかりません' });
		}

		const data = await request.formData();
		const dbmlContent = data.get('dbmlContent');

		if (typeof dbmlContent !== 'string') {
			return fail(400, { error: '無効なデータです' });
		}

		const found = await findProjectAccess(locals.db, projectId, currentUser.id);
		if (!found || !canEditProject(found.access)) {
			return fail(403, { error: 'このプロジェクトを編集する権限がありません' });
		}

		const updatedProjects = await locals.db
			.update(project)
			.set({
				dbmlContent,
				updatedAt: new Date()
			})
			.where(and(eq(project.id, projectId), isNull(project.deletedAt)))
			.returning({ id: project.id });

		if (updatedProjects.length === 0) {
			return fail(404, { error: 'プロジェクトが見つかりません' });
		}

		return { success: true };
	},
	share: async ({ request, params, locals }) => {
		const owned = await requireOwnedProject(params.id, locals);
		if ('failure' in owned) return owned.failure;

		const data = await request.formData();
		const email = data.get('email');
		const permission = data.get('permission');
		if (typeof email !== 'string' || email.trim() === '' || !isProjectSharePermission(permission)) {
			return fail(400, { shareError: 'メールアドレスと権限を指定してください' });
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
						? '自分自身とは共有できません'
						: '同じ組織のメンバーとして見つかりませんでした'
			});
		}
		return { shared: true };
	},

	unshare: async ({ request, params, locals }) => {
		const owned = await requireOwnedProject(params.id, locals);
		if ('failure' in owned) return owned.failure;

		const shareId = Number((await request.formData()).get('shareId'));
		if (!Number.isInteger(shareId) || shareId <= 0) {
			return fail(400, { shareError: '無効な共有です' });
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
	if (!session?.uid) return { failure: fail(401, { shareError: '認証が必要です' }) };

	const projectId = Number(rawProjectId);
	if (!Number.isInteger(projectId) || projectId <= 0) {
		return { failure: fail(400, { shareError: '無効なプロジェクトIDです' }) };
	}

	const [currentUser] = await locals.db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
	if (!currentUser) return { failure: fail(401, { shareError: 'ユーザーが見つかりません' }) };

	const found = await findProjectAccess(locals.db, projectId, currentUser.id);
	if (!found || !canManageProjectShares(found.access)) {
		return {
			failure: fail(403, { shareError: 'このプロジェクトの共有を変更する権限がありません' })
		};
	}
	return { projectId, userId: currentUser.id };
}
