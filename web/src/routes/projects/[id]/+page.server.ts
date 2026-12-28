import { validateDbml } from '@schemata/dbml-editor';
import { project, user } from '#lib/server/db/schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const SAVE_CONFLICT_ERROR =
	'別のタブや端末でこのプロジェクトが更新されています。編集内容をダウンロードして控えてから、ページを再読み込みしてください';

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

	const [proj] = await locals.db
		.select()
		.from(project)
		.where(and(eq(project.id, projectId), isNull(project.deletedAt)));
	if (!proj) {
		throw redirect(303, '/projects');
	}

	// Ensure the project belongs to the current user
	if (proj.userId !== currentUser.id) {
		throw redirect(303, '/projects');
	}

	return { project: proj };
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

		const version = data.get('version');

		if (
			typeof dbmlContent !== 'string' ||
			typeof version !== 'string' ||
			!/^\d{1,15}$/.test(version)
		) {
			return fail(400, { error: '無効なデータです' });
		}
		const baseVersion = Number(version);

		// Verify ownership before saving
		const [proj] = await locals.db
			.select({ userId: project.userId })
			.from(project)
			.where(and(eq(project.id, projectId), isNull(project.deletedAt)));
		if (!proj || proj.userId !== currentUser.id) {
			return fail(403, { error: 'このプロジェクトを編集する権限がありません' });
		}

		const validation = validateDbml(dbmlContent);
		if (!validation.valid) {
			const location = validation.position
				? `（${validation.position.line}行目 ${validation.position.column}列目）`
				: '';
			return fail(400, { error: `DBMLが不正です${location}: ${validation.error}` });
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
				return fail(404, { error: 'プロジェクトが見つかりません' });
			}
			// 保存済みの内容と同じなら失うものはない(応答を受け取れなかった保存の再送など)。
			if (current.dbmlContent === dbmlContent) {
				return { success: true, version: current.updatedAt.getTime() };
			}
			return fail(409, { error: SAVE_CONFLICT_ERROR });
		}

		return { success: true, version: nextVersion };
	}
};
