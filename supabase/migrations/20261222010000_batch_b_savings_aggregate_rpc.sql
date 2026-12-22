-- Batch B: SQL aggregate RPC for cumulative user savings (avoids scanning/loading all engine_runs rows into JS memory)
-- Scoped strictly to auth.uid() with SECURITY INVOKER and granted to authenticated users only.

CREATE OR REPLACE FUNCTION public.get_user_savings_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  hours_saved numeric(12, 2);
  dollars_saved numeric(12, 2);
  run_count bigint;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  SELECT
    COALESCE(SUM(manual_hours_saved), 0)::numeric(12, 2),
    COALESCE(SUM(api_dollars_saved), 0)::numeric(12, 2),
    COUNT(*)::bigint
  INTO hours_saved, dollars_saved, run_count
  FROM public.engine_runs
  WHERE user_id = uid;

  RETURN jsonb_build_object(
    'totalManualHoursSaved', hours_saved,
    'totalApiDollarsSaved', dollars_saved,
    'totalRuns', run_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_savings_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_savings_summary() TO authenticated, service_role;
