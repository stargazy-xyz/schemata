CREATE TABLE `organization_member` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`organization_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_member_active_unique` ON `organization_member` (`organization_id`,`user_id`) WHERE "organization_member"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `organization_member_user_id_index` ON `organization_member` (`user_id`);--> statement-breakpoint
CREATE INDEX `organization_member_organization_role_index` ON `organization_member` (`organization_id`,`role`);--> statement-breakpoint
INSERT INTO `organization_member` (`organization_id`, `user_id`, `role`, `created_at`)
SELECT `user`.`organization_id`, `user`.`id`, `user`.`role`, `user`.`created_at`
FROM `user`
INNER JOIN `organization` ON `organization`.`id` = `user`.`organization_id`
WHERE `user`.`organization_id` IS NOT NULL
	AND `user`.`deleted_at` IS NULL
	AND `organization`.`deleted_at` IS NULL
ORDER BY `user`.`id`;
