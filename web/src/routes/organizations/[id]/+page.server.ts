import { fail, redirect } from '@sveltejs/kit';
import { organization, user } from '#lib/server/db/schema.js';
import {
	getActiveMembership,
	listOrganizationMembers
} from '#lib/server/services/organization-membership.js';
import { and, eq, isNull } from 'drizzle-orm';
import {
	createOrganizationRepository,
	addOrganizationAdmin,
	deleteOrganization
} from '#lib/server/services/organization.js';
import type { Actions, PageServerLoad } from './$types';

async function getCurrentUser(event: { locals: App.Locals }) {
	const session = event.locals.session;
	if (!session?.uid) {
		return undefined;
	}
	const [currentUser] = await event.locals.db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
	return currentUser;
}

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const orgId = Number(params.id);
	if (!Number.isInteger(orgId) || orgId <= 0) {
		throw redirect(303, '/organizations');
	}

	if (!locals.session?.uid) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}

	const currentUser = await getCurrentUser({ locals });
	if (!currentUser) {
		throw redirect(303, '/signup');
	}

	const [org] = await locals.db
		.select()
		.from(organization)
		.where(and(eq(organization.id, orgId), isNull(organization.deletedAt)));

	if (!org) {
		throw redirect(303, '/organizations');
	}

	// Enforce org membership — only members of this org can view details
	const membership = await getActiveMembership(locals.db, {
		authUserId: locals.session.uid,
		organizationId: org.id
	});
	if (!membership) {
		throw redirect(303, '/organizations');
	}

	const members = await listOrganizationMembers(locals.db, org.id);

	return { organization: org, members, currentUser: { id: currentUser.id, role: membership.role } };
};

export const actions: Actions = {
	addAdmin: async ({ request, params, locals }) => {
		const orgId = Number(params.id);
		if (!Number.isInteger(orgId) || orgId <= 0) {
			return fail(400, { error: '無効な組織IDです' });
		}

		const currentUser = await getCurrentUser({ locals });
		if (!currentUser) {
			return fail(401, { error: '認証が必要です' });
		}

		const data = await request.formData();
		const email = data.get('email');

		if (!email || typeof email !== 'string' || email.trim() === '') {
			return fail(400, { error: 'メールアドレスを入力してください' });
		}

		const repo = createOrganizationRepository(locals.db);
		const result = await addOrganizationAdmin(repo, {
			organizationId: orgId,
			requestingUserId: currentUser.id,
			targetUserEmail: email.trim()
		});

		if (!result.success) {
			return fail(400, { error: result.error });
		}

		return { success: true };
	},

	delete: async ({ params, locals }) => {
		const orgId = Number(params.id);
		if (!Number.isInteger(orgId) || orgId <= 0) {
			return fail(400, { error: '無効な組織IDです' });
		}

		const currentUser = await getCurrentUser({ locals });
		if (!currentUser) {
			return fail(401, { error: '認証が必要です' });
		}

		const repo = createOrganizationRepository(locals.db);
		const result = await deleteOrganization(repo, {
			organizationId: orgId,
			requestingUserId: currentUser.id
		});

		if (!result.success) {
			return fail(400, { error: result.error });
		}

		throw redirect(303, '/organizations');
	}
};
