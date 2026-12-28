import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, eq, isNull } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import {
	authUser,
	organization,
	organizationInvitation,
	organizationMember,
	user
} from '#lib/server/db/schema.js';
import { actions, load } from './+page.server';

// 受信者ごとの承諾・辞退の許可・拒否は services/organization-invitation.spec.ts が網羅しているため、
// ここでは DB に届く前に止まる未認証と入力検証の分岐だけを確認する。

type TestSession = { uid: string; email: string } | null;
type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.accept>[0];

const SIGNED_IN_SESSION = { uid: 'invitee-auth', email: 'invitee@example.test' };

function databaseThatMustNotBeUsed() {
	return new Proxy(
		{},
		{
			get: vi.fn(() => {
				throw new Error('the database must not be used for this request');
			})
		}
	);
}

function loadEvent(session: TestSession): LoadEvent {
	// load はこのイベントスタブの locals と url だけを読む。
	return {
		locals: { session, db: databaseThatMustNotBeUsed() },
		url: new URL('https://example.test/invitations?from=mail')
	} as unknown as LoadEvent;
}

function actionEvent(session: TestSession, form: Record<string, string>): ActionEvent {
	const formData = new FormData();
	for (const [key, value] of Object.entries(form)) formData.set(key, value);
	// アクションはこのイベントスタブの request と locals だけを読む。
	return {
		request: new Request('https://example.test/invitations', { method: 'POST', body: formData }),
		locals: { session, db: databaseThatMustNotBeUsed() }
	} as unknown as ActionEvent;
}

describe('invitation inbox route boundaries', () => {
	it('redirects an unauthenticated request to login with the return path', async () => {
		await expect(load(loadEvent(null))).rejects.toMatchObject({
			status: 303,
			location: `/login?returnTo=${encodeURIComponent('/invitations?from=mail')}`
		});
	});

	it.each(['accept', 'decline'] as const)('rejects an unauthenticated %s', async (action) => {
		const result = await actions[action](actionEvent(null, { invitationId: '1' }));

		expect(result).toMatchObject({ status: 401, data: { error: '認証が必要です' } });
	});

	it.each([
		['accept', {}],
		['accept', { invitationId: '0' }],
		['accept', { invitationId: '1.5' }],
		['decline', { invitationId: '-3' }],
		['decline', { invitationId: 'abc' }]
	] as const)('rejects %s with the invalid invitation id %o', async (action, form) => {
		const result = await actions[action](actionEvent(SIGNED_IN_SESSION, form));

		expect(result).toMatchObject({ status: 400, data: { error: '無効な招待IDです' } });
	});
});

describe('invitation inbox with several organizations on local D1', () => {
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

	async function createUser(label: string) {
		sequence += 1;
		const authUserId = `inbox-${label}-${sequence}-auth`;
		const email = `inbox-${label}-${sequence}@example.test`;
		await db.insert(authUser).values({
			id: authUserId,
			name: authUserId,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [created] = await db
			.insert(user)
			.values({ name: label, email, userType: 'corporate', authUserId })
			.returning({ id: user.id });
		return { id: created.id, email, session: { uid: authUserId, email } };
	}

	async function createOrganizationWithOwner() {
		sequence += 1;
		const slug = `inbox-org-${sequence}`;
		const [created] = await db
			.insert(organization)
			.values({ name: `${slug} organization`, slug })
			.returning({ id: organization.id });
		const owner = await createUser('owner');
		await db
			.insert(organizationMember)
			.values({ organizationId: created.id, userId: owner.id, role: 'owner' });
		return { id: created.id, owner };
	}

	async function invite(org: { id: number; owner: { id: number } }, email: string) {
		const [created] = await db
			.insert(organizationInvitation)
			.values({
				organizationId: org.id,
				email,
				role: 'member',
				invitedByUserId: org.owner.id,
				expiresAt: new Date(Date.now() + 60 * 60 * 1000)
			})
			.returning({ id: organizationInvitation.id });
		return created.id;
	}

	function dbLoadEvent(session: TestSession): LoadEvent {
		return {
			locals: { session, db },
			url: new URL('https://example.test/invitations')
		} as unknown as LoadEvent;
	}

	function dbActionEvent(session: TestSession, form: Record<string, string>): ActionEvent {
		const formData = new FormData();
		for (const [key, value] of Object.entries(form)) formData.set(key, value);
		return {
			request: new Request('https://example.test/invitations', { method: 'POST', body: formData }),
			locals: { session, db }
		} as unknown as ActionEvent;
	}

	async function liveOrganizationIds(userId: number) {
		const rows = await db
			.select({ organizationId: organizationMember.organizationId })
			.from(organizationMember)
			.where(and(eq(organizationMember.userId, userId), isNull(organizationMember.deletedAt)));
		return rows.map((row) => row.organizationId).sort((a, b) => a - b);
	}

	it('flags only the invitations of organizations the user already belongs to', async () => {
		const invitee = await createUser('invitee');
		const joined = await createOrganizationWithOwner();
		const fresh = await createOrganizationWithOwner();
		await db
			.insert(organizationMember)
			.values({ organizationId: joined.id, userId: invitee.id, role: 'member' });
		await invite(joined, invitee.email);
		await invite(fresh, invitee.email);

		const result = (await load(dbLoadEvent(invitee.session))) as {
			invitations: { alreadyMember: boolean }[];
		};

		expect(result).not.toHaveProperty('affiliated');
		expect(result.invitations).toHaveLength(2);
		expect(result.invitations).toEqual([
			expect.objectContaining({ alreadyMember: true }),
			expect.objectContaining({ alreadyMember: false })
		]);
	});

	it('lets a member of one organization accept an invitation to another and keeps both', async () => {
		const invitee = await createUser('multi');
		const first = await createOrganizationWithOwner();
		const second = await createOrganizationWithOwner();
		await db
			.insert(organizationMember)
			.values({ organizationId: first.id, userId: invitee.id, role: 'member' });
		const invitationId = await invite(second, invitee.email);

		await expect(
			actions.accept(dbActionEvent(invitee.session, { invitationId: String(invitationId) }))
		).rejects.toMatchObject({ status: 303, location: '/organizations' });

		expect(await liveOrganizationIds(invitee.id)).toEqual(
			[first.id, second.id].sort((a, b) => a - b)
		);
	});

	it('rejects accepting an invitation to an organization the user already belongs to', async () => {
		const invitee = await createUser('dup');
		const org = await createOrganizationWithOwner();
		await db
			.insert(organizationMember)
			.values({ organizationId: org.id, userId: invitee.id, role: 'member' });
		const invitationId = await invite(org, invitee.email);

		const result = await actions.accept(
			dbActionEvent(invitee.session, { invitationId: String(invitationId) })
		);

		expect(result).toMatchObject({
			status: 409,
			data: { error: '既にこの組織に所属しているため、招待を承諾できません' }
		});
		expect(await liveOrganizationIds(invitee.id)).toEqual([org.id]);
	});
});
