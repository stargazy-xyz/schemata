import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import {
	authUser,
	organization,
	organizationInvitation,
	organizationInvitationAttempt,
	organizationMember,
	user
} from '#lib/server/db/schema.js';
import { createOrganizationRepository, deleteOrganization } from './organization';
import {
	acceptOrganizationInvitation,
	createOrganizationInvitation,
	INVITATION_ATTEMPT_LIMIT,
	INVITATION_ATTEMPT_WINDOW_MS,
	INVITATION_LIFETIME_MS
} from './organization-invitation';
import {
	actions as organizationInvitationActions,
	load as organizationInvitationLoad
} from '../../../routes/organizations/[slug]/invitations/+page.server';
import {
	actions as invitationActions,
	load as invitationLoad
} from '../../../routes/invitations/+page.server';

type Session = { uid: string; email: string; emailVerified: boolean };

const mocks = vi.hoisted(() => ({ workerEnvironment: {} as Record<string, unknown> }));

vi.mock('#lib/server/runtime-environment.js', () => ({
	getRuntimeEnvironment: () => mocks.workerEnvironment,
	getDatabaseBinding: () => mocks.workerEnvironment.DB
}));

describe('organization invitations with local D1', () => {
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

	async function createOrganization() {
		const slug = nextLabel('invite-org');
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: `${slug} organization`, slug })
			.returning({ id: organization.id, slug: organization.slug });
		return createdOrganization;
	}

	async function addMembership(
		userId: number,
		organizationId: number,
		role: 'owner' | 'admin' | 'member'
	) {
		await db.insert(organizationMember).values({ organizationId, userId, role });
	}

	async function liveMemberships(userId: number) {
		const rows = await db
			.select({ organizationId: organizationMember.organizationId, role: organizationMember.role })
			.from(organizationMember)
			.where(and(eq(organizationMember.userId, userId), isNull(organizationMember.deletedAt)))
			.orderBy(asc(organizationMember.organizationId));
		return rows;
	}

	async function createUser(params: {
		role?: 'owner' | 'admin' | 'member';
		organizationId?: number | null;
		emailVerified?: boolean;
	}) {
		const label = nextLabel('invite-user');
		const authUserId = `${label}-auth`;
		const email = `${label}@example.test`;
		await db.insert(authUser).values({
			id: authUserId,
			name: label,
			email,
			emailVerified: params.emailVerified ?? true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [createdUser] = await db
			.insert(user)
			.values({
				name: label,
				email,
				userType: params.organizationId ? 'corporate' : 'personal',
				authUserId
			})
			.returning({ id: user.id });
		if (params.organizationId) {
			await addMembership(createdUser.id, params.organizationId, params.role ?? 'member');
		}
		const session: Session = { uid: authUserId, email, emailVerified: true };
		return { id: createdUser.id, email, session };
	}

	async function createOrganizationWithManagers() {
		const createdOrganization = await createOrganization();
		const owner = await createUser({ role: 'owner', organizationId: createdOrganization.id });
		const admin = await createUser({ role: 'admin', organizationId: createdOrganization.id });
		const member = await createUser({ role: 'member', organizationId: createdOrganization.id });
		return { organization: createdOrganization, owner, admin, member };
	}

	function organizationInvitationEvent(params: {
		slug: string;
		session: Session | null;
		form?: Record<string, string>;
	}) {
		const formData = new FormData();
		for (const [key, value] of Object.entries(params.form ?? {})) formData.set(key, value);
		// The actions and load only read request, params, locals, and url from this stub.
		return {
			request: new Request(`https://example.test/organizations/${params.slug}/invitations`, {
				method: 'POST',
				body: formData
			}),
			params: { slug: params.slug },
			url: new URL(`https://example.test/organizations/${params.slug}/invitations`),
			locals: { session: params.session, db }
		} as unknown as Parameters<typeof organizationInvitationActions.create>[0] &
			Parameters<typeof organizationInvitationLoad>[0];
	}

	function invitationEvent(params: { session: Session | null; form?: Record<string, string> }) {
		const formData = new FormData();
		for (const [key, value] of Object.entries(params.form ?? {})) formData.set(key, value);
		// The actions and load only read request, locals, and url from this stub.
		return {
			request: new Request('https://example.test/invitations', {
				method: 'POST',
				body: formData
			}),
			params: {},
			url: new URL('https://example.test/invitations'),
			locals: { session: params.session, db }
		} as unknown as Parameters<typeof invitationActions.accept>[0] &
			Parameters<typeof invitationLoad>[0];
	}

	async function invite(params: { slug: string; inviter: Session; email: string; role?: string }) {
		return organizationInvitationActions.create(
			organizationInvitationEvent({
				slug: params.slug,
				session: params.inviter,
				form: { email: params.email, role: params.role ?? 'member' }
			})
		);
	}

	async function pendingInvitationsFor(organizationId: number, email: string) {
		return db
			.select()
			.from(organizationInvitation)
			.where(
				and(
					eq(organizationInvitation.organizationId, organizationId),
					eq(organizationInvitation.email, email),
					eq(organizationInvitation.status, 'pending')
				)
			);
	}

	async function readInvitationStatus(invitationId: number) {
		const [savedInvitation] = await db
			.select({ status: organizationInvitation.status })
			.from(organizationInvitation)
			.where(eq(organizationInvitation.id, invitationId));
		return savedInvitation?.status;
	}

	async function readAuthUserId(userId: number) {
		const [savedUser] = await db
			.select({ authUserId: user.authUserId })
			.from(user)
			.where(eq(user.id, userId));
		if (!savedUser?.authUserId) throw new Error('fixture user has no sign-in identity');
		return savedUser.authUserId;
	}

	async function createPendingInvitation(params: {
		organizationId: number;
		inviterId: number;
		email: string;
		role?: 'member' | 'admin';
	}) {
		const result = await createOrganizationInvitation(db, {
			organizationId: params.organizationId,
			inviter: {
				id: params.inviterId,
				authUserId: await readAuthUserId(params.inviterId),
				role: 'owner'
			},
			email: params.email,
			role: params.role ?? 'member',
			now: new Date()
		});
		if (!result.ok) throw new Error(`invitation fixture failed: ${result.reason}`);
		return result.invitationId;
	}

	describe('creating an invitation', () => {
		it('lets an owner invite an unaffiliated user as a member with a normalized email', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: `  ${invitee.email.toUpperCase()} `
			});

			expect(result).toMatchObject({ success: true, emailSent: false });
			const [pending] = await pendingInvitationsFor(fixture.organization.id, invitee.email);
			expect(pending).toMatchObject({ role: 'member', invitedByUserId: fixture.owner.id });
			expect(pending.expiresAt.getTime() - pending.createdAt.getTime()).toBeGreaterThanOrEqual(
				INVITATION_LIFETIME_MS - 60_000
			);
			expect(await liveMemberships(invitee.id)).toEqual([]);
		});

		it('lets an owner invite a user as an admin', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: invitee.email,
				role: 'admin'
			});

			expect(result).toMatchObject({ success: true });
			const [pending] = await pendingInvitationsFor(fixture.organization.id, invitee.email);
			expect(pending.role).toBe('admin');
		});

		it('lets an admin invite a member and rejects an admin inviting an admin', async () => {
			const fixture = await createOrganizationWithManagers();
			const memberInvitee = await createUser({});
			const adminInvitee = await createUser({});

			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: fixture.admin.session,
					email: memberInvitee.email
				})
			).toMatchObject({ success: true });
			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: fixture.admin.session,
					email: adminInvitee.email,
					role: 'admin'
				})
			).toMatchObject({ status: 403 });
			expect(await pendingInvitationsFor(fixture.organization.id, adminInvitee.email)).toHaveLength(
				0
			);
		});

		it.each(['owner', 'unknown'])('rejects inviting with the %s role', async (role) => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: invitee.email,
				role
			});

			expect(result).toMatchObject({ status: role === 'owner' ? 403 : 400 });
			expect(await pendingInvitationsFor(fixture.organization.id, invitee.email)).toHaveLength(0);
		});

		it('rejects a member and an outsider creating invitations', async () => {
			const fixture = await createOrganizationWithManagers();
			const outsider = await createOrganizationWithManagers();
			const invitee = await createUser({});

			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: fixture.member.session,
					email: invitee.email
				})
			).toMatchObject({ status: 403 });
			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: outsider.owner.session,
					email: invitee.email
				})
			).toMatchObject({ status: 403 });
			expect(await pendingInvitationsFor(fixture.organization.id, invitee.email)).toHaveLength(0);
		});

		it('rejects an unauthenticated request', async () => {
			const fixture = await createOrganizationWithManagers();

			const result = await organizationInvitationActions.create(
				organizationInvitationEvent({
					slug: fixture.organization.slug,
					session: null,
					form: { email: 'someone@example.test', role: 'member' }
				})
			);

			expect(result).toMatchObject({ status: 401 });
		});

		it('rejects an unregistered email, an unverified user, and a member of the organization', async () => {
			const fixture = await createOrganizationWithManagers();
			const unverifiedUser = await createUser({ emailVerified: false });

			for (const email of [
				'unregistered@example.test',
				unverifiedUser.email,
				fixture.member.email
			]) {
				const result = await invite({
					slug: fixture.organization.slug,
					inviter: fixture.owner.session,
					email
				});
				expect(result).toMatchObject({ status: expect.any(Number) });
				expect(await pendingInvitationsFor(fixture.organization.id, email)).toHaveLength(0);
			}
		});

		it('rejects a second pending invitation for the same email', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});

			await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: invitee.email
			});
			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.admin.session,
				email: invitee.email
			});

			expect(result).toMatchObject({ status: 409 });
			expect(await pendingInvitationsFor(fixture.organization.id, invitee.email)).toHaveLength(1);
		});

		it('lets a member of another organization be invited', async () => {
			const fixture = await createOrganizationWithManagers();
			const otherOrganization = await createOrganizationWithManagers();

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: otherOrganization.member.email
			});

			expect(result).toMatchObject({ success: true });
			expect(
				await pendingInvitationsFor(fixture.organization.id, otherOrganization.member.email)
			).toHaveLength(1);
		});

		it('lets an expired invitation be sent again', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const expiredInvitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			await db
				.update(organizationInvitation)
				.set({ expiresAt: new Date(Date.now() - 1000) })
				.where(eq(organizationInvitation.id, expiredInvitationId));

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: invitee.email
			});

			expect(result).toMatchObject({ success: true });
			expect(await readInvitationStatus(expiredInvitationId)).toBe('expired');
			expect(await pendingInvitationsFor(fixture.organization.id, invitee.email)).toHaveLength(1);
		});
	});

	describe('limiting invitation attempts', () => {
		const limitMessage =
			'招待とメンバー追加は、失敗したものも含めて、組織ごと・利用者ごとに直近24時間で合わせて20回までです。時間をおいてからやり直してください';

		type Fixture = Awaited<ReturnType<typeof createOrganizationWithManagers>>;

		async function seedAttempts(params: {
			organizationId: number;
			count: number;
			inviterAuthUserId?: string;
			createdAt?: Date;
		}) {
			for (let index = 0; index < params.count; index += 1) {
				await db.insert(organizationInvitationAttempt).values({
					organizationId: params.organizationId,
					inviterAuthUserId: params.inviterAuthUserId ?? nextLabel('other-inviter'),
					createdAt: params.createdAt ?? new Date()
				});
			}
		}

		async function readAttempts(organizationId: number) {
			return db
				.select()
				.from(organizationInvitationAttempt)
				.where(eq(organizationInvitationAttempt.organizationId, organizationId));
		}

		function createAt(fixture: Fixture, email: string, now = new Date()) {
			return createOrganizationInvitation(db, {
				organizationId: fixture.organization.id,
				inviter: { id: fixture.owner.id, authUserId: fixture.owner.session.uid, role: 'owner' },
				email,
				role: 'member',
				now
			});
		}

		it('allows 20 attempts per organization and rejects the next one with a message', async () => {
			const fixture = await createOrganizationWithManagers();
			await seedAttempts({
				organizationId: fixture.organization.id,
				count: INVITATION_ATTEMPT_LIMIT - 1
			});
			const lastInvitee = await createUser({});
			const rejectedInvitee = await createUser({});

			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: fixture.owner.session,
					email: lastInvitee.email
				})
			).toMatchObject({ success: true });
			expect(
				await invite({
					slug: fixture.organization.slug,
					inviter: fixture.admin.session,
					email: rejectedInvitee.email
				})
			).toMatchObject({ status: 429, data: { error: limitMessage } });
			expect(
				await pendingInvitationsFor(fixture.organization.id, rejectedInvitee.email)
			).toHaveLength(0);
			expect(await readAttempts(fixture.organization.id)).toHaveLength(INVITATION_ATTEMPT_LIMIT);
		});

		it.each(['unregistered', 'unverified', 'affiliated', 'duplicate', 'role-not-allowed'] as const)(
			'counts an attempt that fails as %s',
			async (failure) => {
				const fixture = await createOrganizationWithManagers();
				const invitee = await createUser({});
				if (failure === 'duplicate') await createAt(fixture, invitee.email);
				const used = (await readAttempts(fixture.organization.id)).length;
				await seedAttempts({
					organizationId: fixture.organization.id,
					count: INVITATION_ATTEMPT_LIMIT - 1 - used
				});
				const emails = {
					unregistered: 'nobody@example.test',
					unverified: (await createUser({ emailVerified: false })).email,
					affiliated: fixture.member.email,
					duplicate: invitee.email,
					'role-not-allowed': invitee.email
				};

				const failed = await invite({
					slug: fixture.organization.slug,
					inviter: fixture.admin.session,
					email: emails[failure],
					role: failure === 'role-not-allowed' ? 'admin' : 'member'
				});
				const next = await createAt(fixture, (await createUser({})).email);

				expect(failed).toMatchObject({ status: expect.any(Number) });
				expect(failed).not.toMatchObject({ status: 429 });
				expect(next).toEqual({ ok: false, reason: 'rate-limited' });
			}
		);

		it('answers the same way for every address once the limit is reached', async () => {
			const fixture = await createOrganizationWithManagers();
			await seedAttempts({
				organizationId: fixture.organization.id,
				count: INVITATION_ATTEMPT_LIMIT
			});
			const emails = [
				(await createUser({})).email,
				(await createUser({ emailVerified: false })).email,
				fixture.member.email,
				'nobody@example.test'
			];

			for (const email of emails) {
				expect(await createAt(fixture, email)).toEqual({ ok: false, reason: 'rate-limited' });
			}
		});

		it('keeps counting an invitation that was revoked and created again', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			for (let index = 0; index < INVITATION_ATTEMPT_LIMIT; index += 1) {
				const invitationId = await createPendingInvitation({
					organizationId: fixture.organization.id,
					inviterId: fixture.owner.id,
					email: invitee.email
				});
				await organizationInvitationActions.revoke(
					organizationInvitationEvent({
						slug: fixture.organization.slug,
						session: fixture.owner.session,
						form: { invitationId: String(invitationId) }
					})
				);
			}

			const result = await invite({
				slug: fixture.organization.slug,
				inviter: fixture.owner.session,
				email: invitee.email
			});

			expect(result).toMatchObject({ status: 429 });
			expect(await pendingInvitationsFor(fixture.organization.id, invitee.email)).toHaveLength(0);
		});

		it('keeps the count of a user who deletes the organization and creates another', async () => {
			const first = await createOrganizationWithManagers();
			for (let index = 0; index < INVITATION_ATTEMPT_LIMIT; index += 1) {
				await createAt(first, 'nobody@example.test');
			}
			await deleteOrganization(createOrganizationRepository(db), {
				organizationId: first.organization.id,
				requestingUserId: first.owner.id
			});
			const second = await createOrganization();
			await addMembership(first.owner.id, second.id, 'owner');

			const result = await invite({
				slug: second.slug,
				inviter: first.owner.session,
				email: (await createUser({})).email
			});

			expect(result).toMatchObject({ status: 429 });
			expect(await readAttempts(first.organization.id)).toHaveLength(INVITATION_ATTEMPT_LIMIT);
		});

		it('does not count another user in another organization', async () => {
			const fixture = await createOrganizationWithManagers();
			const other = await createOrganizationWithManagers();
			await seedAttempts({
				organizationId: other.organization.id,
				inviterAuthUserId: other.owner.session.uid,
				count: INVITATION_ATTEMPT_LIMIT
			});

			expect(await createAt(fixture, (await createUser({})).email)).toMatchObject({ ok: true });
		});

		it('stops counting an attempt after 24 hours and discards its record', async () => {
			const fixture = await createOrganizationWithManagers();
			const now = new Date();
			await seedAttempts({
				organizationId: fixture.organization.id,
				inviterAuthUserId: fixture.owner.session.uid,
				count: INVITATION_ATTEMPT_LIMIT,
				createdAt: new Date(now.getTime() - INVITATION_ATTEMPT_WINDOW_MS + 1)
			});
			const invitee = await createUser({});

			expect(await createAt(fixture, invitee.email, now)).toEqual({
				ok: false,
				reason: 'rate-limited'
			});
			expect(await createAt(fixture, invitee.email, new Date(now.getTime() + 1))).toMatchObject({
				ok: true
			});
			expect(await readAttempts(fixture.organization.id)).toHaveLength(1);
		});

		it('discards expired records of organizations that are no longer used', async () => {
			const fixture = await createOrganizationWithManagers();
			const idle = await createOrganization();
			const now = new Date();
			await seedAttempts({
				organizationId: idle.id,
				count: 2,
				createdAt: new Date(now.getTime() - INVITATION_ATTEMPT_WINDOW_MS)
			});

			await createAt(fixture, 'nobody@example.test', now);

			expect(await readAttempts(idle.id)).toHaveLength(0);
		});

		it('records only the organization, the inviting user, and the time', async () => {
			const fixture = await createOrganizationWithManagers();

			await createAt(fixture, 'nobody@example.test');

			const [attempt] = await readAttempts(fixture.organization.id);
			expect(Object.keys(attempt).sort()).toEqual([
				'createdAt',
				'id',
				'inviterAuthUserId',
				'organizationId'
			]);
		});

		it.each(['registered', 'unregistered'] as const)(
			'does not exceed the organization limit with concurrent requests for %s addresses',
			async (kind) => {
				const fixture = await createOrganizationWithManagers();
				await seedAttempts({
					organizationId: fixture.organization.id,
					count: INVITATION_ATTEMPT_LIMIT - 1
				});
				const emails = [];
				for (let index = 0; index < 5; index += 1) {
					emails.push(
						kind === 'registered'
							? (await createUser({})).email
							: `${nextLabel('nobody')}@example.test`
					);
				}

				const results = await Promise.all(emails.map((email) => createAt(fixture, email)));

				const limited = results.filter((result) => !result.ok && result.reason === 'rate-limited');
				expect(limited).toHaveLength(4);
				expect(await readAttempts(fixture.organization.id)).toHaveLength(INVITATION_ATTEMPT_LIMIT);
			}
		);

		it('does not exceed the user limit with concurrent requests across organizations', async () => {
			const first = await createOrganizationWithManagers();
			const others = [await createOrganization(), await createOrganization()];
			const organizations = [first.organization, ...others];
			await seedAttempts({
				organizationId: first.organization.id,
				inviterAuthUserId: first.owner.session.uid,
				count: INVITATION_ATTEMPT_LIMIT - 1
			});

			const results = await Promise.all(
				organizations.map((target) =>
					createAt({ ...first, organization: target }, 'nobody@example.test')
				)
			);

			const limited = results.filter((result) => !result.ok && result.reason === 'rate-limited');
			expect(limited).toHaveLength(organizations.length - 1);
		});
	});

	describe('listing and revoking invitations in the organization', () => {
		it('lists pending invitations for managers and forbids members', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});

			const page = await organizationInvitationLoad(
				organizationInvitationEvent({
					slug: fixture.organization.slug,
					session: fixture.admin.session
				})
			);
			expect(page).toMatchObject({
				canInviteAdmin: false,
				invitations: [{ email: invitee.email, role: 'member', acceptable: true }]
			});
			await expect(
				organizationInvitationLoad(
					organizationInvitationEvent({
						slug: fixture.organization.slug,
						session: fixture.member.session
					})
				)
			).rejects.toMatchObject({ status: 403 });
		});

		it('lets an admin revoke an invitation and rejects members and other organizations', async () => {
			const fixture = await createOrganizationWithManagers();
			const outsider = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			const revoke = (slug: string, session: Session) =>
				organizationInvitationActions.revoke(
					organizationInvitationEvent({
						slug,
						session,
						form: { invitationId: String(invitationId) }
					})
				);

			expect(await revoke(fixture.organization.slug, fixture.member.session)).toMatchObject({
				status: 403
			});
			expect(await revoke(outsider.organization.slug, outsider.owner.session)).toMatchObject({
				status: 404
			});
			expect(await readInvitationStatus(invitationId)).toBe('pending');
			expect(await revoke(fixture.organization.slug, fixture.admin.session)).toMatchObject({
				success: true
			});
			expect(await readInvitationStatus(invitationId)).toBe('revoked');
		});
	});

	describe('responding to an invitation', () => {
		it('lists only the signed-in user pending invitations', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const otherInvitee = await createUser({});
			await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: otherInvitee.email
			});

			const page = await invitationLoad(invitationEvent({ session: invitee.session }));

			expect(page).toMatchObject({
				invitations: [
					{
						organizationName: `${fixture.organization.slug} organization`,
						alreadyMember: false
					}
				]
			});
			expect(page).not.toHaveProperty('affiliated');
			expect(page && 'invitations' in page ? page.invitations : []).toHaveLength(1);
		});

		it('joins the organization with the invited role on acceptance', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email,
				role: 'admin'
			});

			await expect(
				invitationActions.accept(
					invitationEvent({
						session: invitee.session,
						form: { invitationId: String(invitationId) }
					})
				)
			).rejects.toMatchObject({ status: 303, location: '/organizations' });

			expect(await liveMemberships(invitee.id)).toEqual([
				{ organizationId: fixture.organization.id, role: 'admin' }
			]);
			expect(await readInvitationStatus(invitationId)).toBe('accepted');
		});

		it('rejects accepting or declining an invitation addressed to someone else', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const intruder = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			const form = { invitationId: String(invitationId) };

			expect(
				await invitationActions.accept(invitationEvent({ session: intruder.session, form }))
			).toMatchObject({ status: 404 });
			expect(
				await invitationActions.decline(invitationEvent({ session: intruder.session, form }))
			).toMatchObject({ status: 404 });
			expect(await liveMemberships(intruder.id)).toEqual([]);
			expect(await readInvitationStatus(invitationId)).toBe('pending');
		});

		it('rejects accepting an expired or revoked invitation', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const expiredInvitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			await db
				.update(organizationInvitation)
				.set({ expiresAt: new Date(Date.now() - 1000) })
				.where(eq(organizationInvitation.id, expiredInvitationId));
			const otherOrganization = await createOrganizationWithManagers();
			const revokedInvitationId = await createPendingInvitation({
				organizationId: otherOrganization.organization.id,
				inviterId: otherOrganization.owner.id,
				email: invitee.email
			});
			await db
				.update(organizationInvitation)
				.set({ status: 'revoked' })
				.where(eq(organizationInvitation.id, revokedInvitationId));

			for (const invitationId of [expiredInvitationId, revokedInvitationId]) {
				expect(
					await invitationActions.accept(
						invitationEvent({
							session: invitee.session,
							form: { invitationId: String(invitationId) }
						})
					)
				).toMatchObject({ status: 404 });
			}
			expect(await liveMemberships(invitee.id)).toEqual([]);
		});

		it('lets a user accept invitations from two organizations and keep both memberships', async () => {
			const firstOrganization = await createOrganizationWithManagers();
			const secondOrganization = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const firstInvitationId = await createPendingInvitation({
				organizationId: firstOrganization.organization.id,
				inviterId: firstOrganization.owner.id,
				email: invitee.email
			});
			const secondInvitationId = await createPendingInvitation({
				organizationId: secondOrganization.organization.id,
				inviterId: secondOrganization.owner.id,
				email: invitee.email,
				role: 'admin'
			});

			expect(
				await acceptOrganizationInvitation(db, {
					authUserId: invitee.session.uid,
					invitationId: firstInvitationId,
					now: new Date()
				})
			).toMatchObject({ ok: true });
			await expect(
				invitationActions.accept(
					invitationEvent({
						session: invitee.session,
						form: { invitationId: String(secondInvitationId) }
					})
				)
			).rejects.toMatchObject({ status: 303, location: '/organizations' });

			expect(await liveMemberships(invitee.id)).toEqual([
				{ organizationId: firstOrganization.organization.id, role: 'member' },
				{ organizationId: secondOrganization.organization.id, role: 'admin' }
			]);
			expect(await readInvitationStatus(firstInvitationId)).toBe('accepted');
			expect(await readInvitationStatus(secondInvitationId)).toBe('accepted');
		});

		it('lets a member of organization A be invited to organization B and accept it', async () => {
			const organizationA = await createOrganizationWithManagers();
			const organizationB = await createOrganizationWithManagers();

			expect(
				await invite({
					slug: organizationB.organization.slug,
					inviter: organizationB.owner.session,
					email: organizationA.member.email
				})
			).toMatchObject({ success: true });
			const [pending] = await pendingInvitationsFor(
				organizationB.organization.id,
				organizationA.member.email
			);
			const page = await invitationLoad(invitationEvent({ session: organizationA.member.session }));
			expect(page).toMatchObject({ invitations: [{ id: pending.id, alreadyMember: false }] });

			await expect(
				invitationActions.accept(
					invitationEvent({
						session: organizationA.member.session,
						form: { invitationId: String(pending.id) }
					})
				)
			).rejects.toMatchObject({ status: 303 });

			expect(await liveMemberships(organizationA.member.id)).toEqual([
				{ organizationId: organizationA.organization.id, role: 'member' },
				{ organizationId: organizationB.organization.id, role: 'member' }
			]);
		});

		it('rejects accepting an invitation to an organization the user already belongs to', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});
			// The membership appears after the invitation was issued, e.g. through another path.
			await addMembership(invitee.id, fixture.organization.id, 'member');

			const page = await invitationLoad(invitationEvent({ session: invitee.session }));
			expect(page).toMatchObject({ invitations: [{ id: invitationId, alreadyMember: true }] });
			expect(
				await invitationActions.accept(
					invitationEvent({
						session: invitee.session,
						form: { invitationId: String(invitationId) }
					})
				)
			).toMatchObject({ status: 409 });
			expect(
				await acceptOrganizationInvitation(db, {
					authUserId: invitee.session.uid,
					invitationId,
					now: new Date()
				})
			).toEqual({ ok: false, reason: 'already-affiliated' });
			expect(await liveMemberships(invitee.id)).toEqual([
				{ organizationId: fixture.organization.id, role: 'member' }
			]);
			expect(await readInvitationStatus(invitationId)).toBe('pending');
		});

		it('rejects an invitation whose inviter lost the authority to send it', async () => {
			const fixture = await createOrganizationWithManagers();
			const remainingOwner = await createUser({
				role: 'owner',
				organizationId: fixture.organization.id
			});
			const adminInvitee = await createUser({});
			const memberInvitee = await createUser({});
			const adminInvitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: adminInvitee.email,
				role: 'admin'
			});
			const memberInvitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.admin.id,
				email: memberInvitee.email
			});
			await db
				.update(organizationMember)
				.set({ role: 'admin' })
				.where(eq(organizationMember.userId, fixture.owner.id));
			await db.update(user).set({ deletedAt: new Date() }).where(eq(user.id, fixture.admin.id));

			for (const [invitee, invitationId] of [
				[adminInvitee, adminInvitationId],
				[memberInvitee, memberInvitationId]
			] as const) {
				const page = await invitationLoad(invitationEvent({ session: invitee.session }));
				expect(page && 'invitations' in page ? page.invitations : []).toHaveLength(0);
				expect(
					await invitationActions.accept(
						invitationEvent({
							session: invitee.session,
							form: { invitationId: String(invitationId) }
						})
					)
				).toMatchObject({ status: 404 });
				expect(await liveMemberships(invitee.id)).toEqual([]);
			}
			const managerPage = await organizationInvitationLoad(
				organizationInvitationEvent({
					slug: fixture.organization.slug,
					session: remainingOwner.session
				})
			);
			expect(managerPage).toMatchObject({
				invitations: [
					{ email: adminInvitee.email, acceptable: false },
					{ email: memberInvitee.email, acceptable: false }
				]
			});
		});

		it('lets the invitee decline an invitation', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});

			const result = await invitationActions.decline(
				invitationEvent({ session: invitee.session, form: { invitationId: String(invitationId) } })
			);

			expect(result).toMatchObject({ success: true });
			expect(await readInvitationStatus(invitationId)).toBe('declined');
			expect(await liveMemberships(invitee.id)).toEqual([]);
		});

		it('revokes pending invitations when the organization is deleted', async () => {
			const fixture = await createOrganizationWithManagers();
			const invitee = await createUser({});
			const invitationId = await createPendingInvitation({
				organizationId: fixture.organization.id,
				inviterId: fixture.owner.id,
				email: invitee.email
			});

			await deleteOrganization(createOrganizationRepository(db), {
				organizationId: fixture.organization.id,
				requestingUserId: fixture.owner.id
			});

			expect(await readInvitationStatus(invitationId)).toBe('revoked');
			expect(
				await acceptOrganizationInvitation(db, {
					authUserId: invitee.session.uid,
					invitationId,
					now: new Date()
				})
			).toMatchObject({ ok: false });
			expect(await liveMemberships(invitee.id)).toEqual([]);
		});
	});
});
