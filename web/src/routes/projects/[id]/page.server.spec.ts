import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { eq } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import {
	authUser,
	organization,
	organizationMember,
	project,
	projectShare,
	user
} from '#lib/server/db/schema.js';
import { listProjectsSharedWith } from '#lib/server/services/project-access.js';
import { actions, load } from './+page.server';

type LoadEvent = Parameters<typeof load>[0];
type SaveEvent = Parameters<typeof actions.save>[0];
type TestSession = { uid: string; email: string } | null;

describe('project editor load and save with local D1', () => {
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

	async function createBusinessUser(params: {
		label: string;
		role: 'owner' | 'admin' | 'member';
		organizationId: number;
		deletedAt?: Date;
	}) {
		sequence += 1;
		const authUserId = `auth-${params.label}-${sequence}`;
		const email = `${params.label}-${sequence}@example.test`;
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
			.values({
				name: params.label,
				email,
				userType: 'corporate',
				authUserId,
				deletedAt: params.deletedAt
			})
			.returning({ id: user.id });
		await db.insert(organizationMember).values({
			organizationId: params.organizationId,
			userId: created.id,
			role: params.role
		});
		return { id: created.id, session: { uid: authUserId, email } };
	}

	async function createFixture(label: string) {
		sequence += 1;
		const [createdOrganization] = await db
			.insert(organization)
			.values({ name: `${label} organization`, slug: `${label}-${sequence}` })
			.returning({ id: organization.id });
		const organizationId = createdOrganization.id;
		const projectOwner = await createBusinessUser({
			label: `${label}-project-owner`,
			role: 'member',
			organizationId
		});
		const organizationOwner = await createBusinessUser({
			label: `${label}-organization-owner`,
			role: 'owner',
			organizationId
		});
		const organizationAdmin = await createBusinessUser({
			label: `${label}-organization-admin`,
			role: 'admin',
			organizationId
		});
		const sameOrganizationMember = await createBusinessUser({
			label: `${label}-member`,
			role: 'member',
			organizationId
		});
		const [createdProject] = await db
			.insert(project)
			.values({
				name: `${label} project`,
				dbmlContent: 'Table original {}',
				userId: projectOwner.id,
				// saveEvent の既定の版と一致させる。
				updatedAt: new Date(0)
			})
			.returning({ id: project.id });
		return {
			organizationId,
			projectId: createdProject.id,
			projectOwner,
			organizationOwner,
			organizationAdmin,
			sameOrganizationMember
		};
	}

	function loadEvent(session: TestSession, projectId: string): LoadEvent {
		// load はこのイベントスタブの params と locals だけを読む。
		return { params: { id: projectId }, locals: { session, db } } as unknown as LoadEvent;
	}

	function saveEvent(
		session: TestSession,
		projectId: string,
		dbmlContent: string | null = 'Table saved {}',
		version: number | null = 0
	): SaveEvent {
		const formData = new FormData();
		if (dbmlContent !== null) formData.set('dbmlContent', dbmlContent);
		if (version !== null) formData.set('version', String(version));
		// save アクションはこのイベントスタブの request、params、locals だけを読む。
		return {
			request: new Request(`https://example.test/projects/${projectId}?/save`, {
				method: 'POST',
				body: formData
			}),
			params: { id: projectId },
			locals: { session, db }
		} as unknown as SaveEvent;
	}

	async function storedContent(projectId: number) {
		const [row] = await db
			.select({ dbmlContent: project.dbmlContent })
			.from(project)
			.where(eq(project.id, projectId));
		return row?.dbmlContent;
	}

	describe('load', () => {
		it('returns the project to its owner', async () => {
			const fixture = await createFixture('load-owner');

			const result = await load(loadEvent(fixture.projectOwner.session, String(fixture.projectId)));

			expect(result).toMatchObject({
				project: { id: fixture.projectId, dbmlContent: 'Table original {}' }
			});
		});

		it('keeps returning the project to its owner after the organization membership ends', async () => {
			const fixture = await createFixture('load-membership-ended');
			await db
				.update(organizationMember)
				.set({ deletedAt: new Date() })
				.where(eq(organizationMember.userId, fixture.projectOwner.id));

			const result = await load(loadEvent(fixture.projectOwner.session, String(fixture.projectId)));

			expect(result).toMatchObject({ project: { id: fixture.projectId } });
		});

		it('redirects a member of the same organization who does not own the project', async () => {
			const fixture = await createFixture('load-member');

			await expect(
				load(loadEvent(fixture.sameOrganizationMember.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });
		});

		it.each(['organizationOwner', 'organizationAdmin'] as const)(
			'redirects the %s because projects are owned by individual users',
			async (role) => {
				const fixture = await createFixture(`load-${role}`);

				await expect(
					load(loadEvent(fixture[role].session, String(fixture.projectId)))
				).rejects.toMatchObject({ status: 303, location: '/projects' });
			}
		);

		it('redirects a user of another organization', async () => {
			const fixture = await createFixture('load-owner-side');
			const otherFixture = await createFixture('load-other-organization');

			await expect(
				load(loadEvent(otherFixture.organizationOwner.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });
		});

		it('redirects an unauthenticated request to the login page', async () => {
			const fixture = await createFixture('load-anonymous');

			await expect(load(loadEvent(null, String(fixture.projectId)))).rejects.toMatchObject({
				status: 303,
				location: '/login'
			});
		});

		it('redirects a signed-in identity without a business user to signup', async () => {
			const fixture = await createFixture('load-unregistered');

			await expect(
				load(
					loadEvent(
						{ uid: 'auth-without-business-user', email: 'x@example.test' },
						String(fixture.projectId)
					)
				)
			).rejects.toMatchObject({ status: 303, location: '/signup' });
		});

		it('redirects the owner to signup after the business user is deleted', async () => {
			const fixture = await createFixture('load-deleted-user');
			await db
				.update(user)
				.set({ deletedAt: new Date() })
				.where(eq(user.id, fixture.projectOwner.id));

			await expect(
				load(loadEvent(fixture.projectOwner.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/signup' });
		});

		it.each(['0', '-1', '1.5', 'abc'])('redirects an invalid project id %s', async (projectId) => {
			const fixture = await createFixture('load-invalid-id');

			await expect(load(loadEvent(fixture.projectOwner.session, projectId))).rejects.toMatchObject({
				status: 303,
				location: '/projects'
			});
		});

		it('redirects the owner when the project is soft-deleted or missing', async () => {
			const fixture = await createFixture('load-deleted-project');
			await db
				.update(project)
				.set({ deletedAt: new Date() })
				.where(eq(project.id, fixture.projectId));

			await expect(
				load(loadEvent(fixture.projectOwner.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });
			await expect(
				load(loadEvent(fixture.projectOwner.session, String(fixture.projectId + 100_000)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });
		});
	});

	describe('save', () => {
		it('saves the content for the project owner', async () => {
			const fixture = await createFixture('save-owner');
			const validDbml = 'Table updated { id integer }';

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId), validDbml)
			);

			expect(result).toEqual({ success: true, version: expect.any(Number) });
			expect(await storedContent(fixture.projectId)).toBe(validDbml);
		});

		it('rejects content that is not valid DBML and keeps the stored content', async () => {
			const fixture = await createFixture('save-invalid-dbml');

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId), 'Table {')
			);

			expect(result).toMatchObject({
				status: 400,
				data: { error: expect.stringContaining('DBMLが不正です') }
			});
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it.each(['', '  \n\t'])('rejects empty content %j', async (content) => {
			const fixture = await createFixture('save-empty-dbml');

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId), content)
			);

			expect(result).toMatchObject({ status: 400 });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('rejects a member of the same organization who does not own the project', async () => {
			const fixture = await createFixture('save-member');

			const result = await actions.save(
				saveEvent(fixture.sameOrganizationMember.session, String(fixture.projectId))
			);

			expect(result).toMatchObject({
				status: 403,
				data: { error: 'このプロジェクトを編集する権限がありません' }
			});
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it.each(['organizationOwner', 'organizationAdmin'] as const)(
			'rejects the %s because projects are owned by individual users',
			async (role) => {
				const fixture = await createFixture(`save-${role}`);

				const result = await actions.save(
					saveEvent(fixture[role].session, String(fixture.projectId))
				);

				expect(result).toMatchObject({ status: 403 });
				expect(await storedContent(fixture.projectId)).toBe('Table original {}');
			}
		);

		it('rejects a user of another organization', async () => {
			const fixture = await createFixture('save-owner-side');
			const otherFixture = await createFixture('save-other-organization');

			const result = await actions.save(
				saveEvent(otherFixture.organizationOwner.session, String(fixture.projectId))
			);

			expect(result).toMatchObject({ status: 403 });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('rejects an unauthenticated request', async () => {
			const fixture = await createFixture('save-anonymous');

			const result = await actions.save(saveEvent(null, String(fixture.projectId)));

			expect(result).toMatchObject({ status: 401, data: { error: '認証が必要です' } });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('rejects a signed-in identity without an active business user', async () => {
			const fixture = await createFixture('save-deleted-user');
			await db
				.update(user)
				.set({ deletedAt: new Date() })
				.where(eq(user.id, fixture.projectOwner.id));

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId))
			);

			expect(result).toMatchObject({ status: 401, data: { error: 'ユーザーが見つかりません' } });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it.each(['0', '-1', '1.5', 'abc'])('rejects an invalid project id %s', async (projectId) => {
			const fixture = await createFixture('save-invalid-id');

			const result = await actions.save(saveEvent(fixture.projectOwner.session, projectId));

			expect(result).toMatchObject({ status: 400, data: { error: '無効なプロジェクトIDです' } });
		});

		it('rejects a request without dbmlContent', async () => {
			const fixture = await createFixture('save-missing-content');

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId), null)
			);

			expect(result).toMatchObject({ status: 400, data: { error: '無効なデータです' } });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('rejects saving a soft-deleted or missing project', async () => {
			const fixture = await createFixture('save-deleted-project');
			await db
				.update(project)
				.set({ deletedAt: new Date() })
				.where(eq(project.id, fixture.projectId));

			const deletedResult = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId))
			);
			const missingResult = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId + 100_000))
			);

			expect(deletedResult).toMatchObject({ status: 403 });
			expect(missingResult).toMatchObject({ status: 403 });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('rejects a save based on an older version and keeps the newer content', async () => {
			const fixture = await createFixture('save-conflict');
			const id = String(fixture.projectId);
			await actions.save(saveEvent(fixture.projectOwner.session, id, 'Table newer { id integer }'));

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, id, 'Table older { id integer }')
			);

			expect(result).toMatchObject({ status: 409 });
			expect(await storedContent(fixture.projectId)).toBe('Table newer { id integer }');
		});

		it('accepts the next save that is based on the returned version', async () => {
			const fixture = await createFixture('save-next');
			const id = String(fixture.projectId);
			const first = (await actions.save(
				saveEvent(fixture.projectOwner.session, id, 'Table first { id integer }')
			)) as { version: number };

			const second = await actions.save(
				saveEvent(fixture.projectOwner.session, id, 'Table second { id integer }', first.version)
			);

			expect(second).toEqual({ success: true, version: expect.any(Number) });
			expect(await storedContent(fixture.projectId)).toBe('Table second { id integer }');
		});

		it('treats a retry of an already stored content as saved', async () => {
			const fixture = await createFixture('save-retry');
			const id = String(fixture.projectId);
			await actions.save(saveEvent(fixture.projectOwner.session, id, 'Table same { id integer }'));

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, id, 'Table same { id integer }')
			);

			expect(result).toEqual({ success: true, version: expect.any(Number) });
		});

		it('rejects a request without a version', async () => {
			const fixture = await createFixture('save-missing-version');

			const result = await actions.save(
				saveEvent(fixture.projectOwner.session, String(fixture.projectId), 'Table x {}', null)
			);

			expect(result).toMatchObject({ status: 400 });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});
	});

	describe('sharing with a member', () => {
		function shareEvent(
			session: TestSession,
			projectId: string,
			email: string,
			permission: string
		) {
			const formData = new FormData();
			formData.set('email', email);
			formData.set('permission', permission);
			// share アクションはこのイベントスタブの request、params、locals だけを読む。
			return {
				request: new Request(`https://example.test/projects/${projectId}?/share`, {
					method: 'POST',
					body: formData
				}),
				params: { id: projectId },
				locals: { session, db }
			} as unknown as Parameters<typeof actions.share>[0];
		}

		function memberEmail(fixture: Awaited<ReturnType<typeof createFixture>>) {
			return fixture.sameOrganizationMember.session.email;
		}

		it('lets a shared member with view permission read but not save', async () => {
			const fixture = await createFixture('share-view');
			const shared = await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					memberEmail(fixture),
					'view'
				)
			);
			expect(shared).toEqual({ shared: true });

			const loaded = await load(
				loadEvent(fixture.sameOrganizationMember.session, String(fixture.projectId))
			);
			expect(loaded).toMatchObject({ access: 'view', shares: [] });

			const saved = await actions.save(
				saveEvent(fixture.sameOrganizationMember.session, String(fixture.projectId))
			);
			expect(saved).toMatchObject({ status: 403 });
			expect(await storedContent(fixture.projectId)).toBe('Table original {}');
		});

		it('lets a shared member with edit permission save, and updates the permission on re-share', async () => {
			const fixture = await createFixture('share-edit');
			const owner = fixture.projectOwner.session;
			await actions.share(
				shareEvent(owner, String(fixture.projectId), memberEmail(fixture), 'view')
			);
			await actions.share(
				shareEvent(owner, String(fixture.projectId), memberEmail(fixture).toUpperCase(), 'edit')
			);

			const saved = await actions.save(
				saveEvent(
					fixture.sameOrganizationMember.session,
					String(fixture.projectId),
					'Table shared { id integer }'
				)
			);
			expect(saved).toMatchObject({ success: true });
			expect(await storedContent(fixture.projectId)).toBe('Table shared { id integer }');

			const rows = await db
				.select()
				.from(projectShare)
				.where(eq(projectShare.projectId, fixture.projectId));
			expect(rows).toHaveLength(1);
		});

		it('shows the share list only to the owner', async () => {
			const fixture = await createFixture('share-list');
			await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					memberEmail(fixture),
					'edit'
				)
			);

			const asOwner = await load(
				loadEvent(fixture.projectOwner.session, String(fixture.projectId))
			);
			expect(asOwner).toMatchObject({ access: 'owner' });
			expect(asOwner).toHaveProperty('shares.0.userEmail', memberEmail(fixture));
		});

		it('does not let a shared member manage shares', async () => {
			const fixture = await createFixture('share-manage');
			await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					memberEmail(fixture),
					'edit'
				)
			);

			const result = await actions.share(
				shareEvent(
					fixture.sameOrganizationMember.session,
					String(fixture.projectId),
					fixture.organizationOwner.session.email,
					'edit'
				)
			);

			expect(result).toMatchObject({ status: 403 });
		});

		it('rejects a user outside the owner organization and an unknown address alike', async () => {
			const fixture = await createFixture('share-outside');
			const other = await createFixture('share-outside-other');

			const outside = await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					other.projectOwner.session.email,
					'view'
				)
			);
			const unknown = await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					'nobody@example.test',
					'view'
				)
			);

			expect(outside).toMatchObject({ status: 400 });
			expect(unknown).toEqual(outside);
		});

		it('shares through any organization both users belong to', async () => {
			const fixture = await createFixture('share-multi-org');
			const other = await createFixture('share-multi-org-other');
			const owner = fixture.projectOwner.session;
			await db.insert(organizationMember).values({
				organizationId: other.organizationId,
				userId: fixture.projectOwner.id,
				role: 'member'
			});

			const result = await actions.share(
				shareEvent(owner, String(fixture.projectId), other.projectOwner.session.email, 'view')
			);

			expect(result).toEqual({ shared: true });
			const loaded = await load(loadEvent(other.projectOwner.session, String(fixture.projectId)));
			expect(loaded).toMatchObject({ access: 'view' });
		});

		it('rejects sharing with oneself and an invalid permission', async () => {
			const fixture = await createFixture('share-invalid');
			const owner = fixture.projectOwner.session;

			expect(
				await actions.share(shareEvent(owner, String(fixture.projectId), owner.email, 'view'))
			).toMatchObject({ status: 400 });
			expect(
				await actions.share(
					shareEvent(owner, String(fixture.projectId), memberEmail(fixture), 'admin')
				)
			).toMatchObject({ status: 400 });
		});

		it('ends access when the shared member leaves the organization or the share is removed', async () => {
			const fixture = await createFixture('share-revoke');
			const owner = fixture.projectOwner.session;
			await actions.share(
				shareEvent(owner, String(fixture.projectId), memberEmail(fixture), 'edit')
			);
			const [share] = await db
				.select()
				.from(projectShare)
				.where(eq(projectShare.projectId, fixture.projectId));

			await db
				.update(organizationMember)
				.set({ deletedAt: new Date() })
				.where(eq(organizationMember.userId, fixture.sameOrganizationMember.id));
			await expect(
				load(loadEvent(fixture.sameOrganizationMember.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });

			await db
				.update(organizationMember)
				.set({ deletedAt: null })
				.where(eq(organizationMember.userId, fixture.sameOrganizationMember.id));
			const formData = new FormData();
			formData.set('shareId', String(share.id));
			await actions.unshare({
				request: new Request('https://example.test/x', { method: 'POST', body: formData }),
				params: { id: String(fixture.projectId) },
				locals: { session: owner, db }
			} as unknown as Parameters<typeof actions.unshare>[0]);
			await expect(
				load(loadEvent(fixture.sameOrganizationMember.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303, location: '/projects' });
		});

		it('rejects unshare from a non-owner and ignores a share id of another project', async () => {
			const fixture = await createFixture('unshare-guard');
			const other = await createFixture('unshare-guard-other');
			const owner = fixture.projectOwner.session;
			await actions.share(
				shareEvent(owner, String(fixture.projectId), memberEmail(fixture), 'edit')
			);
			await actions.share(
				shareEvent(other.projectOwner.session, String(other.projectId), memberEmail(other), 'edit')
			);
			const [share] = await db
				.select()
				.from(projectShare)
				.where(eq(projectShare.projectId, fixture.projectId));
			const [otherShare] = await db
				.select()
				.from(projectShare)
				.where(eq(projectShare.projectId, other.projectId));

			function unshareEvent(session: TestSession, projectId: number, shareId: number) {
				const formData = new FormData();
				formData.set('shareId', String(shareId));
				return {
					request: new Request('https://example.test/x', { method: 'POST', body: formData }),
					params: { id: String(projectId) },
					locals: { session, db }
				} as unknown as Parameters<typeof actions.unshare>[0];
			}

			expect(
				await actions.unshare(
					unshareEvent(fixture.sameOrganizationMember.session, fixture.projectId, share.id)
				)
			).toMatchObject({ status: 403 });
			await actions.unshare(unshareEvent(owner, fixture.projectId, otherShare.id));

			const remaining = await db.select().from(projectShare);
			expect(remaining.map((row) => row.id)).toEqual(
				expect.arrayContaining([share.id, otherShare.id])
			);
		});

		it('lists the project under the shared member only while the owner stays in the organization', async () => {
			const fixture = await createFixture('share-list-shared');
			await actions.share(
				shareEvent(
					fixture.projectOwner.session,
					String(fixture.projectId),
					memberEmail(fixture),
					'view'
				)
			);

			const visible = await listProjectsSharedWith(db, fixture.sameOrganizationMember.id);
			expect(visible.map((row) => row.id)).toContain(fixture.projectId);

			await db
				.update(organizationMember)
				.set({ deletedAt: new Date() })
				.where(eq(organizationMember.userId, fixture.projectOwner.id));
			const hidden = await listProjectsSharedWith(db, fixture.sameOrganizationMember.id);
			expect(hidden.map((row) => row.id)).not.toContain(fixture.projectId);
			await expect(
				load(loadEvent(fixture.sameOrganizationMember.session, String(fixture.projectId)))
			).rejects.toMatchObject({ status: 303 });
		});
	});
});
