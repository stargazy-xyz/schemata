import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const authUser = sqliteTable('auth_user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
	sessionEpoch: integer('session_epoch').notNull().default(0),
	image: text('image'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
});

export const authSession = sqliteTable(
	'auth_session',
	{
		id: text('id').primaryKey(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
		sessionEpoch: integer('session_epoch').notNull().default(0),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => authUser.id, { onDelete: 'cascade' })
	},
	(table) => [index('auth_session_user_id_index').on(table.userId)]
);

export const authAccount = sqliteTable(
	'auth_account',
	{
		id: text('id').primaryKey(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => authUser.id, { onDelete: 'cascade' }),
		sessionEpoch: integer('session_epoch').notNull().default(0),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
		refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
		scope: text('scope'),
		password: text('password'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('auth_account_user_id_index').on(table.userId),
		uniqueIndex('auth_account_provider_account_unique').on(table.providerId, table.accountId)
	]
);

export const authRateLimit = sqliteTable('auth_rate_limit', {
	id: text('id').primaryKey(),
	key: text('key').notNull().unique(),
	count: integer('count').notNull(),
	lastRequest: integer('last_request', { mode: 'number' }).notNull()
});

export const authEmailLock = sqliteTable('auth_email_lock', {
	email: text('email').primaryKey(),
	owner: text('owner').notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

export const authVerification = sqliteTable(
	'auth_verification',
	{
		id: text('id').primaryKey(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
	},
	(table) => [index('auth_verification_identifier_index').on(table.identifier)]
);

export const organization = sqliteTable(
	'organization',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		name: text('name').notNull(),
		slug: text('slug').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		uniqueIndex('organization_slug_active_unique')
			.on(table.slug)
			.where(sql`${table.deletedAt} IS NULL`)
	]
);

export const user = sqliteTable(
	'user',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		name: text('name').notNull(),
		email: text('email').notNull(),
		userType: text('user_type').notNull(),
		role: text('role').notNull().default('member'),
		organizationId: integer('organization_id').references(() => organization.id),
		authProvider: text('auth_provider'),
		authProviderId: text('auth_provider_id'),
		authUserId: text('auth_user_id').references(() => authUser.id),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		uniqueIndex('user_email_active_unique')
			.on(sql`lower(trim(${table.email}))`)
			.where(sql`${table.deletedAt} IS NULL`),
		uniqueIndex('user_auth_user_id_active_unique')
			.on(table.authUserId)
			.where(sql`${table.deletedAt} IS NULL`),
		index('user_organization_id_index').on(table.organizationId)
	]
);

/** Normalized form of `user.email`; matches the `user_email_active_unique` index expression. */
export const normalizedUserEmail = sql`lower(trim(${user.email}))`;

/**
 * A user's membership in an organization, with the role held there. A user can hold several
 * memberships. `user.organization_id` / `user.role` are legacy columns kept only until the
 * follow-up migration drops them; nothing reads or writes them.
 */
export const organizationMember = sqliteTable(
	'organization_member',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		organizationId: integer('organization_id')
			.notNull()
			.references(() => organization.id),
		userId: integer('user_id')
			.notNull()
			.references(() => user.id),
		role: text('role').notNull().default('member'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		uniqueIndex('organization_member_active_unique')
			.on(table.organizationId, table.userId)
			.where(sql`${table.deletedAt} IS NULL`),
		index('organization_member_user_id_index').on(table.userId),
		index('organization_member_organization_role_index').on(table.organizationId, table.role)
	]
);

export const organizationInvitation = sqliteTable(
	'organization_invitation',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		organizationId: integer('organization_id')
			.notNull()
			.references(() => organization.id),
		/**
		 * Stored normalized with `trim().toLowerCase()`. Only `createOrganizationInvitation` writes this
		 * column, so the plain-column indexes below stay usable for the equality lookups.
		 */
		email: text('email').notNull(),
		role: text('role').notNull(),
		invitedByUserId: integer('invited_by_user_id')
			.notNull()
			.references(() => user.id),
		/** One of `pending`, `accepted`, `declined`, `revoked`, `expired`. */
		status: text('status').notNull().default('pending'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		respondedAt: integer('responded_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		uniqueIndex('organization_invitation_pending_unique')
			.on(table.organizationId, table.email)
			.where(sql`${table.status} = 'pending'`),
		index('organization_invitation_email_status_index').on(table.email, table.status)
	]
);

/**
 * One row per invitation attempt, used only to enforce the rolling rate limits. It holds no
 * invitee data and no foreign keys, so deleting an organization does not reset a user's count.
 */
export const organizationInvitationAttempt = sqliteTable(
	'organization_invitation_attempt',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		organizationId: integer('organization_id').notNull(),
		/** Better Auth user ID of the inviter. */
		inviterAuthUserId: text('inviter_auth_user_id').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('organization_invitation_attempt_organization_index').on(
			table.organizationId,
			table.createdAt
		),
		index('organization_invitation_attempt_inviter_index').on(
			table.inviterAuthUserId,
			table.createdAt
		)
	]
);

export const project = sqliteTable(
	'project',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		name: text('name').notNull(),
		dbmlContent: text('dbml_content').notNull().default(''),
		userId: integer('user_id')
			.notNull()
			.references(() => user.id),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' })
	},
	(table) => [index('project_user_id_index').on(table.userId)]
);

export const PROJECT_SHARE_PERMISSIONS = ['view', 'edit'] as const;
export type ProjectSharePermission = (typeof PROJECT_SHARE_PERMISSIONS)[number];

/** Shares a project with one user. The project owner is `project.user_id` and never has a row here. */
export const projectShare = sqliteTable(
	'project_share',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		projectId: integer('project_id')
			.notNull()
			.references(() => project.id),
		sharedWithUserId: integer('shared_with_user_id')
			.notNull()
			.references(() => user.id),
		/** One of `view`, `edit`. */
		permission: text('permission').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(sql`(unixepoch() * 1000)`)
	},
	(table) => [
		uniqueIndex('project_share_project_user_unique').on(table.projectId, table.sharedWithUserId),
		index('project_share_user_id_index').on(table.sharedWithUserId)
	]
);
