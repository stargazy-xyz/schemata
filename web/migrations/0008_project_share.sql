CREATE TABLE `project_share` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`shared_with_user_id` integer NOT NULL,
	`permission` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shared_with_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_share_project_user_unique` ON `project_share` (`project_id`,`shared_with_user_id`);--> statement-breakpoint
CREATE INDEX `project_share_user_id_index` ON `project_share` (`shared_with_user_id`);