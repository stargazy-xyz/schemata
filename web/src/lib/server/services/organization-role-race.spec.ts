import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { and, eq } from 'drizzle-orm';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import { actions as memberActions } from '../../../routes/organizations/[slug]/members/+page.server';

const roleChangeDuringUpdate = vi.hoisted(() => ({
	run: async (): Promise<void> => undefined
}));

// Simulates another request changing the target's role between authorization and the update.
vi.mock('#lib/server/services/organization.js', async (importOriginal) => {
	const original = await importOriginal<typeof import('./organization')>();
	return {
		...original,
		updateOrganizationMemberRole: async (
			...args: Parameters<typeof original.updateOrganizationMemberRole>
		) => {
			await roleChangeDuringUpdate.run();
			return original.updateOrganizationMemberRole(...args);
		}
	};
});

const afterTargetRead = vi.hoisted(() => ({
	run: async (): Promise<void> => undefined
}));

// Simulates another request changing the target's role right after the membership was read for authorization.
vi.mock('#lib/server/services/organization-membership.js', async (importOriginal) => {
	const original = await importOriginal<typeof import('./organization-membership')>();
	return {
		...original,
		findMembershipByUserId: async (...args: Parameters<typeof original.findMembershipByUserId>) => {
			const found = await original.findMembershipByUserId(...args);
			await afterTargetRead.run();
			return found;
		}
	};
});

describe('updateRole when the target role changes concurrently', () => {
	let dispose: (() => Promise<void>) | undefined;
	let db: DbClient;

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

	async function createVerifiedUser(label: string, role: string, organizationId: number) {
		await db.insert(authUser).values({
			id: `${label}-auth`,
			name: label,
			email: `${label}@example.test`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [createdUser] = await db
			.insert(user)
			.values({
				name: label,
				email: `${label}@example.test`,
				userType: 'corporate',
				authUserId: `${label}-auth`
			})
			.returning({ id: user.id });
		await db.insert(organizationMember).values({ organizationId, userId: createdUser.id, role });
		return createdUser.id;
	}

	it('returns 409 and keeps the new role when the target changed after authorization', async () => {
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: 'Race organization', slug: 'role-race-action' })
			.returning({ id: organization.id });
		await createVerifiedUser('race-action-owner', 'owner', createdOrganization.id);
		await createVerifiedUser('race-action-admin', 'admin', createdOrganization.id);
		const targetId = await createVerifiedUser(
			'race-action-target',
			'member',
			createdOrganization.id
		);
		roleChangeDuringUpdate.run = async () => {
			await db
				.update(organizationMember)
				.set({ role: 'owner' })
				.where(
					and(
						eq(organizationMember.userId, targetId),
						eq(organizationMember.organizationId, createdOrganization.id)
					)
				);
		};

		const formData = new FormData();
		formData.set('targetUserId', String(targetId));
		formData.set('role', 'admin');
		const result = await memberActions.updateRole({
			request: new Request('https://example.test/organizations/role-race-action/members', {
				method: 'POST',
				body: formData
			}),
			params: { slug: 'role-race-action' },
			locals: {
				session: {
					uid: 'race-action-admin-auth',
					email: 'race-action-admin@example.test',
					emailVerified: true
				},
				db
			}
		} as Parameters<typeof memberActions.updateRole>[0]);

		expect(result).toMatchObject({ status: 409 });
		const [savedTarget] = await db
			.select({ role: organizationMember.role })
			.from(organizationMember)
			.where(
				and(
					eq(organizationMember.userId, targetId),
					eq(organizationMember.organizationId, createdOrganization.id)
				)
			);
		expect(savedTarget.role).toBe('owner');
	});
	it('returns 409 and keeps the member when the target role changed before removal', async () => {
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: 'Remove race organization', slug: 'remove-race-action' })
			.returning({ id: organization.id });
		await createVerifiedUser('remove-race-owner', 'owner', createdOrganization.id);
		await createVerifiedUser('remove-race-admin', 'admin', createdOrganization.id);
		const targetId = await createVerifiedUser(
			'remove-race-target',
			'member',
			createdOrganization.id
		);
		afterTargetRead.run = async () => {
			await db
				.update(organizationMember)
				.set({ role: 'owner' })
				.where(
					and(
						eq(organizationMember.userId, targetId),
						eq(organizationMember.organizationId, createdOrganization.id)
					)
				);
			afterTargetRead.run = async () => undefined;
		};

		const formData = new FormData();
		formData.set('targetUserId', String(targetId));
		const result = await memberActions.remove({
			request: new Request('https://example.test/organizations/remove-race-action/members', {
				method: 'POST',
				body: formData
			}),
			params: { slug: 'remove-race-action' },
			locals: {
				session: {
					uid: 'remove-race-admin-auth',
					email: 'remove-race-admin@example.test',
					emailVerified: true
				},
				db
			}
		} as Parameters<typeof memberActions.remove>[0]);

		expect(result).toMatchObject({ status: 409 });
		const [membership] = await db
			.select({ role: organizationMember.role, deletedAt: organizationMember.deletedAt })
			.from(organizationMember)
			.where(eq(organizationMember.userId, targetId));
		expect(membership).toEqual({ role: 'owner', deletedAt: null });
	});
});
