import { m } from '#lib/paraglide/messages.js';
import { project, user } from '#lib/server/db/schema.js';
import { listProjectsSharedWith } from '#lib/server/services/project-access.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const session = locals.session;
	if (!session?.uid) {
		throw redirect(303, '/login');
	}

	const [currentUser] = await locals.db
		.select({ id: user.id, name: user.name })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
	if (!currentUser) {
		throw redirect(303, '/signup');
	}

	const projects = await locals.db
		.select()
		.from(project)
		.where(and(eq(project.userId, currentUser.id), isNull(project.deletedAt)))
		.orderBy(asc(project.createdAt));

	const sharedProjects = await listProjectsSharedWith(locals.db, currentUser.id);

	return { user: currentUser, projects, sharedProjects };
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const [currentUser] = await locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
		if (!currentUser) {
			return fail(401, { error: m.common_error_user_not_found() });
		}

		const data = await request.formData();
		const name = data.get('name');

		if (!name || typeof name !== 'string' || name.trim() === '') {
			return fail(400, { error: m.projects_error_name_required() });
		}

		const [inserted] = await locals.db
			.insert(project)
			.values({
				name: name.trim(),
				userId: currentUser.id
			})
			.returning({ id: project.id });

		throw redirect(303, `/projects/${inserted.id}`);
	},

	delete: async ({ request, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { error: m.common_error_auth_required() });
		}

		const [currentUser] = await locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
		if (!currentUser) {
			return fail(401, { error: m.common_error_user_not_found() });
		}

		const data = await request.formData();
		const projectId = Number(data.get('projectId'));
		if (!Number.isInteger(projectId) || projectId <= 0) {
			return fail(400, { error: m.projects_error_invalid_id() });
		}

		// 所有者一致と未削除を更新条件に含め、確認と更新の間の競合を防ぐ
		const deleted = await locals.db
			.update(project)
			.set({ deletedAt: new Date() })
			.where(
				and(
					eq(project.id, projectId),
					eq(project.userId, currentUser.id),
					isNull(project.deletedAt)
				)
			)
			.returning({ id: project.id });
		if (deleted.length === 0) {
			return fail(404, { error: m.projects_error_not_found() });
		}

		return { deleted: true };
	}
};
