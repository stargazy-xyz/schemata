import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { eq } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import { load } from './+page.server';

type LoadEvent = Parameters<typeof load>[0];
type TestSession = { uid: string; email: string } | null;

describe('organization list route with local D1', () => {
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
		const label = `org-list-user-${sequence}`;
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

	async function createOrganization() {
		sequence += 1;
		const slug = `org-list-${sequence}`;
		const [created] = await db
			.insert(organization)
			.values({ name: `${slug} organization`, slug })
			.returning({ id: organization.id });
		return { id: created.id, slug };
	}

	function loadEvent(session: TestSession): LoadEvent {
		// load はこのイベントスタブの locals と url だけを読む。
		return {
			locals: { session, db },
			url: new URL('https://example.test/organizations')
		} as unknown as LoadEvent;
	}

	it('lists every organization the user belongs to with the role held in each', async () => {
		const member = await createUser();
		const orgA = await createOrganization();
		const orgB = await createOrganization();
		await db.insert(organizationMember).values([
			{ organizationId: orgA.id, userId: member.id, role: 'owner' },
			{ organizationId: orgB.id, userId: member.id, role: 'member' }
		]);

		const result = await load(loadEvent(member.session));

		expect(result).toMatchObject({
			organizations: [
				{ id: orgA.id, slug: orgA.slug, role: 'owner' },
				{ id: orgB.id, slug: orgB.slug, role: 'member' }
			]
		});
	});

	it('omits organizations left, deleted, or belonging only to other users', async () => {
		const member = await createUser();
		const other = await createUser();
		const kept = await createOrganization();
		const left = await createOrganization();
		const deleted = await createOrganization();
		const othersOnly = await createOrganization();
		await db.insert(organizationMember).values([
			{ organizationId: kept.id, userId: member.id, role: 'admin' },
			{ organizationId: left.id, userId: member.id, role: 'member', deletedAt: new Date() },
			{ organizationId: deleted.id, userId: member.id, role: 'member' },
			{ organizationId: othersOnly.id, userId: other.id, role: 'owner' }
		]);
		await db
			.update(organization)
			.set({ deletedAt: new Date() })
			.where(eq(organization.id, deleted.id));

		const result = await load(loadEvent(member.session));

		expect(result).toMatchObject({ organizations: [{ id: kept.id, role: 'admin' }] });
		expect(result).toHaveProperty('organizations.length', 1);
	});

	it('returns an empty list for a user without any membership', async () => {
		const loner = await createUser();

		expect(await load(loadEvent(loner.session))).toMatchObject({
			organizations: [],
			pendingInvitationCount: 0
		});
	});

	it('redirects an unauthenticated request to login and an unregistered account to signup', async () => {
		await expect(load(loadEvent(null))).rejects.toMatchObject({ status: 303 });
		await expect(
			load(loadEvent({ uid: 'unregistered-auth', email: 'unregistered@example.test' }))
		).rejects.toMatchObject({ status: 303, location: '/signup' });
	});
});
