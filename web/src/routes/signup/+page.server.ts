import { m } from '#lib/paraglide/messages.js';
import { redirect } from '@sveltejs/kit';
import { getProviderAvailability } from '../../auth';
import { user, normalizedUserEmail } from '#lib/server/db/schema.js';
import { eq, and, isNull } from 'drizzle-orm';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const session = event.locals.session;
	const url = event.url;

	// If not authenticated, redirect to login
	if (!session?.uid) {
		throw redirect(303, '/login?returnTo=/signup');
	}

	// Check if user already exists in database
	const [existingUser] = await event.locals.db
		.select()
		.from(user)
		.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));

	if (existingUser) {
		// User already has an account, redirect to projects
		throw redirect(303, '/projects');
	}
	const providers = getProviderAvailability();
	// Only an owner of the address may learn whether it is registered.
	let requiresMagicLink = false;
	if (session.emailVerified) {
		const normalizedEmail = session.email.trim().toLowerCase();
		const [registeredEmail] = await event.locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(normalizedUserEmail, normalizedEmail), isNull(user.deletedAt)));
		requiresMagicLink = Boolean(registeredEmail);
	}

	// Return user info from session to pre-fill form
	return {
		userEmail: session.email,
		userName: session.name || '',
		emailVerified: session.emailVerified,
		emailProviderReady: providers.some((provider) => provider.id === 'email' && provider.ready),
		oauthRegistrationReady: providers.some(
			(provider) => provider.id !== 'email' && provider.registrationReady
		),
		error:
			url.searchParams.get('error') === 'email-verification'
				? m.signup_error_email_verification()
				: undefined,
		requiresMagicLink
	};
};
