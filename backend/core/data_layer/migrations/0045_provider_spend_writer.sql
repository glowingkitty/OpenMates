SET LOCAL search_path TO pg_catalog;

DO $provider_spend_writer$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_provider_spend_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing provider spend writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_provider_spend_write') IS NULL THEN
        CREATE ROLE om_data_provider_spend_write NOLOGIN NOINHERIT;
    END IF;
END;
$provider_spend_writer$;

CREATE FUNCTION public.openmates_lock_provider_spend_pool(pool_id text, observed_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog
SET TimeZone = 'UTC'
AS $lock$
DECLARE
    ledger_pool public.provider_credit_pools%ROWTYPE;
    projected jsonb;
BEGIN
    SELECT * INTO ledger_pool FROM public.provider_credit_pools WHERE id = pool_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pool_not_found' USING ERRCODE = 'OM404'; END IF;
    projected := public.openmates_provider_pool_projection(ledger_pool, observed_at);
    IF (projected ->> 'expires_at')::timestamptz IS DISTINCT FROM date_trunc('milliseconds', ledger_pool.expires_at) THEN
        UPDATE public.provider_credit_pools
        SET expires_at = (projected ->> 'expires_at')::timestamptz,
            grant_microusd = (projected ->> 'grant_microusd')::bigint,
            remaining_microusd = (projected ->> 'remaining_microusd')::bigint,
            tracked_commitment_microusd = (projected ->> 'tracked_commitment_microusd')::bigint
        WHERE id = pool_id;
    END IF;
    RETURN projected;
END;
$lock$;
REVOKE ALL ON FUNCTION public.openmates_lock_provider_spend_pool(text, timestamptz) FROM PUBLIC;

-- This entry point receives normalized ledger fields from the authenticated
-- Rust workload and has no access to provider credentials.
CREATE FUNCTION public.openmates_write_provider_spend(operation text, request jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
DECLARE
    observed_at timestamptz := date_trunc('milliseconds', statement_timestamp());
    target_pool text := request ->> 'pool_id';
    key_id text := request ->> 'key_id';
    attempt_id uuid := (request ->> 'attempt_id')::uuid;
    expires_at timestamptz := (request ->> 'expires_at')::timestamptz;
    finish_by timestamptz := (request ->> 'finish_by')::timestamptz;
    grant_amount bigint := (request ->> 'grant_microusd')::bigint;
    monthly_grant bigint := (request ->> 'monthly_grant_microusd')::bigint;
    remaining_amount bigint := (request ->> 'remaining_microusd')::bigint;
    commitment bigint;
    budget bigint := (request ->> 'budget_microusd')::bigint;
    allow_paid boolean := (request ->> 'allow_paid')::boolean;
    money bigint;
    key_row public.provider_credit_keys%ROWTYPE;
    attempt_row public.provider_credit_attempts%ROWTYPE;
    pool_row public.provider_credit_pools%ROWTYPE;
    pool jsonb;
    admission text;
BEGIN
    CASE operation
    WHEN 'create_pool' THEN
        IF expires_at IS NULL OR expires_at <= observed_at OR grant_amount IS NULL
           OR remaining_amount IS NULL OR remaining_amount < 0 OR remaining_amount > grant_amount
           OR allow_paid IS NULL THEN
            RAISE EXCEPTION 'invalid_pool' USING ERRCODE = 'OM400';
        END IF;
        INSERT INTO public.provider_credit_pools (
            id, balance_source, grant_microusd, remaining_microusd, expires_at, renewal_day,
            monthly_grant_microusd, tracked_commitment_microusd, budget_microusd, allow_paid
        ) VALUES (
            target_pool, request ->> 'balance_source', grant_amount, remaining_amount, expires_at,
            extract(day FROM expires_at AT TIME ZONE 'UTC')::integer,
            monthly_grant, 0, budget, allow_paid
        )
        ON CONFLICT (id) DO NOTHING RETURNING * INTO pool_row;
        IF NOT FOUND THEN RAISE EXCEPTION 'pool_already_exists' USING ERRCODE = 'OM409'; END IF;
        RETURN public.openmates_provider_pool_projection(pool_row, observed_at);
    WHEN 'bind_key' THEN
        INSERT INTO public.provider_credit_keys (id, pool_id, expires_at)
        VALUES (key_id, target_pool, expires_at)
        ON CONFLICT (id) DO UPDATE SET pool_id = excluded.pool_id, expires_at = excluded.expires_at
        RETURNING * INTO key_row;
        PERFORM public.openmates_lock_provider_spend_pool(target_pool, observed_at);
        RETURN jsonb_build_object(
            'id', key_row.id, 'pool_id', key_row.pool_id,
            'expires_at', to_char(key_row.expires_at::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
    WHEN 'reserve' THEN
        money := (request ->> 'upper_bound_microusd')::bigint;
        IF finish_by IS NULL OR finish_by <= observed_at OR money IS NULL OR money <= 0 THEN
            RAISE EXCEPTION 'invalid_dispatch_deadline' USING ERRCODE = 'OM400';
        END IF;
        -- Enrollment and reservation share key-then-pool lock ordering.
        SELECT * INTO key_row FROM public.provider_credit_keys WHERE id = key_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'key_not_managed' USING ERRCODE = 'OM404'; END IF;
        pool := public.openmates_lock_provider_spend_pool(key_row.pool_id, observed_at);
        IF EXISTS (SELECT 1 FROM public.provider_credit_attempts WHERE id = attempt_id) THEN
            RETURN jsonb_build_object('admitted', false, 'reason', 'duplicate_attempt');
        END IF;
        expires_at := (pool ->> 'expires_at')::timestamptz;
        remaining_amount := (pool ->> 'remaining_microusd')::bigint;
        commitment := (pool ->> 'tracked_commitment_microusd')::bigint;
        budget := (pool ->> 'budget_microusd')::bigint;
        allow_paid := (pool ->> 'allow_paid')::boolean AND NOT coalesce((request ->> 'credit_only')::boolean, false);
        admission := CASE
            WHEN key_row.expires_at <= finish_by THEN 'key_expiring'
            WHEN budget - commitment < money THEN 'budget_exhausted'
            WHEN expires_at > finish_by AND remaining_amount >= money THEN 'covered'
            WHEN NOT allow_paid THEN 'credit_unavailable'
            WHEN expires_at <= finish_by AND expires_at > observed_at THEN 'period_ending'
            ELSE 'paid_allowed'
        END;
        IF admission NOT IN ('covered', 'paid_allowed') THEN
            RETURN jsonb_build_object('admitted', false, 'reason', admission);
        END IF;
        INSERT INTO public.provider_credit_attempts (
            id, key_id, pool_id, period_end, reserved_microusd, settled_microusd, created_at, finish_by
        ) VALUES (
            attempt_id, key_id, key_row.pool_id, expires_at, money, NULL, observed_at, finish_by
        )
        ON CONFLICT (id) DO NOTHING;
        IF NOT FOUND THEN RETURN jsonb_build_object('admitted', false, 'reason', 'duplicate_attempt'); END IF;
        UPDATE public.provider_credit_pools SET remaining_microusd = remaining_amount - money,
            tracked_commitment_microusd = commitment + money WHERE id = key_row.pool_id;
        RETURN jsonb_build_object('admitted', true, 'reason', admission);
    WHEN 'settle' THEN
        money := (request ->> 'actual_microusd')::bigint;
        IF money IS NULL OR money < 0 THEN RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'OM400'; END IF;
        SELECT * INTO attempt_row FROM public.provider_credit_attempts WHERE id = attempt_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'attempt_not_found' USING ERRCODE = 'OM404'; END IF;
        pool := public.openmates_lock_provider_spend_pool(attempt_row.pool_id, observed_at);
        SELECT * INTO STRICT attempt_row FROM public.provider_credit_attempts WHERE id = attempt_id;
        IF attempt_row.settled_microusd IS NOT NULL THEN
            IF attempt_row.settled_microusd::bigint <> money THEN
                RAISE EXCEPTION 'settlement_conflict' USING ERRCODE = 'OM409';
            END IF;
            RETURN jsonb_build_object('settled', true);
        END IF;
        IF (pool ->> 'expires_at')::timestamptz = date_trunc('milliseconds', attempt_row.period_end) THEN
            remaining_amount := attempt_row.reserved_microusd::bigint - money;
            UPDATE public.provider_credit_pools AS credits SET
                remaining_microusd = credits.remaining_microusd::bigint + remaining_amount,
                tracked_commitment_microusd = credits.tracked_commitment_microusd::bigint - remaining_amount
            WHERE credits.id = attempt_row.pool_id;
        END IF;
        UPDATE public.provider_credit_attempts SET settled_microusd = money WHERE id = attempt_id;
        RETURN jsonb_build_object('settled', true);
    WHEN 'set_budget' THEN
        pool := public.openmates_lock_provider_spend_pool(target_pool, observed_at);
        UPDATE public.provider_credit_pools SET budget_microusd = budget WHERE id = target_pool;
        RETURN pool || jsonb_build_object('budget_microusd', budget);
    WHEN 'set_paid' THEN
        IF allow_paid IS NULL THEN RAISE EXCEPTION 'invalid_paid_policy' USING ERRCODE = 'OM400'; END IF;
        pool := public.openmates_lock_provider_spend_pool(target_pool, observed_at);
        UPDATE public.provider_credit_pools AS credits SET allow_paid = (request ->> 'allow_paid')::boolean
            WHERE credits.id = target_pool;
        RETURN pool || jsonb_build_object('allow_paid', allow_paid);
    WHEN 'reconcile_pool' THEN
        pool := public.openmates_lock_provider_spend_pool(target_pool, observed_at);
        expires_at := (pool ->> 'expires_at')::timestamptz;
        IF expires_at <= observed_at OR remaining_amount IS NULL OR remaining_amount < 0
           OR remaining_amount > (pool ->> 'grant_microusd')::bigint THEN
            RAISE EXCEPTION 'invalid_pool_balance' USING ERRCODE = 'OM400';
        END IF;
        IF request ? 'expected_commitment_microusd'
           AND ((request -> 'expected_commitment_microusd') IS DISTINCT FROM (pool -> 'tracked_commitment_microusd')
             OR (request -> 'expected_period_end') IS DISTINCT FROM (pool -> 'expires_at')
             OR (request -> 'expected_balance_microusd') IS DISTINCT FROM (pool -> 'remaining_microusd')) THEN
            RAISE EXCEPTION 'balance_changed_during_refresh' USING ERRCODE = 'OM409';
        END IF;
        SELECT coalesce(sum(attempt.reserved_microusd::bigint), 0) INTO money
        FROM public.provider_credit_attempts AS attempt WHERE attempt.pool_id = target_pool
          AND attempt.period_end = expires_at AND attempt.finish_by > observed_at
          AND attempt.settled_microusd IS NULL;
        remaining_amount := remaining_amount - money;
        UPDATE public.provider_credit_pools SET remaining_microusd = remaining_amount WHERE id = target_pool;
        RETURN pool || jsonb_build_object('remaining_microusd', remaining_amount);
    ELSE
        RAISE EXCEPTION 'invalid_operation' USING ERRCODE = 'OM400';
    END CASE;
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_provider_spend(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_provider_spend(text, jsonb) TO om_data_provider_spend_write;
GRANT USAGE ON SCHEMA public TO om_data_provider_spend_write;
