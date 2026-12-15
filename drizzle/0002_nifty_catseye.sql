CREATE TABLE `gl_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`sub_type` text,
	`description` text,
	`is_system` integer DEFAULT false NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gl_accounts_code_unique` ON `gl_accounts` (`code`);--> statement-breakpoint
CREATE TABLE `gl_cash_closings` (
	`id` text PRIMARY KEY NOT NULL,
	`store_id` text NOT NULL,
	`business_date` text NOT NULL,
	`opening_balance` real NOT NULL,
	`receipts` real NOT NULL,
	`payments` real NOT NULL,
	`expected_closing` real NOT NULL,
	`counted_balance` real,
	`variance` real DEFAULT 0 NOT NULL,
	`closing_balance` real NOT NULL,
	`notes` text,
	`closed_by` text,
	`closed_at` integer NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `app_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_gl_close_store_date` ON `gl_cash_closings` (`store_id`,`business_date`);--> statement-breakpoint
CREATE TABLE `gl_journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_number` text NOT NULL,
	`store_id` text NOT NULL,
	`business_date` text NOT NULL,
	`date` integer NOT NULL,
	`memo` text,
	`source_type` text DEFAULT 'manual' NOT NULL,
	`source_id` text,
	`status` text DEFAULT 'posted' NOT NULL,
	`reverses_entry_id` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`store_id`) REFERENCES `stores`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `app_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_gl_je_source` ON `gl_journal_entries` (`source_type`,`source_id`);--> statement-breakpoint
CREATE INDEX `idx_gl_je_store_date` ON `gl_journal_entries` (`store_id`,`business_date`);--> statement-breakpoint
CREATE INDEX `idx_gl_je_date` ON `gl_journal_entries` (`business_date`);--> statement-breakpoint
CREATE TABLE `gl_journal_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`account_id` text NOT NULL,
	`debit` real DEFAULT 0 NOT NULL,
	`credit` real DEFAULT 0 NOT NULL,
	`description` text,
	`party_type` text,
	`party_id` text,
	FOREIGN KEY (`entry_id`) REFERENCES `gl_journal_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `gl_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_gl_jl_entry` ON `gl_journal_lines` (`entry_id`);--> statement-breakpoint
CREATE INDEX `idx_gl_jl_account` ON `gl_journal_lines` (`account_id`);--> statement-breakpoint
CREATE INDEX `idx_gl_jl_party` ON `gl_journal_lines` (`party_type`,`party_id`);--> statement-breakpoint
CREATE TABLE `gl_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
