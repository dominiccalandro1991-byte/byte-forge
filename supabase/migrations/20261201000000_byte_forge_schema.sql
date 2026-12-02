-- Byte-Forge / EngineCore — Complete Idempotent Schema & RLS Migration
-- Safe to run from scratch on a fresh Supabase project OR re-run additively.

-- 1. Profiles (tracks one-time starter Spark token grant)
CREATE TABLE IF NOT EXISTS public.profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  starter_grant_claimed boolean NOT NULL DEFAULT false,
  starter_grant_tokens integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS starter_grant_claimed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS starter_grant_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

GRANT SELECT ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
CREATE POLICY "Users read own profile"
  ON public.profiles FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 2. Token balances: one row per user, non-negative balance enforced at DB level
CREATE TABLE IF NOT EXISTS public.token_balances (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.token_balances TO authenticated;
GRANT ALL ON public.token_balances TO service_role;
ALTER TABLE public.token_balances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own balance" ON public.token_balances;
CREATE POLICY "Users read own balance"
  ON public.token_balances FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 3. Token ledger: immutable audit trail of every credit/debit
CREATE TABLE IF NOT EXISTS public.token_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount integer NOT NULL,
  kind text NOT NULL,
  engine_id text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_token_ledger_user_created
  ON public.token_ledger (user_id, created_at DESC);

GRANT SELECT ON public.token_ledger TO authenticated;
GRANT ALL ON public.token_ledger TO service_role;
ALTER TABLE public.token_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own ledger" ON public.token_ledger;
CREATE POLICY "Users read own ledger"
  ON public.token_ledger FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- Compatibility view if legacy queries inspect token_transactions
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'token_transactions'
  ) THEN
    EXECUTE 'CREATE VIEW public.token_transactions AS SELECT id, user_id, amount, kind, engine_id, note, created_at FROM public.token_ledger';
    EXECUTE 'GRANT SELECT ON public.token_transactions TO authenticated, service_role';
  END IF;
END $$;

-- 4. Stripe events: idempotent webhook deduplication
CREATE TABLE IF NOT EXISTS public.stripe_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  pack_id text,
  tokens_granted integer NOT NULL DEFAULT 0,
  amount_cents integer NOT NULL DEFAULT 0,
  checkout_session_id text,
  processed_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.stripe_events TO authenticated;
GRANT ALL ON public.stripe_events TO service_role;
ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own stripe events" ON public.stripe_events;
CREATE POLICY "Users read own stripe events"
  ON public.stripe_events FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 5. Orders for token pack purchases (server-managed; clients can only read own orders)
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pack_id text NOT NULL,
  tokens integer NOT NULL,
  amount_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  provider_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_created
  ON public.orders (user_id, created_at DESC);

GRANT SELECT ON public.orders TO authenticated;
GRANT ALL ON public.orders TO service_role;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own orders" ON public.orders;
CREATE POLICY "Users read own orders"
  ON public.orders FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 6. Engine runs history (includes estimated manual hours & API $ saved)
CREATE TABLE IF NOT EXISTS public.engine_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  engine_id text NOT NULL,
  prompt text NOT NULL,
  result text,
  tokens_spent integer NOT NULL DEFAULT 0,
  manual_hours_saved numeric(10, 2) NOT NULL DEFAULT 0,
  api_dollars_saved numeric(10, 2) NOT NULL DEFAULT 0,
  scheduled_run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.engine_runs
  ADD COLUMN IF NOT EXISTS manual_hours_saved numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api_dollars_saved numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scheduled_run_id uuid;

CREATE INDEX IF NOT EXISTS idx_engine_runs_user_created
  ON public.engine_runs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_engine_runs_user_engine_created
  ON public.engine_runs (user_id, engine_id, created_at DESC);

GRANT SELECT, INSERT ON public.engine_runs TO authenticated;
GRANT ALL ON public.engine_runs TO service_role;
ALTER TABLE public.engine_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own runs" ON public.engine_runs;
CREATE POLICY "Users read own runs"
  ON public.engine_runs FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own runs" ON public.engine_runs;
CREATE POLICY "Users insert own runs"
  ON public.engine_runs FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

-- 7. Scheduled recurring diagnostic runs
CREATE TABLE IF NOT EXISTS public.scheduled_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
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

CREATE INDEX IF NOT EXISTS idx_scheduled_runs_due
  ON public.scheduled_runs (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_runs_user_created
  ON public.scheduled_runs (user_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.scheduled_runs TO authenticated;
GRANT ALL ON public.scheduled_runs TO service_role;
ALTER TABLE public.scheduled_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own scheduled runs" ON public.scheduled_runs;
CREATE POLICY "Users read own scheduled runs"
  ON public.scheduled_runs FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own scheduled runs" ON public.scheduled_runs;
CREATE POLICY "Users insert own scheduled runs"
  ON public.scheduled_runs FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own scheduled runs" ON public.scheduled_runs;
CREATE POLICY "Users update own scheduled runs"
  ON public.scheduled_runs FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own scheduled runs" ON public.scheduled_runs;
CREATE POLICY "Users delete own scheduled runs"
  ON public.scheduled_runs FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- 8. Atomic RPC: spend_tokens (caller must match auth.uid() or be service_role)
CREATE OR REPLACE FUNCTION public.spend_tokens(_user_id uuid, _amount integer, _engine_id text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_balance integer;
  caller_role text := current_setting('request.jwt.claim.role', true);
BEGIN
  IF _amount IS NULL OR _amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  IF caller_role IS DISTINCT FROM 'service_role' AND auth.uid() IS DISTINCT FROM _user_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.token_balances (user_id, balance)
  VALUES (_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.token_balances
  SET balance = balance - _amount, updated_at = now()
  WHERE user_id = _user_id AND balance >= _amount
  RETURNING balance INTO new_balance;

  IF new_balance IS NULL THEN
    RAISE EXCEPTION 'insufficient_tokens';
  END IF;

  INSERT INTO public.token_ledger (user_id, amount, kind, engine_id)
  VALUES (_user_id, -_amount, 'spend', _engine_id);

  RETURN new_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.spend_tokens(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.spend_tokens(uuid, integer, text) TO authenticated, service_role;

-- 9. Atomic RPC: grant_tokens (RESTRICTED TO service_role ONLY — prevents client token farming)
CREATE OR REPLACE FUNCTION public.grant_tokens(_user_id uuid, _amount integer, _kind text, _note text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_balance integer;
BEGIN
  IF _amount IS NULL OR _amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  INSERT INTO public.token_balances (user_id, balance)
  VALUES (_user_id, _amount)
  ON CONFLICT (user_id) DO UPDATE
  SET balance = token_balances.balance + _amount, updated_at = now()
  RETURNING balance INTO new_balance;

  INSERT INTO public.token_ledger (user_id, amount, kind, note)
  VALUES (_user_id, _amount, _kind, _note);

  RETURN new_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_tokens(uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_tokens(uuid, integer, text, text) TO service_role;

-- 10. Atomic RPC: claim_starter_grant (one-time 40 Free Spark Tokens per verified user)
CREATE OR REPLACE FUNCTION public.claim_starter_grant(_email text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  already_claimed boolean;
  grant_amount constant integer := 40;
  new_balance integer;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  INSERT INTO public.profiles (user_id, email)
  VALUES (uid, _email)
  ON CONFLICT (user_id) DO UPDATE
  SET email = COALESCE(public.profiles.email, EXCLUDED.email),
      updated_at = now();

  SELECT starter_grant_claimed INTO already_claimed
  FROM public.profiles
  WHERE user_id = uid
  FOR UPDATE;

  IF already_claimed THEN
    SELECT COALESCE(balance, 0) INTO new_balance
    FROM public.token_balances
    WHERE user_id = uid;

    RETURN jsonb_build_object(
      'claimed', false,
      'granted', 0,
      'balance', COALESCE(new_balance, 0)
    );
  END IF;

  UPDATE public.profiles
  SET starter_grant_claimed = true,
      starter_grant_tokens = grant_amount,
      updated_at = now()
  WHERE user_id = uid;

  INSERT INTO public.token_balances (user_id, balance)
  VALUES (uid, grant_amount)
  ON CONFLICT (user_id) DO UPDATE
  SET balance = token_balances.balance + grant_amount,
      updated_at = now()
  RETURNING balance INTO new_balance;

  INSERT INTO public.token_ledger (user_id, amount, kind, note)
  VALUES (uid, grant_amount, 'starter_grant', 'Welcome Spark starter grant (40 tokens)');

  RETURN jsonb_build_object(
    'claimed', true,
    'granted', grant_amount,
    'balance', new_balance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_starter_grant(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_starter_grant(text) TO authenticated, service_role;

-- 11. Atomic RPC: fulfill_stripe_checkout (service_role ONLY, deduplicated by stripe event_id)
CREATE OR REPLACE FUNCTION public.fulfill_stripe_checkout(
  _event_id text,
  _event_type text,
  _user_id uuid,
  _pack_id text,
  _tokens integer,
  _amount_cents integer,
  _order_id uuid,
  _session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inserted_event text;
  new_balance integer;
BEGIN
  IF _tokens IS NULL OR _tokens <= 0 THEN
    RAISE EXCEPTION 'invalid_tokens';
  END IF;

  INSERT INTO public.stripe_events (
    event_id, event_type, user_id, pack_id, tokens_granted, amount_cents, checkout_session_id
  )
  VALUES (
    _event_id, _event_type, _user_id, _pack_id, _tokens, _amount_cents, _session_id
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING event_id INTO inserted_event;

  IF inserted_event IS NULL THEN
    SELECT COALESCE(balance, 0) INTO new_balance
    FROM public.token_balances
    WHERE user_id = _user_id;

    RETURN jsonb_build_object(
      'duplicate', true,
      'balance', COALESCE(new_balance, 0)
    );
  END IF;

  IF _order_id IS NOT NULL THEN
    UPDATE public.orders
    SET status = 'completed', provider_ref = COALESCE(provider_ref, _session_id)
    WHERE id = _order_id AND user_id = _user_id;
  END IF;

  IF NOT FOUND OR _order_id IS NULL THEN
    INSERT INTO public.orders (user_id, pack_id, tokens, amount_cents, status, provider_ref)
    VALUES (_user_id, _pack_id, _tokens, _amount_cents, 'completed', _session_id);
  END IF;

  INSERT INTO public.token_balances (user_id, balance)
  VALUES (_user_id, _tokens)
  ON CONFLICT (user_id) DO UPDATE
  SET balance = token_balances.balance + _tokens,
      updated_at = now()
  RETURNING balance INTO new_balance;

  INSERT INTO public.token_ledger (user_id, amount, kind, note)
  VALUES (_user_id, _tokens, 'purchase', _pack_id || ' pack (' || _tokens || ' tokens) · ' || _session_id);

  RETURN jsonb_build_object(
    'duplicate', false,
    'balance', new_balance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_stripe_checkout(text, text, uuid, text, integer, integer, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_stripe_checkout(text, text, uuid, text, integer, integer, uuid, text) TO service_role;

-- 12. Auth signup trigger: automatically provision profile & 40 starter Spark tokens on new user creation
CREATE OR REPLACE FUNCTION public.handle_new_user_starter_grant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  grant_amount constant integer := 40;
BEGIN
  INSERT INTO public.profiles (user_id, email, starter_grant_claimed, starter_grant_tokens)
  VALUES (NEW.id, NEW.email, true, grant_amount)
  ON CONFLICT (user_id) DO NOTHING;

  IF FOUND THEN
    INSERT INTO public.token_balances (user_id, balance)
    VALUES (NEW.id, grant_amount)
    ON CONFLICT (user_id) DO UPDATE
    SET balance = token_balances.balance + grant_amount,
        updated_at = now();

    INSERT INTO public.token_ledger (user_id, amount, kind, note)
    VALUES (NEW.id, grant_amount, 'starter_grant', 'Welcome Spark starter grant (40 tokens)');
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_starter_grant ON auth.users;
CREATE TRIGGER on_auth_user_created_starter_grant
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_starter_grant();
