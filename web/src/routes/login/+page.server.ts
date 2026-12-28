import { m } from '#lib/paraglide/messages.js';
import { redirect } from '@sveltejs/kit';
import { getProviderAvailability } from '../../auth';
import { getSafeReturnTo } from '#lib/return-to.js';
import { user, normalizedUserEmail } from '#lib/server/db/schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const session = event.locals.session;
	const errors: Record<string, string> = {
		oauth: m.login_error_oauth(),
		'magic-link': m.login_error_link_expired(),
		INVALID_TOKEN: m.login_error_link_expired(),
		invalid_token: m.login_error_link_expired(),
		link: m.login_error_link_method()
	};
	const errorCode = event.url.searchParams.get('error');
	const errorMessage = errorCode ? (errors[errorCode] ?? m.login_error_default()) : undefined;

	let magicLinkOnlyEmail: string | undefined;
	if (session?.uid && session.email) {
		const [linkedBusinessUser] = await event.locals.db
			.select({ id: user.id })
			.from(user)
			.where(and(eq(user.authUserId, session.uid), isNull(user.deletedAt)));
		if (!linkedBusinessUser) {
			// Only an owner of the address may learn whether it is registered, so an unverified session
			// is always asked to verify by magic link.
			if (!session.emailVerified) {
				magicLinkOnlyEmail = session.email;
			} else {
				const normalizedEmail = session.email.trim().toLowerCase();
				const [registeredEmail] = await event.locals.db
					.select({ id: user.id })
					.from(user)
					.where(
						and(
							eq(normalizedUserEmail, normalizedEmail),
							isNull(user.authUserId),
							isNull(user.deletedAt)
						)
					);
				if (registeredEmail) magicLinkOnlyEmail = session.email;
			}
		}

		if (!magicLinkOnlyEmail && !errorMessage) {
			const safeReturnTo = getSafeReturnTo(
				event.url.searchParams.get('returnTo'),
				event.url.origin,
				'/projects'
			);
			throw redirect(303, safeReturnTo);
		}
	}

	const providers = getProviderAvailability();
	const returnTo = getSafeReturnTo(
		event.url.searchParams.get('returnTo'),
		event.url.origin,
		'/signup'
	);
	return {
		providers,
		returnTo,
		magicLinkOnlyEmail,
		errorMessage
	};
};
