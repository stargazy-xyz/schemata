import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, eq, isNull } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import {
	authUser,
	organization,
	organizationMember,
	project,
	user
} from '#lib/server/db/schema.js';
import { actions, load } from './+page.server';

type TestSession = { uid: string; email: string } | null;
type MemberRole = 'owner' | 'admin' | 'member';
type LoadEvent = Parameters<typeof load>[0];
type ActionEvent = Parameters<typeof actions.addAdmin>[0];

describe('organization detail routes with local D1', () => {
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

	function nextLabel(label: string) {
		sequence += 1;
		return `${label}-${sequence}`;
	}

	async function addMembership(userId: number, organizationId: number, role: MemberRole) {
		await db.insert(organizationMember).values({ organizationId, userId, role });
	}

	async function createUser(role: MemberRole, organizationId: number | null) {
		const label = nextLabel(`detail-${role}`);
		const authUserId = `${label}-auth`;
		const email = `${label}@example.test`;
		await db.insert(authUser).values({
			id: authUserId,
			name: label,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [created] = await db
			.insert(user)
			.values({
				name: label,
				email,
				userType: organizationId ? 'corporate' : 'personal',
				authUserId
			})
			.returning({ id: user.id });
		if (organizationId) await addMembership(created.id, organizationId, role);
		return { id: created.id, email, session: { uid: authUserId, email } };
	}

	async function createOrganization() {
		const slug = nextLabel('detail-org');
		const [created] = await db
			.insert(organization)
			.values({ name: `${slug} organization`, slug })
			.returning({ id: organization.id });
		const owner = await createUser('owner', created.id);
		const admin = await createUser('admin', created.id);
		const member = await createUser('member', created.id);
		return { id: created.id, owner, admin, member };
	}

	function loadEvent(session: TestSession, organizationId: string): LoadEvent {
		// load はこのイベントスタブの params、locals、url だけを読む。
		return {
			params: { id: organizationId },
			locals: { session, db },
			url: new URL(`https://example.test/organizations/${organizationId}?tab=members`)
		} as unknown as LoadEvent;
	}

	function actionEvent(
		session: TestSession,
		organizationId: string,
		form: Record<string, string> = {}
	): ActionEvent {
		const formData = new FormData();
		for (const [key, value] of Object.entries(form)) formData.set(key, value);
		// アクションはこのイベントスタブの request、params、locals だけを読む。
		return {
			request: new Request(`https://example.test/organizations/${organizationId}`, {
				method: 'POST',
				body: formData
			}),
			params: { id: organizationId },
			locals: { session, db }
		} as unknown as ActionEvent;
	}

	async function readRole(userId: number, organizationId: number) {
		const [row] = await db
			.select({ role: organizationMember.role })
			.from(organizationMember)
			.where(
				and(
					eq(organizationMember.userId, userId),
					eq(organizationMember.organizationId, organizationId),
					isNull(organizationMember.deletedAt)
				)
			);
		return row?.role;
	}

	async function isOrganizationDeleted(organizationId: number) {
		const [row] = await db
			.select({ deletedAt: organization.deletedAt })
			.from(organization)
			.where(eq(organization.id, organizationId));
		return row?.deletedAt instanceof Date;
	}

	describe('load', () => {
		it.each(['owner', 'admin', 'member'] as const)(
			'shows the organization to its %s',
			async (role) => {
				const org = await createOrganization();

				const result = await load(loadEvent(org[role].session, String(org.id)));

				expect(result).toMatchObject({
					organization: { id: org.id },
					currentUser: { id: org[role].id, role }
				});
				expect(result).toHaveProperty('members.length', 3);
			}
		);

		it('redirects the owner of another organization and an unaffiliated user', async () => {
			const org = await createOrganization();
			const otherOrg = await createOrganization();
			const unaffiliated = await createUser('member', null);

			for (const session of [otherOrg.owner.session, unaffiliated.session]) {
				await expect(load(loadEvent(session, String(org.id)))).rejects.toMatchObject({
					status: 303,
					location: '/organizations'
				});
			}
		});

		it('returns the role held in the requested organization for a user in several organizations', async () => {
			const orgA = await createOrganization();
			const orgB = await createOrganization();
			await addMembership(orgA.member.id, orgB.id, 'admin');

			expect(await load(loadEvent(orgA.member.session, String(orgA.id)))).toMatchObject({
				currentUser: { id: orgA.member.id, role: 'member' }
			});
			expect(await load(loadEvent(orgA.member.session, String(orgB.id)))).toMatchObject({
				currentUser: { id: orgA.member.id, role: 'admin' }
			});
		});

		it('redirects an unauthenticated request to login with the return path', async () => {
			const org = await createOrganization();

			await expect(load(loadEvent(null, String(org.id)))).rejects.toMatchObject({
				status: 303,
				location: `/login?returnTo=${encodeURIComponent(`/organizations/${org.id}?tab=members`)}`
			});
		});

		it('redirects a signed-in account without a registered user to signup', async () => {
			const org = await createOrganization();

			await expect(
				load(
					loadEvent(
						{ uid: 'unregistered-auth', email: 'unregistered@example.test' },
						String(org.id)
					)
				)
			).rejects.toMatchObject({ status: 303, location: '/signup' });
		});

		it('redirects a deleted organization and an invalid id to the organization list', async () => {
			const org = await createOrganization();
			await db
				.update(organization)
				.set({ deletedAt: new Date() })
				.where(eq(organization.id, org.id));

			for (const organizationId of [String(org.id), '0', 'abc']) {
				await expect(load(loadEvent(org.owner.session, organizationId))).rejects.toMatchObject({
					status: 303,
					location: '/organizations'
				});
			}
		});
	});

	describe('addAdmin', () => {
		it.each(['owner', 'admin'] as const)(
			'lets the %s promote a member of the organization',
			async (role) => {
				const org = await createOrganization();

				const result = await actions.addAdmin(
					actionEvent(org[role].session, String(org.id), { email: org.member.email })
				);

				expect(result).toEqual({ success: true });
				expect(await readRole(org.member.id, org.id)).toBe('admin');
			}
		);

		it('rejects a member promoting another member', async () => {
			const org = await createOrganization();
			const secondMember = await createUser('member', org.id);

			const result = await actions.addAdmin(
				actionEvent(org.member.session, String(org.id), { email: secondMember.email })
			);

			expect(result).toMatchObject({
				status: 400,
				data: { error: '組織管理者を追加する権限がありません' }
			});
			expect(await readRole(secondMember.id, org.id)).toBe('member');
		});

		it('rejects the owner of another organization', async () => {
			const org = await createOrganization();
			const otherOrg = await createOrganization();

			const result = await actions.addAdmin(
				actionEvent(otherOrg.owner.session, String(org.id), { email: org.member.email })
			);

			expect(result).toMatchObject({ status: 400, data: { error: '権限がありません' } });
			expect(await readRole(org.member.id, org.id)).toBe('member');
		});

		it.each(['unregistered', 'unaffiliated', 'another organization'] as const)(
			'answers a %s address the same way as any address outside the organization',
			async (kind) => {
				const org = await createOrganization();
				const otherOrg = await createOrganization();
				const unaffiliated = await createUser('member', null);
				const emails = {
					unregistered: 'nobody@example.test',
					unaffiliated: unaffiliated.email,
					'another organization': otherOrg.member.email
				};

				const result = await actions.addAdmin(
					actionEvent(org.owner.session, String(org.id), { email: emails[kind] })
				);

				expect(result).toMatchObject({
					status: 400,
					data: { error: 'この組織に該当するメンバーが見つかりません' }
				});
				expect(await readRole(otherOrg.member.id, otherOrg.id)).toBe('member');
			}
		);

		it('rejects an unauthenticated request, an invalid id, and a missing email', async () => {
			const org = await createOrganization();

			expect(
				await actions.addAdmin(actionEvent(null, String(org.id), { email: org.member.email }))
			).toMatchObject({ status: 401 });
			expect(
				await actions.addAdmin(actionEvent(org.owner.session, 'abc', { email: org.member.email }))
			).toMatchObject({ status: 400, data: { error: '無効な組織IDです' } });
			expect(
				await actions.addAdmin(actionEvent(org.owner.session, String(org.id), { email: ' ' }))
			).toMatchObject({ status: 400, data: { error: 'メールアドレスを入力してください' } });
			expect(await readRole(org.member.id, org.id)).toBe('member');
		});
	});

	describe('delete', () => {
		it('lets the owner delete the organization', async () => {
			const org = await createOrganization();

			await expect(
				actions.delete(actionEvent(org.owner.session, String(org.id)))
			).rejects.toMatchObject({ status: 303, location: '/organizations' });
			expect(await isOrganizationDeleted(org.id)).toBe(true);
		});

		it.each(['admin', 'member'] as const)(
			'rejects the %s deleting the organization',
			async (role) => {
				const org = await createOrganization();

				const result = await actions.delete(actionEvent(org[role].session, String(org.id)));

				expect(result).toMatchObject({
					status: 400,
					data: { error: '組織を削除する権限がありません' }
				});
				expect(await isOrganizationDeleted(org.id)).toBe(false);
			}
		);

		it('keeps the members and their projects when the organization is deleted', async () => {
			const org = await createOrganization();
			const otherOrg = await createOrganization();
			await addMembership(org.member.id, otherOrg.id, 'member');
			const [created] = await db
				.insert(project)
				.values({ name: 'kept project', userId: org.member.id })
				.returning({ id: project.id });

			await expect(
				actions.delete(actionEvent(org.owner.session, String(org.id)))
			).rejects.toMatchObject({ status: 303 });

			const [kept] = await db
				.select({ deletedAt: project.deletedAt })
				.from(project)
				.where(eq(project.id, created.id));
			expect(kept.deletedAt).toBeNull();
			expect(await readRole(org.member.id, org.id)).toBeUndefined();
			expect(await readRole(org.owner.id, org.id)).toBeUndefined();
			expect(await readRole(org.member.id, otherOrg.id)).toBe('member');
			const [memberUser] = await db
				.select({ deletedAt: user.deletedAt })
				.from(user)
				.where(eq(user.id, org.member.id));
			expect(memberUser.deletedAt).toBeNull();
		});

		it('rejects the owner of another organization', async () => {
			const org = await createOrganization();
			const otherOrg = await createOrganization();

			const result = await actions.delete(actionEvent(otherOrg.owner.session, String(org.id)));

			expect(result).toMatchObject({ status: 400, data: { error: '権限がありません' } });
			expect(await isOrganizationDeleted(org.id)).toBe(false);
		});

		it('rejects an unauthenticated request and an invalid id', async () => {
			const org = await createOrganization();

			expect(await actions.delete(actionEvent(null, String(org.id)))).toMatchObject({
				status: 401
			});
			expect(await actions.delete(actionEvent(org.owner.session, '-1'))).toMatchObject({
				status: 400,
				data: { error: '無効な組織IDです' }
			});
			expect(await isOrganizationDeleted(org.id)).toBe(false);
		});
	});

	describe('removed executor', () => {
		it('rejects a removed owner whose session is still valid', async () => {
			const org = await createOrganization();
			await db.update(user).set({ deletedAt: new Date() }).where(eq(user.id, org.owner.id));

			await expect(load(loadEvent(org.owner.session, String(org.id)))).rejects.toMatchObject({
				status: 303,
				location: '/signup'
			});
			expect(
				await actions.addAdmin(
					actionEvent(org.owner.session, String(org.id), { email: org.member.email })
				)
			).toMatchObject({ status: 401 });
			expect(await actions.delete(actionEvent(org.owner.session, String(org.id)))).toMatchObject({
				status: 401
			});
			expect(await readRole(org.member.id, org.id)).toBe('member');
			expect(await isOrganizationDeleted(org.id)).toBe(false);
		});
	});
});
