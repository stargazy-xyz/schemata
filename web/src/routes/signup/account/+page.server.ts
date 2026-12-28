import { m } from '#lib/paraglide/messages.js';
import { fail, redirect } from '@sveltejs/kit';
import { user, normalizedUserEmail } from '#lib/server/db/schema.js';
import { eq, and, isNull } from 'drizzle-orm';
import {
	PENDING_ORGANIZATION_COOKIE_NAME,
	readPendingOrganizationCookie,
	type PendingOrganization
} from '#lib/server/session.js';
import { createOrganizationWithOwnerAccount } from '#lib/server/services/organization-creation.js';
import {
	isDuplicateOrganizationSlugError,
	isDuplicateUserAuthIdError,
	isDuplicateUserEmailError
} from '#lib/server/services/unique-constraint-errors.js';
import { organizationNameError } from '#lib/organization-name.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, locals }) => {
	const session = locals.session;

	// If not authenticated, redirect to login
	if (!session?.uid || !session.email) {
		const returnTo = encodeURIComponent(url.pathname + url.search);
		throw redirect(303, `/login?returnTo=${returnTo}`);
	}
	if (!session.emailVerified) {
		throw redirect(303, '/signup?error=email-verification');
	}

	const userType = url.searchParams.get('userType') ?? 'personal';

	return {
		userType,
		sessionEmail: session.email,
		sessionName: session.name || ''
	};
};

export const actions: Actions = {
	default: async ({ request, locals, cookies }) => {
		const session = locals.session;

		// Verify user is authenticated
		if (!session?.uid || !session.email) {
			return fail(401, {
				name: '',
				email: '',
				error: m.signup_error_auth_required()
			});
		}
		if (!session.emailVerified) {
			return fail(403, {
				name: '',
				email: session.email,
				error: m.signup_error_work_account_link()
			});
		}

		const data = await request.formData();
		const name = data.get('name');
		const userType = data.get('userType');

		// Use normalized email from session, not from form
		const email = session.email.trim().toLowerCase();

		if (!name || typeof name !== 'string' || name.trim() === '') {
			return fail(400, {
				name: name ?? '',
				email: email,
				error: m.signup_error_name_required()
			});
		}

		if (userType !== 'personal' && userType !== 'corporate') {
			return fail(400, {
				name: name,
				email: email,
				error: m.signup_error_invalid_type()
			});
		}

		let pendingOrganization: PendingOrganization | null = null;
		if (userType === 'corporate') {
			const pendingOrganizationCookie = cookies.get(PENDING_ORGANIZATION_COOKIE_NAME);
			pendingOrganization = pendingOrganizationCookie
				? await readPendingOrganizationCookie(pendingOrganizationCookie, session.uid)
				: null;
			if (!pendingOrganization) {
				return fail(403, {
					name,
					email,
					error: m.signup_error_org_flow_invalid()
				});
			}
			const nameError = organizationNameError(pendingOrganization.name);
			if (nameError) {
				return fail(400, {
					name,
					email,
					error: m.signup_error_restart_org({ reason: nameError })
				});
			}
		}

		try {
			// Only a linked Better Auth ID identifies an existing business user.
			const [existingUser] = await locals.db
				.select()
				.from(user)
				.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));

			if (existingUser) {
				// User already registered, redirect to projects
				throw redirect(303, '/projects');
			}

			const [registeredEmail] = await locals.db
				.select({ id: user.id })
				.from(user)
				.where(and(eq(normalizedUserEmail, email), isNull(user.deletedAt)));
			if (registeredEmail) {
				return fail(403, {
					name,
					email,
					error: m.signup_error_email_registered()
				});
			}

			if (pendingOrganization) {
				await createOrganizationWithOwnerAccount(locals.db, {
					organization: pendingOrganization,
					owner: { name: name.trim(), email, authUserId: session.uid }
				});
			} else {
				await locals.db.insert(user).values({
					name: name.trim(),
					email: email,
					userType,
					authUserId: session.uid
				});
			}
			cookies.delete(PENDING_ORGANIZATION_COOKIE_NAME, { path: '/' });
		} catch (error) {
			// If it's a redirect, re-throw it
			if (error && typeof error === 'object' && 'status' in error && error.status === 303) {
				throw error;
			}
			// A concurrent registration for the same Better Auth user already succeeded.
			if (isDuplicateUserAuthIdError(error)) {
				throw redirect(303, '/projects');
			}
			if (isDuplicateUserEmailError(error)) {
				return fail(403, {
					name,
					email,
					error: m.signup_error_email_registered()
				});
			}
			if (isDuplicateOrganizationSlugError(error)) {
				return fail(409, {
					name,
					email,
					error: m.signup_error_slug_taken_restart()
				});
			}

			return fail(500, {
				name: name,
				email: email,
				error: m.signup_error_account_failed()
			});
		}

		throw redirect(303, '/projects');
	}
};
