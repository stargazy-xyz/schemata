CREATE TABLE `organization_invitation_attempt` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organization_id` integer NOT NULL,
	`inviter_auth_user_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `organization_invitation_attempt_organization_index` ON `organization_invitation_attempt` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `organization_invitation_attempt_inviter_index` ON `organization_invitation_attempt` (`inviter_auth_user_id`,`created_at`);