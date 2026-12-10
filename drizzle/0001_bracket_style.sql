ALTER TABLE "tournaments" ADD COLUMN "bracket_theme" text DEFAULT 'violet' NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "bracket_color" integer;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "bracket_neon" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "bracket_bg_media_id" uuid;--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_bracket_bg_media_id_media_id_fk" FOREIGN KEY ("bracket_bg_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;