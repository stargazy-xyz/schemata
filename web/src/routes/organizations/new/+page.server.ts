import { m } from '#lib/paraglide/messages.js';
import { fail, redirect } from '@sveltejs/kit';
import { user } from '#lib/server/db/schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import { createOrganizationForOwner } from '#lib/server/services/organization-creation.js';
import { organizationNameError } from '#lib/organization-name.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const session = locals.session;
	if (!session?.uid) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}

	return {};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const session = locals.session;
		if (!session?.uid) {
			return fail(401, { name: '', slug: '', error: m.common_error_auth_required() });
		}

		const [currentUser] = await locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));

		if (!currentUser) {
			return fail(401, { name: '', slug: '', error: m.common_error_user_not_found() });
		}

		const data = await request.formData();
		const name = data.get('name');
		const slug = data.get('slug');

		if (!name || typeof name !== 'string' || name.trim() === '') {
			return fail(400, {
				name: name ?? '',
				slug: slug ?? '',
				error: m.signup_org_error_name_required()
			});
		}

		const nameError = organizationNameError(name);
		if (nameError) return fail(400, { name, slug: slug ?? '', error: nameError });

		if (!slug || typeof slug !== 'string' || slug.trim() === '') {
			return fail(400, {
				name: name,
				slug: slug ?? '',
				error: m.signup_org_error_slug_required()
			});
		}

		if (!/^[a-z0-9-]+$/.test(slug.trim())) {
			return fail(400, {
				name: name,
				slug: slug,
				error: m.signup_org_error_slug_format()
			});
		}

		try {
			const organizationId = await createOrganizationForOwner(locals.db, {
				name: name.trim(),
				slug: slug.trim(),
				userId: currentUser.id
			});

			if (!organizationId) {
				return fail(500, {
					name,
					slug,
					error: m.organizations_new_error_failed()
				});
			}
		} catch {
			return fail(500, {
				name: name,
				slug: slug,
				error: m.organizations_new_error_failed()
			});
		}

		throw redirect(303, '/organizations');
	}
};
