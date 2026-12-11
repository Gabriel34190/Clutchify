ALTER TABLE "matches" ADD COLUMN "round_scores" jsonb;--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "reported_round_scores" jsonb;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "round_points" integer;