import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, eq, isNull } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import { actions } from './+page.server';

type ActionEvent = Parameters<typeof actions.default>[0];

describe('organization creation route with local D1', () => {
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

	async function createUser() {
		sequence += 1;
		const label = `org-new-user-${sequence}`;
		const email = `${label}@example.test`;
		await db.insert(authUser).values({
			id: `${label}-auth`,
			name: label,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [created] = await db
			.insert(user)
			.values({ name: label, email, userType: 'corporate', authUserId: `${label}-auth` })
			.returning({ id: user.id });
		return { id: created.id, session: { uid: `${label}-auth`, email } };
	}

	function actionEvent(
		session: { uid: string; email: string } | null,
		form: Record<string, string>
	) {
		const formData = new FormData();
		for (const [key, value] of Object.entries(form)) formData.set(key, value);
		// アクションはこのイベントスタブの request と locals だけを読む。
		return {
			request: new Request('https://example.test/organizations/new', {
				method: 'POST',
				body: formData
			}),
			locals: { session, db }
		} as unknown as ActionEvent;
	}

	async function liveMemberships(userId: number) {
		return db
			.select({ organizationId: organizationMember.organizationId, role: organizationMember.role })
			.from(organizationMember)
			.where(and(eq(organizationMember.userId, userId), isNull(organizationMember.deletedAt)));
	}

	async function createViaRoute(creator: Awaited<ReturnType<typeof createUser>>, slug: string) {
		await expect(
			actions.default(actionEvent(creator.session, { name: `${slug} organization`, slug }))
		).rejects.toMatchObject({ status: 303, location: '/organizations' });
		const [created] = await db
			.select({ id: organization.id })
			.from(organization)
			.where(eq(organization.slug, slug));
		return created.id;
	}

	it('makes the creator the owner of the new organization', async () => {
		const creator = await createUser();

		const organizationId = await createViaRoute(creator, 'org-new-first');

		expect(await liveMemberships(creator.id)).toEqual([{ organizationId, role: 'owner' }]);
	});

	it('lets a user who already belongs to an organization create another one', async () => {
		const creator = await createUser();
		const firstId = await createViaRoute(creator, 'org-new-a');

		const secondId = await createViaRoute(creator, 'org-new-b');

		expect(await liveMemberships(creator.id)).toEqual([
			{ organizationId: firstId, role: 'owner' },
			{ organizationId: secondId, role: 'owner' }
		]);
	});

	it('rejects an unauthenticated request and an empty name without creating anything', async () => {
		const creator = await createUser();

		expect(
			await actions.default(actionEvent(null, { name: 'x', slug: 'org-new-unauth' }))
		).toMatchObject({ status: 401 });
		expect(
			await actions.default(actionEvent(creator.session, { name: ' ', slug: 'org-new-empty' }))
		).toMatchObject({ status: 400, data: { error: '組織名を入力してください' } });
		expect(await liveMemberships(creator.id)).toEqual([]);
	});
});
