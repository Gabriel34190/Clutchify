import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Data model. Every business row carries `guild_id`: data is strictly isolated per
 * Discord server and every service query filters on it.
 * Discord identifiers (snowflakes) are stored as text.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

// ─── Enums ─────────────────────────────────────────────────────────────────
export const memberRoleEnum = pgEnum('member_role', ['captain', 'player', 'substitute', 'coach', 'manager', 'staff']);
export const tournamentFormatEnum = pgEnum('tournament_format', [
  'single_elimination',
  'double_elimination',
  'round_robin',
  'swiss',
  'group_stage',
  'groups_playoffs',
]);
export const tournamentStatusEnum = pgEnum('tournament_status', [
  'registration',
  'ongoing',
  'completed',
  'cancelled',
]);
export const entryStatusEnum = pgEnum('entry_status', ['pending', 'approved', 'rejected', 'withdrawn', 'disqualified']);
export const matchKindEnum = pgEnum('match_kind', ['tournament', 'scrim', 'friendly']);
export const matchStageEnum = pgEnum('match_stage', [
  'main',
  'upper',
  'lower',
  'grand_final',
  'grand_final_reset',
  'group',
  'swiss',
  'playoff',
]);
export const matchStatusEnum = pgEnum('match_status', ['pending', 'ready', 'reported', 'completed', 'cancelled']);
export const eventTypeEnum = pgEnum('event_type', ['tournament', 'scrim', 'friendly', 'recruitment', 'community', 'special']);
export const eventStatusEnum = pgEnum('event_status', ['scheduled', 'cancelled', 'completed']);

// ─── Guilds ────────────────────────────────────────────────────────────────
export const guilds = pgTable('guilds', {
  id: text('id').primaryKey(),
  timezone: text('timezone').notNull().default('Europe/Paris'),
  games: text('games').array().notNull().default(sql`'{}'::text[]`),
  organizerRoleId: text('organizer_role_id'),
  playerRoleId: text('player_role_id'),
  captainRoleId: text('captain_role_id'),
  announceChannelId: text('announce_channel_id'),
  eventChannelId: text('event_channel_id'),
  logChannelId: text('log_channel_id'),
  accentColor: integer('accent_color'),
  defaultCardTemplate: text('default_card_template').notNull().default('classic'),
  /** If false, only organizers can create teams. */
  memberTeamCreation: boolean('member_team_creation').notNull().default(true),
  setupCompleted: boolean('setup_completed').notNull().default(false),
  /** Set when the bot leaves the server; data is purged after the retention period. */
  leftAt: ts('left_at'),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

// ─── Media (uploaded logos, banners, photos) ───────────────────────────────
/** Images are re-encoded to PNG server-side before storage (sanitised, size-bounded). */
export const media = pgTable(
  'media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    mime: text('mime').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    data: bytea('data').notNull(),
    uploadedBy: text('uploaded_by'),
    createdAt: createdAt(),
  },
  (t) => [index('media_guild_idx').on(t.guildId)],
);

// ─── Players ───────────────────────────────────────────────────────────────
export const players = pgTable(
  'players',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    competitiveName: text('competitive_name').notNull(),
    mainGame: text('main_game'),
    position: text('position'),
    /** Voluntarily provided, ISO 3166-1 alpha-2. */
    nationality: text('nationality'),
    jerseyNumber: integer('jersey_number'),
    /** Organizer-assigned overall rating (0-99). Never computed automatically. */
    rating: integer('rating'),
    bio: text('bio'),
    avatarMediaId: uuid('avatar_media_id').references(() => media.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('players_guild_user_uq').on(t.guildId, t.userId)],
);

// ─── Teams ─────────────────────────────────────────────────────────────────
export const teams = pgTable(
  'teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tag: text('tag'),
    game: text('game').notNull(),
    description: text('description'),
    primaryColor: integer('primary_color'),
    secondaryColor: integer('secondary_color'),
    logoMediaId: uuid('logo_media_id').references(() => media.id, { onDelete: 'set null' }),
    bannerMediaId: uuid('banner_media_id').references(() => media.id, { onDelete: 'set null' }),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** Soft delete: results and history stay consistent. */
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    uniqueIndex('teams_guild_name_uq')
      .on(t.guildId, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
    index('teams_guild_idx').on(t.guildId),
  ],
);

export const teamMembers = pgTable(
  'team_members',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    role: memberRoleEnum('role').notNull(),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
  },
  (t) => [
    // A player is in the active roster (captain/player/substitute) of at most one team per server.
    uniqueIndex('team_members_one_roster_uq')
      .on(t.guildId, t.playerId)
      .where(sql`${t.leftAt} is null and ${t.role} in ('captain','player','substitute')`),
    // At most one active membership per (team, player).
    uniqueIndex('team_members_team_player_uq')
      .on(t.teamId, t.playerId)
      .where(sql`${t.leftAt} is null`),
    // At most one active captain per team.
    uniqueIndex('team_members_one_captain_uq')
      .on(t.teamId)
      .where(sql`${t.leftAt} is null and ${t.role} = 'captain'`),
    index('team_members_team_idx').on(t.teamId),
  ],
);

export const transfers = pgTable(
  'transfers',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    fromTeamId: uuid('from_team_id').references(() => teams.id, { onDelete: 'set null' }),
    toTeamId: uuid('to_team_id').references(() => teams.id, { onDelete: 'set null' }),
    actorId: text('actor_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('transfers_player_idx').on(t.playerId)],
);

// ─── Tournaments ───────────────────────────────────────────────────────────
export const tournaments = pgTable(
  'tournaments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    game: text('game').notNull(),
    format: tournamentFormatEnum('format').notNull(),
    status: tournamentStatusEnum('status').notNull().default('registration'),
    maxTeams: integer('max_teams').notNull(),
    minRosterSize: integer('min_roster_size').notNull().default(1),
    requirements: text('requirements'),
    bestOf: integer('best_of').notNull().default(1),
    finalBestOf: integer('final_best_of'),
    swissRounds: integer('swiss_rounds'),
    groupCount: integer('group_count'),
    advancePerGroup: integer('advance_per_group'),
    startsAt: ts('starts_at'),
    logoMediaId: uuid('logo_media_id').references(() => media.id, { onDelete: 'set null' }),
    bannerMediaId: uuid('banner_media_id').references(() => media.id, { onDelete: 'set null' }),
    /** Bracket image style: preset theme, optional custom accent, neon glow, background picture. */
    bracketTheme: text('bracket_theme').notNull().default('violet'),
    bracketColor: integer('bracket_color'),
    bracketNeon: boolean('bracket_neon').notNull().default(true),
    bracketBgMediaId: uuid('bracket_bg_media_id').references(() => media.id, { onDelete: 'set null' }),
    winnerTeamId: uuid('winner_team_id').references(() => teams.id, { onDelete: 'set null' }),
    runnerUpTeamId: uuid('runner_up_team_id').references(() => teams.id, { onDelete: 'set null' }),
    /** Format-specific progress (e.g. current swiss round, playoffs generated). */
    state: jsonb('state').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    startedAt: ts('started_at'),
    completedAt: ts('completed_at'),
  },
  (t) => [index('tournaments_guild_idx').on(t.guildId)],
);

export const tournamentEntries = pgTable(
  'tournament_entries',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    status: entryStatusEnum('status').notNull().default('pending'),
    seed: integer('seed'),
    groupIndex: integer('group_index'),
    registeredBy: text('registered_by').notNull(),
    createdAt: createdAt(),
  },
  // Double-registration protection at database level.
  (t) => [uniqueIndex('entries_tournament_team_uq').on(t.tournamentId, t.teamId)],
);

// ─── Matches (tournament or standalone scrims/friendlies) ──────────────────
export const matches = pgTable(
  'matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'cascade' }),
    kind: matchKindEnum('kind').notNull().default('tournament'),
    game: text('game').notNull(),
    /** Human-friendly number, unique within a tournament (#1, #2, …). */
    number: integer('number').notNull().default(0),
    stage: matchStageEnum('stage').notNull().default('main'),
    round: integer('round').notNull().default(1),
    position: integer('position').notNull().default(0),
    groupIndex: integer('group_index'),
    bestOf: integer('best_of').notNull().default(1),
    team1Id: uuid('team1_id').references(() => teams.id, { onDelete: 'set null' }),
    team2Id: uuid('team2_id').references(() => teams.id, { onDelete: 'set null' }),
    score1: integer('score1'),
    score2: integer('score2'),
    winnerId: uuid('winner_id').references(() => teams.id, { onDelete: 'set null' }),
    loserId: uuid('loser_id').references(() => teams.id, { onDelete: 'set null' }),
    forfeit: boolean('forfeit').notNull().default(false),
    status: matchStatusEnum('status').notNull().default('pending'),
    nextMatchId: uuid('next_match_id'),
    nextSlot: integer('next_slot'),
    loserNextMatchId: uuid('loser_next_match_id'),
    loserNextSlot: integer('loser_next_slot'),
    reportedBy: text('reported_by'),
    reportedByTeamId: uuid('reported_by_team_id'),
    reportedScore1: integer('reported_score1'),
    reportedScore2: integer('reported_score2'),
    reportedAt: ts('reported_at'),
    validatedBy: text('validated_by'),
    mvpPlayerId: uuid('mvp_player_id').references(() => players.id, { onDelete: 'set null' }),
    scheduledAt: ts('scheduled_at'),
    completedAt: ts('completed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('matches_guild_idx').on(t.guildId),
    index('matches_tournament_idx').on(t.tournamentId),
    index('matches_team1_idx').on(t.team1Id),
    index('matches_team2_idx').on(t.team2Id),
  ],
);

/** Lineup snapshot taken when a result is validated: source of individual stats. */
export const matchParticipants = pgTable(
  'match_participants',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    wasCaptain: boolean('was_captain').notNull().default(false),
    won: boolean('won').notNull(),
  },
  (t) => [
    uniqueIndex('participants_match_player_uq').on(t.matchId, t.playerId),
    index('participants_player_idx').on(t.playerId),
  ],
);

// ─── Events ────────────────────────────────────────────────────────────────
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    type: eventTypeEnum('type').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    imageMediaId: uuid('image_media_id').references(() => media.id, { onDelete: 'set null' }),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    capacity: integer('capacity'),
    status: eventStatusEnum('status').notNull().default('scheduled'),
    reminderMinutes: integer('reminder_minutes').notNull().default(60),
    reminderSentAt: ts('reminder_sent_at'),
    channelId: text('channel_id'),
    messageId: text('message_id'),
    discordEventId: text('discord_event_id'),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'set null' }),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('events_guild_idx').on(t.guildId), index('events_starts_idx').on(t.startsAt)],
);

export const eventRegistrations = pgTable(
  'event_registrations',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('event_reg_uq').on(t.eventId, t.userId)],
);

// ─── Awards / achievements ─────────────────────────────────────────────────
export const awards = pgTable(
  'awards',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    playerId: uuid('player_id').references(() => players.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'set null' }),
    matchId: uuid('match_id').references(() => matches.id, { onDelete: 'set null' }),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
    note: text('note'),
    /** Null when granted automatically from recorded results. */
    awardedBy: text('awarded_by'),
    /** Prevents granting the same automatic award twice. */
    dedupeKey: text('dedupe_key'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('awards_dedupe_uq').on(t.guildId, t.dedupeKey),
    index('awards_player_idx').on(t.playerId),
    index('awards_team_idx').on(t.teamId),
  ],
);

// ─── MVP votes ─────────────────────────────────────────────────────────────

/** Community vote for the MVP of a tournament or of a match. */
export const mvpPolls = pgTable(
  'mvp_polls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    tournamentId: uuid('tournament_id').references(() => tournaments.id, { onDelete: 'cascade' }),
    matchId: uuid('match_id').references(() => matches.id, { onDelete: 'cascade' }),
    /** Player ids allowed as answers (max 25, a Discord menu limit). */
    candidates: jsonb('candidates').$type<string[]>().notNull(),
    channelId: text('channel_id'),
    messageId: text('message_id'),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    closesAt: ts('closes_at').notNull(),
    winnerPlayerId: uuid('winner_player_id').references(() => players.id, { onDelete: 'set null' }),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
    closedAt: ts('closed_at'),
  },
  (t) => [index('mvp_polls_guild_idx').on(t.guildId), index('mvp_polls_due_idx').on(t.status, t.closesAt)],
);

export const mvpVotes = pgTable(
  'mvp_votes',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => mvpPolls.id, { onDelete: 'cascade' }),
    voterId: text('voter_id').notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('mvp_votes_one_per_voter_uq').on(t.pollId, t.voterId)],
);

// ─── Audit log ─────────────────────────────────────────────────────────────
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    guildId: text('guild_id')
      .notNull()
      .references(() => guilds.id, { onDelete: 'cascade' }),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_guild_created_idx').on(t.guildId, t.createdAt),
    index('audit_target_idx').on(t.targetType, t.targetId),
  ],
);

export type Guild = typeof guilds.$inferSelect;
export type Player = typeof players.$inferSelect;
export type Team = typeof teams.$inferSelect;
export type TeamMember = typeof teamMembers.$inferSelect;
export type MemberRole = (typeof memberRoleEnum.enumValues)[number];
export type Tournament = typeof tournaments.$inferSelect;
export type TournamentFormat = (typeof tournamentFormatEnum.enumValues)[number];
export type TournamentEntry = typeof tournamentEntries.$inferSelect;
export type Match = typeof matches.$inferSelect;
export type NewMatch = typeof matches.$inferInsert;
export type MatchStage = (typeof matchStageEnum.enumValues)[number];
export type GuildEvent = typeof events.$inferSelect;
export type EventType = (typeof eventTypeEnum.enumValues)[number];
export type Award = typeof awards.$inferSelect;
export type Media = typeof media.$inferSelect;
export type MvpPoll = typeof mvpPolls.$inferSelect;
