import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { authUser, organization, organizationMember, user } from '#lib/server/db/schema.js';
import { createOrganizationForOwner } from './organization-creation';
import { isDuplicateUserEmailError } from './unique-constraint-errors';
import { addOrganizationAdmin, createOrganizationRepository } from './organization';
import { actions } from '../../../routes/organizations/new/+page.server';
import { actions as memberActions } from '../../../routes/organizations/[slug]/members/+page.server';
import { load as organizationsLoad } from '../../../routes/organizations/+page.server';
import { load as organizationDetailLoad } from '../../../routes/organizations/[id]/+page.server';
import { actions as signupAccountActions } from '../../../routes/signup/account/+page.server';

describe('createOrganizationForOwner with local D1', () => {
	let binding: D1Database;
	let dispose: (() => Promise<void>) | undefined;
	let db: DbClient;
	let adminFixtureSequence = 0;

	async function addMembership(
		userId: number,
		organizationId: number,
		role: 'owner' | 'admin' | 'member'
	) {
		await db.insert(organizationMember).values({ organizationId, userId, role });
	}

	async function liveMemberships(userId: number, database: DbClient = db) {
		return database
			.select({ organizationId: organizationMember.organizationId, role: organizationMember.role })
			.from(organizationMember)
			.where(and(eq(organizationMember.userId, userId), isNull(organizationMember.deletedAt)))
			.orderBy(asc(organizationMember.organizationId));
	}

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

	beforeAll(async () => {
		const platform = await getPlatformProxy<{ DB: D1Database }>({
			configPath: resolve(process.cwd(), 'wrangler.jsonc'),
			persist: false,
			remoteBindings: false
		});
		binding = platform.env.DB;
		dispose = platform.dispose;
		db = createDb(binding);

		await applyLocalD1Migrations(binding);
	});

	afterAll(async () => {
		await dispose?.();
	});

	it('creates the organization and assigns its owner atomically', async () => {
		const [createdUser] = await db
			.insert(user)
			.values({ name: 'Owner', email: 'owner@example.com', userType: 'corporate' })
			.returning({ id: user.id });

		const organizationId = await createOrganizationForOwner(db, {
			name: 'New organization',
			slug: 'new-organization',
			userId: createdUser.id
		});

		if (organizationId === null) throw new Error('organization creation failed');
		expect(organizationId).toEqual(expect.any(Number));
		const [savedOrganization] = await db
			.select()
			.from(organization)
			.where(eq(organization.id, organizationId));

		expect(savedOrganization?.name).toBe('New organization');
		expect(savedOrganization?.createdAt).toBeInstanceOf(Date);
		expect(await liveMemberships(createdUser.id)).toEqual([{ organizationId, role: 'owner' }]);
	});

	it('lets a user who already belongs to an organization create another and own both', async () => {
		const [createdUser] = await db
			.insert(user)
			.values({ name: 'Multi owner', email: 'multi-owner@example.com', userType: 'corporate' })
			.returning({ id: user.id });
		const firstOrganizationId = await createOrganizationForOwner(db, {
			name: 'First owned organization',
			slug: 'first-owned-organization',
			userId: createdUser.id
		});
		const [memberOrganization] = await db
			.insert(organization)
			.values({ name: 'Joined organization', slug: 'joined-organization' })
			.returning({ id: organization.id });
		await addMembership(createdUser.id, memberOrganization.id, 'member');

		const secondOrganizationId = await createOrganizationForOwner(db, {
			name: 'Second owned organization',
			slug: 'second-owned-organization',
			userId: createdUser.id
		});

		if (firstOrganizationId === null || secondOrganizationId === null) {
			throw new Error('organization creation failed');
		}
		expect(secondOrganizationId).not.toBe(firstOrganizationId);
		expect(await liveMemberships(createdUser.id)).toEqual([
			{ organizationId: firstOrganizationId, role: 'owner' },
			{ organizationId: memberOrganization.id, role: 'member' },
			{ organizationId: secondOrganizationId, role: 'owner' }
		]);
	});

	it('rejects admin promotion of an unlinked member in D1', async () => {
		adminFixtureSequence += 1;
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: 'Admin guard organization', slug: `admin-guard-${adminFixtureSequence}` })
			.returning({ id: organization.id });
		const [guardOwner] = await db
			.insert(user)
			.values({
				name: 'Organization owner',
				email: `admin-guard-owner-${adminFixtureSequence}@example.test`,
				userType: 'corporate'
			})
			.returning({ id: user.id });
		await addMembership(guardOwner.id, createdOrganization.id, 'owner');
		const targetEmail = `admin-guard-target-${adminFixtureSequence}@example.test`;
		await db.insert(authUser).values({
			id: `admin-guard-auth-${adminFixtureSequence}`,
			name: 'Unverified OAuth user',
			email: targetEmail,
			emailVerified: false,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [target] = await db
			.insert(user)
			.values({
				name: 'Unlinked member',
				email: targetEmail,
				userType: 'corporate',
				authUserId: null
			})
			.returning({ id: user.id });
		await addMembership(target.id, createdOrganization.id, 'member');
		const owner = guardOwner;

		const result = await addOrganizationAdmin(createOrganizationRepository(db), {
			organizationId: createdOrganization.id,
			requestingUserId: owner.id,
			targetUserEmail: targetEmail
		});

		expect(result.success).toBe(false);
		const [savedTarget] = await db.select().from(user).where(eq(user.id, target.id));
		expect(savedTarget).toMatchObject({ authUserId: null });
		expect(await readRole(target.id, createdOrganization.id)).toBe('member');
	});

	it('promotes a member after a verified Better Auth ID is linked', async () => {
		adminFixtureSequence += 1;
		const [createdOrganization] = await db
			.insert(organization)
			.values({
				name: 'Verified admin organization',
				slug: `verified-admin-${adminFixtureSequence}`
			})
			.returning({ id: organization.id });
		const ownerEmail = `verified-admin-owner-${adminFixtureSequence}@example.test`;
		const targetEmail = `verified-admin-target-${adminFixtureSequence}@example.test`;
		const authUserId = `verified-admin-auth-${adminFixtureSequence}`;
		const [createdOwner] = await db
			.insert(user)
			.values({ name: 'Organization owner', email: ownerEmail, userType: 'corporate' })
			.returning({ id: user.id });
		await addMembership(createdOwner.id, createdOrganization.id, 'owner');
		await db.insert(authUser).values({
			id: authUserId,
			name: 'Verified member',
			email: targetEmail,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [target] = await db
			.insert(user)
			.values({
				name: 'Verified member',
				email: targetEmail,
				userType: 'corporate',
				authUserId
			})
			.returning({ id: user.id });
		await addMembership(target.id, createdOrganization.id, 'member');
		const owner = createdOwner;

		const result = await addOrganizationAdmin(createOrganizationRepository(db), {
			organizationId: createdOrganization.id,
			requestingUserId: owner.id,
			targetUserEmail: targetEmail
		});

		expect(result).toEqual({ success: true });
		const [savedTarget] = await db.select().from(user).where(eq(user.id, target.id));
		expect(savedTarget).toMatchObject({ authUserId });
		expect(await readRole(target.id, createdOrganization.id)).toBe('admin');
	});

	it('keeps a verification-state race from assigning admin privileges in D1', async () => {
		adminFixtureSequence += 1;
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: 'Raced admin organization', slug: `raced-admin-${adminFixtureSequence}` })
			.returning({ id: organization.id });
		const ownerEmail = `raced-admin-owner-${adminFixtureSequence}@example.test`;
		const targetEmail = `raced-admin-target-${adminFixtureSequence}@example.test`;
		const authUserId = `raced-admin-auth-${adminFixtureSequence}`;
		const [createdOwner] = await db
			.insert(user)
			.values({ name: 'Organization owner', email: ownerEmail, userType: 'corporate' })
			.returning({ id: user.id });
		await addMembership(createdOwner.id, createdOrganization.id, 'owner');
		await db.insert(authUser).values({
			id: authUserId,
			name: 'Verified member',
			email: targetEmail,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const [target] = await db
			.insert(user)
			.values({
				name: 'Verified member',
				email: targetEmail,
				userType: 'corporate',
				authUserId
			})
			.returning({ id: user.id });
		await addMembership(target.id, createdOrganization.id, 'member');
		const owner = createdOwner;
		const repository = createOrganizationRepository(db);
		const originalFindUserByEmail = repository.findUserByEmail.bind(repository);
		repository.findUserByEmail = async (email, organizationId) => {
			const targetUser = await originalFindUserByEmail(email, organizationId);
			if (!targetUser) return targetUser;
			await db.update(authUser).set({ emailVerified: false }).where(eq(authUser.id, authUserId));
			return targetUser;
		};

		const result = await addOrganizationAdmin(repository, {
			organizationId: createdOrganization.id,
			requestingUserId: owner.id,
			targetUserEmail: targetEmail
		});

		expect(result.success).toBe(false);
		const [savedTarget] = await db.select().from(user).where(eq(user.id, target.id));
		expect(savedTarget).toMatchObject({ authUserId });
		expect(await readRole(target.id, createdOrganization.id)).toBe('member');
	});

	it('preserves the requesting user when another organization owns the requested slug', async () => {
		const [existingOrganization] = await db
			.insert(organization)
			.values({ name: 'Existing organization', slug: 'existing-organization-slug' })
			.returning({ id: organization.id });
		const [otherOwner] = await db
			.insert(user)
			.values({ name: 'Other owner', email: 'other-owner@example.com', userType: 'corporate' })
			.returning({ id: user.id });
		await addMembership(otherOwner.id, existingOrganization.id, 'owner');
		const [requestingUser] = await db
			.insert(user)
			.values({
				name: 'Requesting user',
				email: 'requesting-user@example.com',
				userType: 'corporate'
			})
			.returning({ id: user.id });

		await expect(
			createOrganizationForOwner(db, {
				name: 'Conflicting organization',
				slug: 'existing-organization-slug',
				userId: requestingUser.id
			})
		).resolves.toBeNull();

		const organizations = await db
			.select()
			.from(organization)
			.where(eq(organization.slug, 'existing-organization-slug'));

		expect(organizations).toHaveLength(1);
		expect(await liveMemberships(requestingUser.id)).toEqual([]);
		expect(await liveMemberships(otherOwner.id)).toEqual([
			{ organizationId: existingOrganization.id, role: 'owner' }
		]);
	});

	it.each([
		{ label: 'nonexistent user', userId: 9999, email: null },
		{ label: 'deleted user', userId: null, email: 'deleted@example.com' }
	])('does not create an organization for a $label', async ({ userId, email }) => {
		let ownerId = userId;
		if (ownerId === null) {
			if (email === null) throw new Error('deleted user test requires an email');
			const [deletedUser] = await db
				.insert(user)
				.values({
					name: 'Deleted',
					email,
					userType: 'corporate',
					deletedAt: new Date()
				})
				.returning({ id: user.id });
			ownerId = deletedUser.id;
		}

		const organizationId = await createOrganizationForOwner(db, {
			name: 'Invalid owner organization',
			slug: `invalid-owner-${ownerId}`,
			userId: ownerId
		});

		expect(organizationId).toBeNull();
	});

	it('rejects organization creation without an authenticated session', async () => {
		const result = await actions.default({
			request: new Request('https://example.test/organizations/new', { method: 'POST' }),
			locals: { session: null, db }
		} as Parameters<typeof actions.default>[0]);

		expect(result).toMatchObject({ status: 401 });
	});

	it('normalizes Unicode email writes before D1 authorization and duplicate checks', async () => {
		const [existingOrganization] = await db
			.insert(organization)
			.values({ name: 'Unicode organization', slug: 'unicode-organization' })
			.returning({ id: organization.id });
		const [owner] = await db
			.insert(user)
			.values({
				name: 'Unicode owner',
				email: 'älice@example.test',
				userType: 'corporate'
			})
			.returning({ id: user.id });
		await addMembership(owner.id, existingOrganization.id, 'owner');
		const ownerAuthId = 'unicode-owner-auth';
		await db.insert(authUser).values({
			id: ownerAuthId,
			name: 'Unicode owner',
			email: 'älice@example.test',
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		await db.update(user).set({ authUserId: ownerAuthId }).where(eq(user.id, owner.id));
		const uppercaseSession = {
			uid: ownerAuthId,
			email: 'ÄLICE@EXAMPLE.TEST'
		};

		const organizations = await organizationsLoad({
			locals: { session: uppercaseSession, db },
			url: new URL('https://example.test/organizations')
		} as Parameters<typeof organizationsLoad>[0]);
		if (!organizations || !('organizations' in organizations)) {
			throw new Error('organization list did not return data');
		}
		expect(organizations.organizations).toHaveLength(1);

		const organizationDetails = await organizationDetailLoad({
			params: { id: String(existingOrganization.id) },
			locals: { session: uppercaseSession, db }
		} as Parameters<typeof organizationDetailLoad>[0]);
		if (!organizationDetails || !('currentUser' in organizationDetails)) {
			throw new Error('organization detail did not return data');
		}
		expect(organizationDetails.currentUser?.id).toBe(owner.id);

		const accountForm = new FormData();
		accountForm.set('name', 'Unicode account');
		accountForm.set('userType', 'personal');
		await db.insert(authUser).values({
			id: 'unicode-signup',
			name: 'Unicode account',
			email: 'Éva@EXAMPLE.TEST',
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date()
		});
		// The action only reads request, locals, and cookies from this event stub.
		const accountResult = signupAccountActions.default({
			request: new Request('https://example.test/signup/account', {
				method: 'POST',
				body: accountForm
			}),
			locals: {
				session: { uid: 'unicode-signup', email: 'Éva@EXAMPLE.TEST', emailVerified: true },
				db
			},
			cookies: {
				get: () => undefined,
				delete: () => undefined
			}
		} as unknown as Parameters<typeof signupAccountActions.default>[0]);
		await expect(accountResult).rejects.toMatchObject({ status: 303 });
		const [createdAccount] = await db.select().from(user).where(eq(user.email, 'éva@example.test'));
		expect(createdAccount?.email).toBe('éva@example.test');
		expect(createdAccount?.authUserId).toBe('unicode-signup');
		const unaffiliatedSession = {
			uid: 'unicode-signup',
			email: 'Éva@EXAMPLE.TEST',
			emailVerified: true
		};

		const organizationForm = new FormData();
		organizationForm.set('name', 'Created Unicode organization');
		organizationForm.set('slug', 'created-unicode-organization');
		const organizationResult = actions.default({
			request: new Request('https://example.test/organizations/new', {
				method: 'POST',
				body: organizationForm
			}),
			locals: { session: unaffiliatedSession, db }
		} as Parameters<typeof actions.default>[0]);
		await expect(organizationResult).rejects.toMatchObject({ status: 303 });

		const [createdOrganization] = await db
			.select()
			.from(organization)
			.where(eq(organization.slug, 'created-unicode-organization'));
		if (!createdOrganization) throw new Error('created organization was not persisted');

		const addMember = async (email: string) => {
			const formData = new FormData();
			formData.set('name', 'Unicode member');
			formData.set('email', email);
			formData.set('role', 'member');
			return memberActions.add({
				request: new Request(
					'https://example.test/organizations/created-unicode-organization/members',
					{ method: 'POST', body: formData }
				),
				params: { slug: 'created-unicode-organization' },
				locals: { session: unaffiliatedSession, db }
			} as Parameters<typeof memberActions.add>[0]);
		};

		expect(await addMember('ÖTHER@EXAMPLE.TEST')).toMatchObject({ success: true });
		const [createdMember] = await db
			.select()
			.from(user)
			.where(eq(user.email, 'öther@example.test'));
		if (!createdMember) throw new Error('created member was not persisted');
		expect(await liveMemberships(createdMember.id)).toEqual([
			{ organizationId: createdOrganization.id, role: 'member' }
		]);
		expect(await addMember('öther@example.test')).toMatchObject({ status: 409 });

		const repository = createOrganizationRepository(db);
		const foundMember = await repository.findUserByEmail(
			'ÖTHER@EXAMPLE.TEST',
			createdOrganization.id
		);
		expect(foundMember).toMatchObject({ id: createdMember.id, role: 'member' });
		const foundOutsideOrganization = await repository.findUserByEmail(
			'ÖTHER@EXAMPLE.TEST',
			existingOrganization.id
		);
		expect(foundOutsideOrganization).toMatchObject({ id: createdMember.id, role: null });
	});

	it('rolls back the organization when assigning the owner fails', async () => {
		const failurePlatform = await getPlatformProxy<{ DB: D1Database }>({
			configPath: resolve(process.cwd(), 'wrangler.jsonc'),
			persist: false,
			remoteBindings: false
		});
		try {
			const failureDb = createDb(failurePlatform.env.DB);
			await applyLocalD1Migrations(failurePlatform.env.DB);
			await failurePlatform.env.DB.prepare(
				"CREATE TRIGGER fail_owner_membership BEFORE INSERT ON organization_member WHEN NEW.role = 'owner' BEGIN SELECT RAISE(ABORT, 'owner membership rejected'); END"
			).run();

			const [createdUser] = await failureDb
				.insert(user)
				.values({
					name: 'Failing owner',
					email: 'failing-owner@example.com',
					userType: 'corporate'
				})
				.returning({ id: user.id });

			await expect(
				createOrganizationForOwner(failureDb, {
					name: 'Rolled back organization',
					slug: 'rolled-back-organization',
					userId: createdUser.id
				})
			).rejects.toThrow();

			const organizations = await failureDb
				.select()
				.from(organization)
				.where(eq(organization.slug, 'rolled-back-organization'));
			expect(organizations).toHaveLength(0);
			expect(await liveMemberships(createdUser.id, failureDb)).toEqual([]);
		} finally {
			await failurePlatform.dispose();
		}
	}, 15000);

	it('reuses the slug of a soft-deleted organization for a new organization', async () => {
		const [deletedOrganization] = await db
			.insert(organization)
			.values({ name: 'Deleted organization', slug: 'reusable-slug', deletedAt: new Date() })
			.returning({ id: organization.id });
		const [requestingUser] = await db
			.insert(user)
			.values({ name: 'Reuser', email: 'reuser@example.com', userType: 'corporate' })
			.returning({ id: user.id });

		const organizationId = await createOrganizationForOwner(db, {
			name: 'Reborn organization',
			slug: 'reusable-slug',
			userId: requestingUser.id
		});

		if (organizationId === null) throw new Error('organization creation failed');
		expect(organizationId).not.toBe(deletedOrganization.id);
		expect(await liveMemberships(requestingUser.id)).toEqual([{ organizationId, role: 'owner' }]);
		const activeOrganizations = await db
			.select()
			.from(organization)
			.where(and(eq(organization.slug, 'reusable-slug'), isNull(organization.deletedAt)));
		expect(activeOrganizations.map((row) => row.id)).toEqual([organizationId]);
	});

	it('enforces unique emails and organization slugs', async () => {
		await db.insert(organization).values({ name: 'Unique', slug: 'unique-slug' });
		await expect(
			db.insert(organization).values({ name: 'Duplicate', slug: 'unique-slug' })
		).rejects.toThrow();

		await db
			.insert(user)
			.values({ name: 'Unique', email: 'unique@example.com', userType: 'personal' });
		await expect(
			db
				.insert(user)
				.values({ name: 'Duplicate', email: 'unique@example.com', userType: 'personal' })
		).rejects.toThrow();
	});

	it('finds duplicate email constraint failures inside Drizzle causes', () => {
		const databaseError = new Error('D1 query failed: INSERT INTO user');
		Object.defineProperty(databaseError, 'cause', {
			value: new Error("UNIQUE constraint failed: index 'user_email_active_unique'")
		});

		expect(isDuplicateUserEmailError(databaseError)).toBe(true);
		expect(isDuplicateUserEmailError(new Error('database unavailable'))).toBe(false);
	});
});
