import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { eq } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import {
	createPendingOrganizationCookie,
	PENDING_ORGANIZATION_COOKIE_NAME
} from '#lib/server/session.js';
import { actions as newOrganizationActions } from '../../../routes/organizations/new/+page.server';
import { actions as signupOrganizationActions } from '../../../routes/signup/organization/+page.server';
import { actions as signupAccountActions } from '../../../routes/signup/account/+page.server';
import { actions as organizationActions } from '../../../routes/organizations/[slug]/members/+page.server';

const testOnlySigningKey = 'test-only-signing-key-for-local-d1'.padEnd(48, '-');

vi.mock('#lib/server/runtime-environment.js', () => ({
	getRuntimeEnvironment: () => ({ BETTER_AUTH_SECRET: testOnlySigningKey }),
	getDatabaseBinding: () => undefined
}));

const tooLongMessage = '組織名は50文字以内で入力してください';

describe('organization name length with local D1', () => {
	let dispose: (() => Promise<void>) | undefined;
	let db: DbClient;
	let sequence = 0;

	beforeAll(async () => {
		const platform = await getPlatformProxy<{ DB: D1Database }>({
			configPath: resolve(process.cwd(), 'wrangler.jsonc'),
			persist: false,
			remoteBindings: false
		});
		dispose = platform.dispose;
		db = createDb(platform.env.DB);
		await applyLocalD1Migrations(platform.env.DB);
	});

	afterAll(async () => {
		await dispose?.();
	});

	async function createAuthSession() {
		sequence += 1;
		const uid = `organization-name-${sequence}`;
		const email = `${uid}@example.test`;
		await db.insert(authUser).values({
			id: uid,
			name: uid,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		return { uid, email, emailVerified: true, slug: `${uid}-org` };
	}

	async function createUnaffiliatedUser() {
		const session = await createAuthSession();
		await db.insert(user).values({
			name: session.uid,
			email: session.email,
			userType: 'personal',
			authUserId: session.uid
		});
		return session;
	}

	async function findOrganizations(slug: string) {
		return db.select().from(organization).where(eq(organization.slug, slug));
	}

	function formRequest(form: Record<string, string>) {
		const formData = new FormData();
		for (const [key, value] of Object.entries(form)) formData.set(key, value);
		return new Request('https://example.test/', { method: 'POST', body: formData });
	}

	type Session = Awaited<ReturnType<typeof createAuthSession>>;

	function createFromOrganizationsPage(session: Session, name: string) {
		// The action only reads request and locals from this stub.
		return newOrganizationActions.default({
			request: formRequest({ name, slug: session.slug }),
			locals: { session, db }
		} as unknown as Parameters<typeof newOrganizationActions.default>[0]);
	}

	function enterAtSignup(session: Session, name: string, savedCookies: string[]) {
		// The action only reads request, locals, and cookies from this stub.
		return signupOrganizationActions.default({
			request: formRequest({ name, slug: session.slug }),
			locals: { session, db },
			cookies: { set: (cookieName: string) => savedCookies.push(cookieName) }
		} as unknown as Parameters<typeof signupOrganizationActions.default>[0]);
	}

	async function registerCorporateAccount(session: Session, name: string) {
		const cookie = await createPendingOrganizationCookie({
			uid: session.uid,
			name,
			slug: session.slug
		});
		// The action only reads request, locals, and cookies from this stub.
		return signupAccountActions.default({
			request: formRequest({ name: 'Registered user', userType: 'corporate' }),
			locals: { session, db },
			cookies: { get: () => cookie, delete: () => {} }
		} as unknown as Parameters<typeof signupAccountActions.default>[0]);
	}

	// 長さは入力欄の maxlength と同じく UTF-16 コードユニットで数える。
	const longestNames = ['a'.repeat(50), '組'.repeat(50), '😀'.repeat(25)];
	const tooLongNames = ['a'.repeat(51), '組'.repeat(51), `${'😀'.repeat(25)}a`];

	describe('creating from the organizations page', () => {
		it.each(longestNames)('accepts the 50 unit name %s with surrounding spaces', async (name) => {
			const session = await createUnaffiliatedUser();

			await expect(createFromOrganizationsPage(session, ` ${name} `)).rejects.toMatchObject({
				status: 303
			});

			expect(await findOrganizations(session.slug)).toMatchObject([{ name }]);
		});

		it.each(tooLongNames)('rejects the 51 unit name %s', async (name) => {
			const session = await createUnaffiliatedUser();

			const result = await createFromOrganizationsPage(session, name);

			expect(result).toMatchObject({ status: 400, data: { error: tooLongMessage } });
			expect(await findOrganizations(session.slug)).toHaveLength(0);
		});
	});

	describe('entering at corporate signup', () => {
		it('accepts a 50 unit name', async () => {
			const session = await createAuthSession();
			const savedCookies: string[] = [];

			await expect(enterAtSignup(session, 'a'.repeat(50), savedCookies)).rejects.toMatchObject({
				status: 303
			});

			expect(savedCookies).toEqual([PENDING_ORGANIZATION_COOKIE_NAME]);
		});

		it('rejects a 51 unit name without saving it', async () => {
			const session = await createAuthSession();
			const savedCookies: string[] = [];

			const result = await enterAtSignup(session, 'a'.repeat(51), savedCookies);

			expect(result).toMatchObject({ status: 400, data: { error: tooLongMessage } });
			expect(savedCookies).toHaveLength(0);
		});
	});

	describe('creating at the account step', () => {
		it('rejects a signed cookie that carries a 51 unit name', async () => {
			const session = await createAuthSession();

			const result = await registerCorporateAccount(session, 'a'.repeat(51));

			expect(result).toMatchObject({ status: 400 });
			expect(await findOrganizations(session.slug)).toHaveLength(0);
			expect(await db.select().from(user).where(eq(user.authUserId, session.uid))).toHaveLength(0);
		});

		it('creates the organization for a 50 unit name', async () => {
			const session = await createAuthSession();

			await expect(registerCorporateAccount(session, 'a'.repeat(50))).rejects.toMatchObject({
				status: 303
			});

			expect(await findOrganizations(session.slug)).toHaveLength(1);
		});
	});

	describe('line breaks and control characters', () => {
		const controlMessage = '組織名に改行、制御文字、表示方向を変える文字は使えません';
		const invalidNames = ['a\nb', 'a\r\nb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b'];

		it.each(invalidNames)('rejects %j from the organizations page', async (name) => {
			const session = await createUnaffiliatedUser();

			const result = await createFromOrganizationsPage(session, name);

			expect(result).toMatchObject({ status: 400, data: { error: controlMessage } });
			expect(await findOrganizations(session.slug)).toHaveLength(0);
		});

		it.each(invalidNames)('rejects %j at corporate signup', async (name) => {
			const session = await createAuthSession();
			const savedCookies: string[] = [];

			const result = await enterAtSignup(session, name, savedCookies);

			expect(result).toMatchObject({ status: 400, data: { error: controlMessage } });
			expect(savedCookies).toHaveLength(0);
		});

		it('rejects a signed cookie that carries one at the account step', async () => {
			const session = await createAuthSession();

			const result = await registerCorporateAccount(session, 'a\nb');

			expect(result).toMatchObject({ status: 400 });
			expect(await findOrganizations(session.slug)).toHaveLength(0);
		});

		const directionCharacters = [
			0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069
		].map((codePoint) => ({
			code: `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`,
			character: String.fromCodePoint(codePoint)
		}));

		it.each(directionCharacters)(
			'rejects the direction control $code on every creation route',
			async ({ character }) => {
				const name = `a${character}b`;
				const pageSession = await createUnaffiliatedUser();
				const signupSession = await createAuthSession();
				const accountSession = await createAuthSession();

				const fromPage = await createFromOrganizationsPage(pageSession, name);
				const atSignup = await enterAtSignup(signupSession, name, []);
				const atAccount = await registerCorporateAccount(accountSession, name);

				expect(fromPage).toMatchObject({ status: 400, data: { error: controlMessage } });
				expect(atSignup).toMatchObject({ status: 400, data: { error: controlMessage } });
				expect(atAccount).toMatchObject({ status: 400 });
				expect(await findOrganizations(pageSession.slug)).toHaveLength(0);
				expect(await findOrganizations(accountSession.slug)).toHaveLength(0);
			}
		);

		it('accepts an emoji joined by a zero width joiner', async () => {
			const session = await createUnaffiliatedUser();

			await expect(createFromOrganizationsPage(session, '👩\u200d💻')).rejects.toMatchObject({
				status: 303
			});
		});
	});

	describe('an organization saved with a name that is no longer accepted', () => {
		it.each(['a'.repeat(80), 'a\nb', 'a\u202eb'])(
			'%j can still be deleted by its owner',
			async (name) => {
				const session = await createUnaffiliatedUser();
				const [saved] = await db
					.insert(organization)
					.values({ name, slug: session.slug })
					.returning({ id: organization.id });
				const [owner] = await db
					.select({ id: user.id })
					.from(user)
					.where(eq(user.authUserId, session.uid));
				await db
					.insert(organizationMember)
					.values({ organizationId: saved.id, userId: owner.id, role: 'owner' });

				await expect(
					organizationActions.delete({
						request: formRequest({}),
						params: { slug: session.slug },
						locals: { session, db }
					} as unknown as Parameters<typeof organizationActions.delete>[0])
				).rejects.toMatchObject({ status: 303 });

				const [deleted] = await findOrganizations(session.slug);
				expect(deleted.deletedAt).not.toBeNull();
			}
		);
	});
});
