-- Pool Arena: create all database tables.
-- Paste this whole file into the Neon "SQL Editor" and click Run (once).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(24) NOT NULL,
  avatar_seed varchar(64) NOT NULL,
  google_sub varchar(255),
  email varchar(320),
  picture_url text,
  is_guest boolean NOT NULL DEFAULT true,
  coins integer NOT NULL DEFAULT 500,
  gems integer NOT NULL DEFAULT 0,
  login_streak integer NOT NULL DEFAULT 0,
  last_daily_claim varchar(10),
  appearance jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_uq ON users (username);
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_uq ON users (google_sub);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash varchar(64) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS rank_profiles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode varchar(16) NOT NULL,
  season varchar(16) NOT NULL,
  points integer NOT NULL DEFAULT 0,
  highest_points integer NOT NULL DEFAULT 0,
  wins integer NOT NULL DEFAULT 0,
  losses integer NOT NULL DEFAULT 0,
  current_streak integer NOT NULL DEFAULT 0,
  best_streak integer NOT NULL DEFAULT 0,
  highest_break integer NOT NULL DEFAULT 0,
  total_earnings integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, mode, season)
);

CREATE TABLE IF NOT EXISTS season_history (
  id serial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  season varchar(16) NOT NULL,
  mode varchar(16) NOT NULL,
  points integer NOT NULL,
  wins integer NOT NULL,
  losses integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS season_history_uq ON season_history (user_id, mode, season);

CREATE TABLE IF NOT EXISTS matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode varchar(16) NOT NULL,
  kind varchar(16) NOT NULL,
  status varchar(16) NOT NULL,
  room_code varchar(8),
  host_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guest_id uuid REFERENCES users(id) ON DELETE SET NULL,
  is_ai boolean NOT NULL DEFAULT false,
  ai_level integer NOT NULL DEFAULT 0,
  state jsonb NOT NULL,
  version integer NOT NULL DEFAULT 0,
  winner_seat integer,
  end_reason varchar(64),
  rewards_applied boolean NOT NULL DEFAULT false,
  season varchar(16) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS matches_queue_idx ON matches (status, kind, mode);
CREATE UNIQUE INDEX IF NOT EXISTS matches_room_code_uq ON matches (room_code);

CREATE TABLE IF NOT EXISTS match_events (
  id serial PRIMARY KEY,
  match_id uuid NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id uuid,
  seat integer,
  kind varchar(32) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS match_events_match_idx ON match_events (match_id);

CREATE TABLE IF NOT EXISTS shop_items (
  code varchar(64) PRIMARY KEY,
  category varchar(32) NOT NULL,
  name varchar(80) NOT NULL,
  description text NOT NULL,
  rarity varchar(16) NOT NULL,
  price_coins integer NOT NULL,
  limited boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS user_items (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_code varchar(64) NOT NULL REFERENCES shop_items(code),
  equipped boolean NOT NULL DEFAULT false,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_code)
);

CREATE TABLE IF NOT EXISTS purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_code varchar(64) NOT NULL,
  price_charged integer NOT NULL,
  idempotency_key varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS purchases_idem_uq ON purchases (user_id, idempotency_key);

CREATE TABLE IF NOT EXISTS coin_ledger (
  id serial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta integer NOT NULL,
  reason varchar(64) NOT NULL,
  ref_id varchar(128),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reward_claims (
  id serial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reward_key varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS reward_claims_uq ON reward_claims (user_id, reward_key);

CREATE TABLE IF NOT EXISTS security_log (
  id serial PRIMARY KEY,
  user_id uuid,
  ip varchar(64),
  event varchar(64) NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
