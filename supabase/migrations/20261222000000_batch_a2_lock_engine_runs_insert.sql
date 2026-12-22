-- Batch A2: Lock down direct authenticated INSERT on public.engine_runs.
-- Run records must only be written by the server via service_role after token spend & validation.

REVOKE INSERT ON public.engine_runs FROM authenticated;
DROP POLICY IF EXISTS "Users insert own runs" ON public.engine_runs;
