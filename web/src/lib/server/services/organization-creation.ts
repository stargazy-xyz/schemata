import { and, eq, isNull, sql } from 'drizzle-orm';
import { organization, organizationMember, user } from '#lib/server/db/schema.js';
import type { DbClient } from '#lib/server/db/index.js';
import { isDuplicateOrganizationSlugError } from './unique-constraint-errors';

/**
 * Create an organization owned by an existing user, who may already belong to other organizations.
 * Returns null without changes when the user is missing or deleted, or another active organization
 * already uses the slug.
 */
export async function createOrganizationForOwner(
	db: DbClient,
	params: { name: string; slug: string; userId: number }
): Promise<number | null> {
	try {
		const [createdOrganizations, createdMembers] = await db.batch([
			db
				.insert(organization)
				.select(
					db
						.select({
							id: sql<number | null>`null`.as('id'),
							name: sql<string>`${params.name}`.as('name'),
							slug: sql<string>`${params.slug}`.as('slug'),
							createdAt: sql<number>`(unixepoch() * 1000)`.as('createdAt'),
							deletedAt: sql<Date | null>`null`.as('deletedAt')
						})
						.from(user)
						.where(and(eq(user.id, params.userId), isNull(user.deletedAt)))
				)
				.returning({ id: organization.id }),
			db
				.insert(organizationMember)
				.select(
					db
						.select({
							id: sql<number | null>`null`.as('id'),
							organizationId:
								sql<number>`(select ${organization.id} from ${organization} where ${organization.slug} = ${params.slug} and ${organization.deletedAt} is null)`.as(
									'organizationId'
								),
							userId: user.id,
							role: sql<string>`'owner'`.as('role'),
							createdAt: sql<number>`(unixepoch() * 1000)`.as('createdAt'),
							deletedAt: sql<Date | null>`null`.as('deletedAt')
						})
						.from(user)
						.where(and(eq(user.id, params.userId), isNull(user.deletedAt)))
				)
				.returning({ id: organizationMember.id })
		]);

		if (createdOrganizations.length === 0 || createdMembers.length === 0) return null;
		return createdOrganizations[0].id;
	} catch (error) {
		// The D1 batch is atomic, so a slug conflict leaves the requesting user unchanged.
		if (isDuplicateOrganizationSlugError(error)) return null;
		throw error;
	}
}

/**
 * Create a new organization and its first business user as the owner in one D1 batch,
 * so a failed signup never leaves an organization without an owner.
 */
export async function createOrganizationWithOwnerAccount(
	db: DbClient,
	params: {
		organization: { name: string; slug: string };
		owner: { name: string; email: string; authUserId: string };
	}
): Promise<void> {
	await db.batch([
		db.insert(organization).values(params.organization),
		db.insert(user).values({
			...params.owner,
			userType: 'corporate'
		}),
		db.insert(organizationMember).values({
			organizationId: sql`(select ${organization.id} from ${organization} where ${organization.slug} = ${params.organization.slug} and ${organization.deletedAt} is null)`,
			userId: sql`(select ${user.id} from ${user} where ${user.authUserId} = ${params.owner.authUserId} and ${user.deletedAt} is null)`,
			role: 'owner'
		})
	]);
}
