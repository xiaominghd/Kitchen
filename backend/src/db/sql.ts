import type { Pool, PoolClient } from 'pg';

export type Db = Pool | PoolClient;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb
);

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

CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  number integer NOT NULL UNIQUE,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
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
  ) STORED,
  CONSTRAINT orders_one_active_unique UNIQUE (active_slot)
);

CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC, number DESC);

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

CREATE SEQUENCE IF NOT EXISTS order_number_seq
  AS integer
  START WITH 1001
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;
`;

export const SCHEMA_VERSION = 1;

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
