-- Additive idempotent upgrade migration (mirrors supabase/migrations/20261201000000_byte_forge_schema.sql)
CREATE TABLE IF NOT EXISTS public.profiles (
  user_id uuid PRIMARY KEY,
  email text,
  starter_grant_claimed boolean NOT NULL DEFAULT false,
  starter_grant_tokens integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.token_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  amount integer NOT NULL,
  kind text NOT NULL,
  engine_id text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.stripe_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  user_id uuid,
  pack_id text,
  tokens_granted integer NOT NULL DEFAULT 0,
  amount_cents integer NOT NULL DEFAULT 0,
  checkout_session_id text,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.scheduled_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  engine_id text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekly')),
  prompt text NOT NULL DEFAULT '',
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_status text,
  last_error text,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.engine_runs
  ADD COLUMN IF NOT EXISTS manual_hours_saved numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api_dollars_saved numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scheduled_run_id uuid;
