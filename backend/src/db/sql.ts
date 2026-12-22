import type { Pool, PoolClient } from 'pg';

export type Db = Pool | PoolClient;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS dining_tables (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 20),
  emoji text NOT NULL DEFAULT '🍚' CHECK (char_length(emoji) BETWEEN 1 AND 16),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO dining_tables (id, name, emoji, position)
VALUES ('home', '小两口食堂', '🍚', 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS access_codes (
  id text PRIMARY KEY,
  table_id text NOT NULL REFERENCES dining_tables(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE CHECK (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$'),
  label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 30),
  kind text NOT NULL CHECK (kind IN ('long', 'temp')),
  expires_at timestamptz,
  created_by text NOT NULL DEFAULT 'admin' CHECK (created_by IN ('admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'long' AND expires_at IS NULL) OR (kind = 'temp' AND expires_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS access_codes_table_idx ON access_codes(table_id, created_at DESC);

-- 一个人一个账号：用个人专属码进入；身份（点餐 / 后厨）按地方分配。
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 20),
  code text NOT NULL UNIQUE CHECK (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$'),
  is_admin boolean NOT NULL DEFAULT false,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_name_key ON users (lower(btrim(name)));

-- 成员与地方的关系。所有成员都可以点餐；is_chef 表示还能进后厨。
-- 同一个地方可以既当顾客又当大厨；不同地方可有不同身份。
CREATE TABLE IF NOT EXISTS memberships (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  table_id text NOT NULL REFERENCES dining_tables(id) ON DELETE CASCADE,
  is_chef boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, table_id)
);

CREATE INDEX IF NOT EXISTS memberships_table_idx ON memberships(table_id);

CREATE TABLE IF NOT EXISTS order_sessions (
  token_hash text PRIMARY KEY,
  code_id text REFERENCES access_codes(id) ON DELETE CASCADE,
  table_id text NOT NULL REFERENCES dining_tables(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('member', 'guest')),
  user_id text REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT order_sessions_principal_check
    CHECK ((code_id IS NOT NULL) <> (user_id IS NOT NULL))
);

-- 旧库升级：点餐会话从“只认访问码”扩展为“可以认人”。
ALTER TABLE order_sessions ALTER COLUMN code_id DROP NOT NULL;
ALTER TABLE order_sessions ADD COLUMN IF NOT EXISTS user_id text REFERENCES users(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'order_sessions_principal_check'
      AND conrelid = 'order_sessions'::regclass
  ) THEN
    ALTER TABLE order_sessions
      ADD CONSTRAINT order_sessions_principal_check
      CHECK ((code_id IS NOT NULL) <> (user_id IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS order_sessions_code_idx ON order_sessions(code_id);
CREATE INDEX IF NOT EXISTS order_sessions_user_idx ON order_sessions(user_id);
CREATE INDEX IF NOT EXISTS order_sessions_table_idx ON order_sessions(table_id);
CREATE INDEX IF NOT EXISTS order_sessions_expires_idx ON order_sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_sessions_expires_idx ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS categories (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 16),
  emoji text NOT NULL DEFAULT '🍚' CHECK (char_length(emoji) BETWEEN 1 AND 16),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  emoji text NOT NULL DEFAULT '🍽️' CHECK (char_length(emoji) BETWEEN 1 AND 16),
  category_id text NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  tag text NOT NULL DEFAULT '' CHECK (char_length(tag) <= 20),
  difficulty text NOT NULL DEFAULT '简单' CHECK (char_length(difficulty) <= 12),
  minutes integer NOT NULL DEFAULT 30 CHECK (minutes BETWEEN 1 AND 240),
  colors jsonb NOT NULL DEFAULT '["#FFE4D5","#F4A983"]'::jsonb
    CHECK (jsonb_typeof(colors) = 'array' AND jsonb_array_length(colors) = 2),
  image text CHECK (image IS NULL OR image LIKE '/uploads/dishes/%'),
  ingredients jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(ingredients) = 'array'),
  calories integer CHECK (calories IS NULL OR (calories BETWEEN 0 AND 5000)),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(steps) = 'array'),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dishes_category_idx ON dishes(category_id);
CREATE INDEX IF NOT EXISTS dishes_position_idx ON dishes(position, id);

-- 点餐端分享的菜谱：先存成草稿，后厨审核通过后才写入 dishes 并上架。
CREATE TABLE IF NOT EXISTS recipe_submissions (
  id text PRIMARY KEY,
  table_id text NOT NULL REFERENCES dining_tables(id) ON DELETE CASCADE,
  code_id text REFERENCES access_codes(id) ON DELETE SET NULL,
  source_url text NOT NULL CHECK (char_length(source_url) <= 2048),
  source_site text NOT NULL DEFAULT '' CHECK (char_length(source_site) <= 60),
  source_title text NOT NULL DEFAULT '' CHECK (char_length(source_title) <= 300),
  source_excerpt text NOT NULL DEFAULT '' CHECK (char_length(source_excerpt) <= 4000),
  user_note text NOT NULL DEFAULT '' CHECK (char_length(user_note) <= 300),
  import_warning text NOT NULL DEFAULT '' CHECK (char_length(import_warning) <= 300),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'published', 'rejected')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 30),
  emoji text NOT NULL DEFAULT '🍽️' CHECK (char_length(emoji) BETWEEN 1 AND 16),
  category_id text REFERENCES categories(id) ON DELETE SET NULL,
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  tag text NOT NULL DEFAULT '' CHECK (char_length(tag) <= 20),
  difficulty text NOT NULL DEFAULT '简单' CHECK (char_length(difficulty) <= 12),
  minutes integer NOT NULL DEFAULT 30 CHECK (minutes BETWEEN 1 AND 240),
  colors jsonb NOT NULL DEFAULT '["#FFE4D5","#F4A983"]'::jsonb
    CHECK (jsonb_typeof(colors) = 'array' AND jsonb_array_length(colors) = 2),
  ingredients jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(ingredients) = 'array'),
  calories integer CHECK (calories IS NULL OR (calories BETWEEN 0 AND 5000)),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(steps) = 'array'),
  review_note text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 300),
  published_dish_id text REFERENCES dishes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);

CREATE INDEX IF NOT EXISTS recipe_submissions_status_idx
  ON recipe_submissions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS recipe_submissions_table_idx
  ON recipe_submissions(table_id, created_at DESC);
CREATE INDEX IF NOT EXISTS recipe_submissions_dish_idx
  ON recipe_submissions(published_dish_id);

CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  number integer NOT NULL UNIQUE,
  table_id text NOT NULL DEFAULT 'home' REFERENCES dining_tables(id) ON DELETE RESTRICT,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  title text NOT NULL DEFAULT '' CONSTRAINT orders_title_length_check CHECK (char_length(title) <= 30),
  rating smallint CONSTRAINT orders_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  review text NOT NULL DEFAULT '' CONSTRAINT orders_review_length_check CHECK (char_length(review) <= 300),
  serve_after_minutes integer NOT NULL DEFAULT 0
    CHECK (serve_after_minutes IN (0, 30, 60, 90, 120)),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'cooking', 'done', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  cooking_at timestamptz,
  done_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by text CHECK (cancelled_by IS NULL OR cancelled_by IN ('chef', 'customer')),
  cancel_reason text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 200),
  last_added_at timestamptz,
  active_slot integer GENERATED ALWAYS AS (
    CASE WHEN status IN ('pending', 'accepted', 'cooking') THEN 1 ELSE NULL END
  ) STORED
);

CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC, number DESC);

-- 订单记下下单的人。名字做成快照，成员改名或删除后历史订单仍能看出当时是谁点的。
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_user_id text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_name text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_created_by_user_fkey'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_created_by_user_fkey
      FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_created_by_idx ON orders(created_by_user_id);

-- 旧库升级：订单名称、评分和用餐记录文字。
ALTER TABLE orders ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS rating smallint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS review text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_title_length_check'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_title_length_check CHECK (char_length(title) <= 30);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_rating_check'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_review_length_check'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_review_length_check CHECK (char_length(review) <= 300);
  END IF;
END $$;

-- 旧库升级：订单按“点餐的地方”各自允许一个活动单。
ALTER TABLE orders ADD COLUMN IF NOT EXISTS table_id text;
UPDATE orders SET table_id = 'home' WHERE table_id IS NULL;
ALTER TABLE orders ALTER COLUMN table_id SET DEFAULT 'home';
ALTER TABLE orders ALTER COLUMN table_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_table_id_fkey'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_table_id_fkey
      FOREIGN KEY (table_id) REFERENCES dining_tables(id) ON DELETE RESTRICT;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_one_active_unique'
      AND conrelid = 'orders'::regclass
  ) THEN
    ALTER TABLE orders DROP CONSTRAINT orders_one_active_unique;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_one_active_table_unique
  ON orders(table_id, active_slot)
  WHERE active_slot IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id bigserial PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) > 0),
  emoji text NOT NULL DEFAULT '🍽️',
  minutes integer NOT NULL DEFAULT 10 CHECK (minutes BETWEEN 0 AND 600),
  qty integer NOT NULL CHECK (qty BETWEEN 1 AND 9),
  position integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id, position, id);

CREATE TABLE IF NOT EXISTS order_photos (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  filename text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_photos_order_idx ON order_photos(order_id, position, id);

CREATE SEQUENCE IF NOT EXISTS order_number_seq
  AS integer
  START WITH 1001
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;
`;

export const SCHEMA_VERSION = 5;

export async function migrateDatabase(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_canteen_schema')::bigint)");
    await client.query(SCHEMA_SQL);
    await client.query(
      `INSERT INTO app_meta(key, value)
       VALUES ('schema_version', to_jsonb($1::int))
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SCHEMA_VERSION]
    );
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 保留原始错误。
    }
    throw error;
  } finally {
    client.release();
  }
}
