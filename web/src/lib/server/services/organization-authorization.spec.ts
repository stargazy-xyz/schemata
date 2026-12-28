import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, eq, isNull } from 'drizzle-orm';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import {
	addOrganizationAdmin,
	createOrganizationRepository,
	updateOrganizationMemberRole
} from './organization';
import { createOrganizationForOwner } from './organization-creation';
import {
	load as memberLoad,
	actions as memberActions
} from '../../../routes/organizations/[slug]/members/+page.server';
import { actions as newOrganizationActions } from '../../../routes/organizations/new/+page.server';

describe('organization role and affiliation authorization with local D1', () => {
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

	async function createOrganization(label: string) {
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: `${label} organization`, slug: label })
			.returning({ id: organization.id, slug: organization.slug });
		return createdOrganization;
	}

	async function createVerifiedUser(params: {
		label: string;
		role: 'owner' | 'admin' | 'member';
		organizationId: number | null;
	}) {
		const authUserId = `${params.label}-auth`;
		const email = `${params.label}@example.test`;
		await db.insert(authUser).values({
			id: authUserId,
			name: params.label,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [createdUser] = await db
			.insert(user)
			.values({
				name: params.label,
				email,
				userType: 'corporate',
				authUserId
			})
			.returning({ id: user.id });
		if (params.organizationId !== null) {
			await addMembership(createdUser.id, params.organizationId, params.role);
		}
		return {
			id: createdUser.id,
			email,
			session: { uid: authUserId, email, emailVerified: true }
		};
	}

	async function addMembership(userId: number, organizationId: number, role: string) {
		await db.insert(organizationMember).values({ organizationId, userId, role });
	}

	/** Role of the user's live membership in the organization, or undefined when there is none. */
	async function readRole(userId: number, organizationId: number) {
		const [membership] = await db
			.select({ role: organizationMember.role })
			.from(organizationMember)
			.where(
				and(
					eq(organizationMember.userId, userId),
					eq(organizationMember.organizationId, organizationId),
					isNull(organizationMember.deletedAt)
				)
			);
		return membership?.role;
	}

	async function setRole(userId: number, organizationId: number, role: string) {
		await db
			.update(organizationMember)
			.set({ role })
			.where(
				and(
					eq(organizationMember.userId, userId),
					eq(organizationMember.organizationId, organizationId),
					isNull(organizationMember.deletedAt)
				)
			);
	}

	/** Every live membership of the user as [organizationId, role] pairs. */
	async function listMemberships(userId: number) {
		const rows = await db
			.select({ organizationId: organizationMember.organizationId, role: organizationMember.role })
			.from(organizationMember)
			.where(and(eq(organizationMember.userId, userId), isNull(organizationMember.deletedAt)));
		return rows.sort((a, b) => a.organizationId - b.organizationId);
	}

	function removeRequest(params: {
		slug: string;
		session: { uid: string; email: string; emailVerified: boolean };
		targetUserId: number;
	}) {
		const formData = new FormData();
		formData.set('targetUserId', String(params.targetUserId));
		return memberActions.remove({
			request: new Request(`https://example.test/organizations/${params.slug}/members`, {
				method: 'POST',
				body: formData
			}),
			params: { slug: params.slug },
			locals: { session: params.session, db }
		} as Parameters<typeof memberActions.remove>[0]);
	}

	function updateRoleRequest(params: {
		slug: string;
		session: { uid: string; email: string; emailVerified: boolean };
		targetUserId: number;
		role: string;
	}) {
		const formData = new FormData();
		formData.set('targetUserId', String(params.targetUserId));
		formData.set('role', params.role);
		return memberActions.updateRole({
			request: new Request(`https://example.test/organizations/${params.slug}/members`, {
				method: 'POST',
				body: formData
			}),
			params: { slug: params.slug },
			locals: { session: params.session, db }
		} as Parameters<typeof memberActions.updateRole>[0]);
	}

	function createOrganizationRequest(session: {
		uid: string;
		email: string;
		emailVerified: boolean;
	}) {
		const label = nextLabel('created');
		const formData = new FormData();
		formData.set('name', `${label} organization`);
		formData.set('slug', label);
		return newOrganizationActions.default({
			request: new Request('https://example.test/organizations/new', {
				method: 'POST',
				body: formData
			}),
			locals: { session, db }
		} as Parameters<typeof newOrganizationActions.default>[0]);
	}

	describe('owner self-demotion', () => {
		it('rejects demoting the last owner of an organization', async () => {
			const createdOrganization = await createOrganization(nextLabel('last-owner'));
			const owner = await createVerifiedUser({
				label: nextLabel('sole-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});

			const result = await updateRoleRequest({
				slug: createdOrganization.slug,
				session: owner.session,
				targetUserId: owner.id,
				role: 'member'
			});

			expect(result).toMatchObject({ status: 403 });
			expect(await readRole(owner.id, createdOrganization.id)).toBe('owner');
		});

		it('lets an owner step down when another owner remains', async () => {
			const createdOrganization = await createOrganization(nextLabel('co-owned'));
			const steppingDownOwner = await createVerifiedUser({
				label: nextLabel('stepping-down-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			await createVerifiedUser({
				label: nextLabel('remaining-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});

			const result = await updateRoleRequest({
				slug: createdOrganization.slug,
				session: steppingDownOwner.session,
				targetUserId: steppingDownOwner.id,
				role: 'admin'
			});

			expect(result).toMatchObject({ success: true });
			expect(await readRole(steppingDownOwner.id, createdOrganization.id)).toBe('admin');
		});

		it('keeps the last owner when the remaining owner was demoted after the request was checked', async () => {
			const createdOrganization = await createOrganization(nextLabel('owner-race'));
			const owner = await createVerifiedUser({
				label: nextLabel('race-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});

			const updated = await updateOrganizationMemberRole(db, {
				organizationId: createdOrganization.id,
				userId: owner.id,
				role: 'member',
				expectedAuthUserId: null,
				expectedCurrentRole: 'owner'
			});

			expect(updated).toBe(false);
			expect(await readRole(owner.id, createdOrganization.id)).toBe('owner');
		});

		it('does not change a role that changed after the request was authorized', async () => {
			const createdOrganization = await createOrganization(nextLabel('role-race'));
			await createVerifiedUser({
				label: nextLabel('role-race-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			const target = await createVerifiedUser({
				label: nextLabel('role-race-target'),
				role: 'member',
				organizationId: createdOrganization.id
			});
			await setRole(target.id, createdOrganization.id, 'owner');

			const updated = await updateOrganizationMemberRole(db, {
				organizationId: createdOrganization.id,
				userId: target.id,
				role: 'admin',
				expectedAuthUserId: target.session.uid,
				expectedCurrentRole: 'member'
			});

			expect(updated).toBe(false);
			expect(await readRole(target.id, createdOrganization.id)).toBe('owner');
		});

		it('lets an admin change a member role and rejects a member changing roles', async () => {
			const createdOrganization = await createOrganization(nextLabel('admin-changes'));
			const admin = await createVerifiedUser({
				label: nextLabel('role-admin'),
				role: 'admin',
				organizationId: createdOrganization.id
			});
			const member = await createVerifiedUser({
				label: nextLabel('role-member'),
				role: 'member',
				organizationId: createdOrganization.id
			});
			const otherMember = await createVerifiedUser({
				label: nextLabel('role-other-member'),
				role: 'member',
				organizationId: createdOrganization.id
			});

			expect(
				await updateRoleRequest({
					slug: createdOrganization.slug,
					session: admin.session,
					targetUserId: member.id,
					role: 'admin'
				})
			).toMatchObject({ success: true });
			expect(
				await updateRoleRequest({
					slug: createdOrganization.slug,
					session: otherMember.session,
					targetUserId: otherMember.id,
					role: 'admin'
				})
			).toMatchObject({ status: 403 });
			expect(await readRole(otherMember.id, createdOrganization.id)).toBe('member');
		});
	});

	describe('owner changing another owner', () => {
		it('rejects an owner demoting another owner', async () => {
			const createdOrganization = await createOrganization(nextLabel('owner-pair'));
			const requestingOwner = await createVerifiedUser({
				label: nextLabel('requesting-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			const otherOwner = await createVerifiedUser({
				label: nextLabel('other-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});

			const result = await updateRoleRequest({
				slug: createdOrganization.slug,
				session: requestingOwner.session,
				targetUserId: otherOwner.id,
				role: 'member'
			});

			expect(result).toMatchObject({ status: 403 });
			expect(await readRole(otherOwner.id, createdOrganization.id)).toBe('owner');
		});

		it('rejects an owner demoting another owner through addAdmin', async () => {
			const createdOrganization = await createOrganization(nextLabel('owner-pair-add-admin'));
			const requestingOwner = await createVerifiedUser({
				label: nextLabel('add-admin-requesting-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			const otherOwner = await createVerifiedUser({
				label: nextLabel('add-admin-other-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});

			const result = await addOrganizationAdmin(createOrganizationRepository(db), {
				organizationId: createdOrganization.id,
				requestingUserId: requestingOwner.id,
				targetUserEmail: otherOwner.email
			});

			expect(result.success).toBe(false);
			expect(await readRole(otherOwner.id, createdOrganization.id)).toBe('owner');
		});
	});

	describe('addAdmin for an unaffiliated user', () => {
		it('does not move an unaffiliated user into the organization', async () => {
			const createdOrganization = await createOrganization(nextLabel('no-silent-join'));
			const owner = await createVerifiedUser({
				label: nextLabel('joining-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			const unaffiliatedUser = await createVerifiedUser({
				label: nextLabel('outsider'),
				role: 'member',
				organizationId: null
			});

			const result = await addOrganizationAdmin(createOrganizationRepository(db), {
				organizationId: createdOrganization.id,
				requestingUserId: owner.id,
				targetUserEmail: unaffiliatedUser.email
			});

			expect(result.success).toBe(false);
			expect(await listMemberships(unaffiliatedUser.id)).toEqual([]);
		});

		it('does not move a user who left the organization after the target was read', async () => {
			const createdOrganization = await createOrganization(nextLabel('left-in-between'));
			const target = await createVerifiedUser({
				label: nextLabel('leaving-member'),
				role: 'member',
				organizationId: null
			});

			const updated = await createOrganizationRepository(db).updateUserRole(
				target.id,
				'admin',
				createdOrganization.id,
				target.session.uid,
				'member'
			);

			expect(updated).toHaveLength(0);
			expect(await listMemberships(target.id)).toEqual([]);
		});
	});

	describe('addAdmin target role', () => {
		it('rejects an admin demoting the owner through addAdmin', async () => {
			const createdOrganization = await createOrganization(nextLabel('add-admin-owner'));
			const owner = await createVerifiedUser({
				label: nextLabel('protected-owner'),
				role: 'owner',
				organizationId: createdOrganization.id
			});
			const admin = await createVerifiedUser({
				label: nextLabel('demoting-admin'),
				role: 'admin',
				organizationId: createdOrganization.id
			});

			const result = await addOrganizationAdmin(createOrganizationRepository(db), {
				organizationId: createdOrganization.id,
				requestingUserId: admin.id,
				targetUserEmail: owner.email
			});

			expect(result.success).toBe(false);
			expect(await readRole(owner.id, createdOrganization.id)).toBe('owner');
		});

		it('lets an admin promote a member of the same organization', async () => {
			const createdOrganization = await createOrganization(nextLabel('add-admin-member'));
			const admin = await createVerifiedUser({
				label: nextLabel('promoting-admin'),
				role: 'admin',
				organizationId: createdOrganization.id
			});
			const member = await createVerifiedUser({
				label: nextLabel('promoted-member'),
				role: 'member',
				organizationId: createdOrganization.id
			});

			const result = await addOrganizationAdmin(createOrganizationRepository(db), {
				organizationId: createdOrganization.id,
				requestingUserId: admin.id,
				targetUserEmail: member.email
			});

			expect(result).toEqual({ success: true });
			expect(await readRole(member.id, createdOrganization.id)).toBe('admin');
		});

		it('does not demote an owner whose role changed after the target was read', async () => {
			const createdOrganization = await createOrganization(nextLabel('add-admin-race'));
			const target = await createVerifiedUser({
				label: nextLabel('promoted-in-between'),
				role: 'member',
				organizationId: createdOrganization.id
			});
			const repository = createOrganizationRepository(db);

			await setRole(target.id, createdOrganization.id, 'owner');
			const updated = await repository.updateUserRole(
				target.id,
				'admin',
				createdOrganization.id,
				target.session.uid,
				'member'
			);

			expect(updated).toHaveLength(0);
			expect(await readRole(target.id, createdOrganization.id)).toBe('owner');
		});
	});

	describe('organization creation for a user who already belongs to organizations', () => {
		it('lets a member of one organization create another and own it', async () => {
			const existingOrganization = await createOrganization(nextLabel('existing-affiliation'));
			const owner = await createVerifiedUser({
				label: nextLabel('affiliated-owner'),
				role: 'member',
				organizationId: existingOrganization.id
			});

			await expect(createOrganizationRequest(owner.session)).rejects.toMatchObject({
				status: 303,
				location: '/organizations'
			});

			const memberships = await listMemberships(owner.id);
			expect(memberships).toHaveLength(2);
			expect(memberships).toContainEqual({
				organizationId: existingOrganization.id,
				role: 'member'
			});
			expect(memberships.filter((membership) => membership.role === 'owner')).toHaveLength(1);
		});

		it('keeps the existing membership and creates nothing when the slug is already used', async () => {
			const existingOrganization = await createOrganization(nextLabel('late-affiliation'));
			const member = await createVerifiedUser({
				label: nextLabel('late-member'),
				role: 'member',
				organizationId: existingOrganization.id
			});

			const organizationId = await createOrganizationForOwner(db, {
				name: 'Not created',
				slug: existingOrganization.slug,
				userId: member.id
			});

			expect(organizationId).toBeNull();
			expect(
				await db.select().from(organization).where(eq(organization.slug, existingOrganization.slug))
			).toHaveLength(1);
			expect(await listMemberships(member.id)).toEqual([
				{ organizationId: existingOrganization.id, role: 'member' }
			]);
		});

		it('lets a user without any organization create one as its owner', async () => {
			const unaffiliatedUser = await createVerifiedUser({
				label: nextLabel('unaffiliated'),
				role: 'member',
				organizationId: null
			});

			await expect(createOrganizationRequest(unaffiliatedUser.session)).rejects.toMatchObject({
				status: 303,
				location: '/organizations'
			});
			expect(await listMemberships(unaffiliatedUser.id)).toEqual([
				{ organizationId: expect.any(Number), role: 'owner' }
			]);
		});
	});

	describe('authority is scoped to each organization', () => {
		async function twoOrganizations() {
			const orgA = await createOrganization(nextLabel('scope-a'));
			const orgB = await createOrganization(nextLabel('scope-b'));
			const ownerB = await createVerifiedUser({
				label: nextLabel('scope-owner-b'),
				role: 'owner',
				organizationId: orgB.id
			});
			const memberB = await createVerifiedUser({
				label: nextLabel('scope-member-b'),
				role: 'member',
				organizationId: orgB.id
			});
			return { orgA, orgB, ownerB, memberB };
		}

		it.each(['owner', 'admin'] as const)(
			'gives an %s of one organization no authority in another',
			async (role) => {
				const { orgA, orgB, ownerB, memberB } = await twoOrganizations();
				const outsider = await createVerifiedUser({
					label: nextLabel(`scope-${role}-a`),
					role,
					organizationId: orgA.id
				});

				expect(
					await updateRoleRequest({
						slug: orgB.slug,
						session: outsider.session,
						targetUserId: memberB.id,
						role: 'admin'
					})
				).toMatchObject({ status: 403 });
				expect(
					await removeRequest({
						slug: orgB.slug,
						session: outsider.session,
						targetUserId: memberB.id
					})
				).toMatchObject({ status: 403 });
				await expect(
					memberLoad({
						params: { slug: orgB.slug },
						locals: { session: outsider.session, db },
						url: new URL(`https://example.test/organizations/${orgB.slug}/members`)
					} as Parameters<typeof memberLoad>[0])
				).rejects.toMatchObject({ status: 403 });

				expect(await readRole(memberB.id, orgB.id)).toBe('member');
				expect(await readRole(ownerB.id, orgB.id)).toBe('owner');
			}
		);

		it('authorizes a user who belongs to two organizations by the role held in each', async () => {
			const orgA = await createOrganization(nextLabel('dual-a'));
			const orgB = await createOrganization(nextLabel('dual-b'));
			const dual = await createVerifiedUser({
				label: nextLabel('dual-user'),
				role: 'admin',
				organizationId: orgA.id
			});
			await addMembership(dual.id, orgB.id, 'member');
			const memberA = await createVerifiedUser({
				label: nextLabel('dual-member-a'),
				role: 'member',
				organizationId: orgA.id
			});
			const memberB = await createVerifiedUser({
				label: nextLabel('dual-member-b'),
				role: 'member',
				organizationId: orgB.id
			});

			expect(
				await updateRoleRequest({
					slug: orgA.slug,
					session: dual.session,
					targetUserId: memberA.id,
					role: 'admin'
				})
			).toMatchObject({ success: true });
			expect(
				await updateRoleRequest({
					slug: orgB.slug,
					session: dual.session,
					targetUserId: memberB.id,
					role: 'admin'
				})
			).toMatchObject({ status: 403 });
			expect(await readRole(memberA.id, orgA.id)).toBe('admin');
			expect(await readRole(memberB.id, orgB.id)).toBe('member');
		});

		it('keeps a user membership in another organization when removed from one', async () => {
			const orgA = await createOrganization(nextLabel('remove-a'));
			const orgB = await createOrganization(nextLabel('remove-b'));
			const ownerA = await createVerifiedUser({
				label: nextLabel('remove-owner-a'),
				role: 'owner',
				organizationId: orgA.id
			});
			const dual = await createVerifiedUser({
				label: nextLabel('remove-dual'),
				role: 'member',
				organizationId: orgA.id
			});
			await addMembership(dual.id, orgB.id, 'admin');

			const result = await removeRequest({
				slug: orgA.slug,
				session: ownerA.session,
				targetUserId: dual.id
			});

			expect(result).toMatchObject({ success: true });
			expect(await listMemberships(dual.id)).toEqual([{ organizationId: orgB.id, role: 'admin' }]);
			const [savedUser] = await db.select().from(user).where(eq(user.id, dual.id));
			expect(savedUser.deletedAt).toBeNull();
		});
	});
});
