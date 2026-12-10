CREATE TABLE "mvp_polls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"tournament_id" uuid,
	"match_id" uuid,
	"candidates" jsonb NOT NULL,
	"channel_id" text,
	"message_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"closes_at" timestamp with time zone NOT NULL,
	"winner_player_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mvp_votes" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" text NOT NULL,
	"poll_id" uuid NOT NULL,
	"voter_id" text NOT NULL,
	"player_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mvp_polls" ADD CONSTRAINT "mvp_polls_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_polls" ADD CONSTRAINT "mvp_polls_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_polls" ADD CONSTRAINT "mvp_polls_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_polls" ADD CONSTRAINT "mvp_polls_winner_player_id_players_id_fk" FOREIGN KEY ("winner_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_votes" ADD CONSTRAINT "mvp_votes_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_votes" ADD CONSTRAINT "mvp_votes_poll_id_mvp_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."mvp_polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mvp_votes" ADD CONSTRAINT "mvp_votes_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mvp_polls_guild_idx" ON "mvp_polls" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "mvp_polls_due_idx" ON "mvp_polls" USING btree ("status","closes_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mvp_votes_one_per_voter_uq" ON "mvp_votes" USING btree ("poll_id","voter_id");