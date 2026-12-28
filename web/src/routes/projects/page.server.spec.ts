import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { eq } from 'drizzle-orm';
import { createDb, type DbClient } from '#lib/server/db/index.js';
import { applyLocalD1Migrations } from '#lib/server/db/local-d1-migrations.js';
import { authUser, organization, project, user } from '#lib/server/db/schema.js';
import { actions } from './+page.server';

type DeleteEvent = Parameters<typeof actions.delete>[0];
type TestSession = { uid: string; email: string } | null;

describe('project delete action with local D1', () => {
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

	async function createUserWithProject(label: string) {
		sequence += 1;
		const [org] = await db
			.insert(organization)
			.values({ name: `${label} organization`, slug: `${label}-${sequence}` })
			.returning({ id: organization.id });
		const authUserId = `auth-${label}-${sequence}`;
		const email = `${label}-${sequence}@example.test`;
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
				name: label,
				email,
				userType: 'corporate',
				role: 'member',
				organizationId: org.id,
				authUserId
			})
			.returning({ id: user.id });
		const [createdProject] = await db
			.insert(project)
			.values({ name: `${label} project`, userId: created.id })
			.returning({ id: project.id });
		return { session: { uid: authUserId, email }, projectId: createdProject.id };
	}

	function deleteEvent(session: TestSession, projectId: string | null): DeleteEvent {
		const formData = new FormData();
		if (projectId !== null) formData.set('projectId', projectId);
		// delete アクションはこのイベントスタブの request と locals だけを読む。
		return {
			request: new Request('https://example.test/projects?/delete', {
				method: 'POST',
				body: formData
			}),
			locals: { session, db }
		} as unknown as DeleteEvent;
	}

	async function deletedAt(projectId: number) {
		const [row] = await db
			.select({ deletedAt: project.deletedAt })
			.from(project)
			.where(eq(project.id, projectId));
		return row?.deletedAt;
	}

	it('soft-deletes the project of its owner', async () => {
		const fixture = await createUserWithProject('delete-owner');

		const result = await actions.delete(deleteEvent(fixture.session, String(fixture.projectId)));

		expect(result).toEqual({ deleted: true });
		expect(await deletedAt(fixture.projectId)).toBeInstanceOf(Date);
	});

	it('rejects a user who does not own the project and keeps it', async () => {
		const fixture = await createUserWithProject('delete-target');
		const other = await createUserWithProject('delete-other');

		const result = await actions.delete(deleteEvent(other.session, String(fixture.projectId)));

		expect(result).toMatchObject({ status: 404 });
		expect(await deletedAt(fixture.projectId)).toBeNull();
	});

	it('returns 404 when the project is already deleted', async () => {
		const fixture = await createUserWithProject('delete-twice');
		await actions.delete(deleteEvent(fixture.session, String(fixture.projectId)));

		const result = await actions.delete(deleteEvent(fixture.session, String(fixture.projectId)));

		expect(result).toMatchObject({ status: 404 });
	});

	it('rejects an unauthenticated request', async () => {
		const fixture = await createUserWithProject('delete-anonymous');

		const result = await actions.delete(deleteEvent(null, String(fixture.projectId)));

		expect(result).toMatchObject({ status: 401 });
		expect(await deletedAt(fixture.projectId)).toBeNull();
	});

	it('rejects an identity without a business user', async () => {
		const fixture = await createUserWithProject('delete-unregistered');

		const result = await actions.delete(
			deleteEvent(
				{ uid: 'auth-without-business-user', email: 'x@example.test' },
				String(fixture.projectId)
			)
		);

		expect(result).toMatchObject({ status: 401 });
		expect(await deletedAt(fixture.projectId)).toBeNull();
	});

	it.each([null, '', 'abc', '0', '-1'])('rejects an invalid project id (%s)', async (projectId) => {
		const fixture = await createUserWithProject('delete-invalid');

		const result = await actions.delete(deleteEvent(fixture.session, projectId));

		expect(result).toMatchObject({ status: 400 });
		expect(await deletedAt(fixture.projectId)).toBeNull();
	});
});
