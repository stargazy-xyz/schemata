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
	organizationMember,
	user
} from '#lib/server/db/schema.js';
import { createOrganizationRepository, deleteOrganization } from './organization';
import {
	acceptOrganizationInvitation,
	createOrganizationInvitation,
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

	async function createPendingInvitation(params: {
		organizationId: number;
		inviterId: number;
		email: string;
		role?: 'member' | 'admin';
	}) {
		const result = await createOrganizationInvitation(db, {
			organizationId: params.organizationId,
			inviter: { id: params.inviterId, role: 'owner' },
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
