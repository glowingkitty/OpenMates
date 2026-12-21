SET LOCAL search_path TO pg_catalog;

DO $provider_spend_reads$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_provider_spend_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing provider spend reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_provider_spend_read') IS NULL THEN
        CREATE ROLE om_data_provider_spend_read NOLOGIN NOINHERIT;
    END IF;
END;
$provider_spend_reads$;

CREATE FUNCTION public.openmates_provider_pool_projection(
    pool public.provider_credit_pools, observed_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog
SET TimeZone = 'UTC'
AS $projection$
DECLARE
    expiry_utc timestamp := pool.expires_at::timestamptz AT TIME ZONE 'UTC';
    now_utc timestamp := observed_at AT TIME ZONE 'UTC';
    month_utc timestamp;
    hour_offset interval;
    grant_amount bigint := pool.grant_microusd::bigint;
    remaining_amount bigint := pool.remaining_microusd::bigint;
    commitment bigint := coalesce(pool.tracked_commitment_microusd::bigint, 0);
BEGIN
    IF pool.monthly_grant_microusd IS NOT NULL AND expiry_utc <= now_utc THEN
        -- The anchor is the original day, even after a shorter month.
        hour_offset := expiry_utc - date_trunc('day', expiry_utc);
        month_utc := greatest(date_trunc('month', now_utc), date_trunc('month', expiry_utc) + interval '1 month');
        LOOP
            expiry_utc := month_utc + hour_offset
                + (least(pool.renewal_day,
                         extract(day FROM month_utc + interval '1 month - 1 day')::integer) - 1)
                    * interval '1 day';
            EXIT WHEN expiry_utc > now_utc;
            month_utc := month_utc + interval '1 month';
        END LOOP;
        grant_amount := pool.monthly_grant_microusd::bigint;
        remaining_amount := grant_amount;
        commitment := 0;
    END IF;
    RETURN jsonb_build_object(
        'id', pool.id, 'balance_source', pool.balance_source, 'grant_microusd', grant_amount,
        'remaining_microusd', remaining_amount, 'tracked_commitment_microusd', commitment,
        'budget_microusd', pool.budget_microusd::bigint,
        'expires_at', to_char(expiry_utc, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'monthly_grant_microusd', pool.monthly_grant_microusd::bigint, 'allow_paid', pool.allow_paid,
        'expired', expiry_utc <= now_utc
    );
END;
$projection$;
REVOKE ALL ON FUNCTION public.openmates_provider_pool_projection(public.provider_credit_pools, timestamptz)
    FROM PUBLIC;

-- Only return the established ledger projections, never the underlying attempt rows.
CREATE FUNCTION public.openmates_list_provider_spend_pools()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
SET TimeZone = 'UTC'
AS $list$
    SELECT jsonb_build_object(
        'pools', coalesce((
            SELECT jsonb_agg(public.openmates_provider_pool_projection(pool, statement_timestamp()) ORDER BY pool.id)
            FROM public.provider_credit_pools AS pool
        ), '[]'::jsonb),
        'keys', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'id', provider_key.id, 'pool_id', provider_key.pool_id,
                'expires_at', to_char(provider_key.expires_at::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ) ORDER BY provider_key.id)
            FROM public.provider_credit_keys AS provider_key
        ), '[]'::jsonb)
    );
$list$;
REVOKE ALL ON FUNCTION public.openmates_list_provider_spend_pools() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_list_provider_spend_pools() TO om_data_provider_spend_read;

CREATE FUNCTION public.openmates_read_provider_spend_history()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
SET TimeZone = 'UTC'
AS $history$
    WITH utc_end AS (
        SELECT date_trunc('day', statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS midnight
    ), daily AS (
        SELECT attempt.pool_id, to_char(attempt.created_at::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
               coalesce(sum(attempt.settled_microusd::bigint), 0) AS settled_microusd,
               coalesce(sum(attempt.reserved_microusd::bigint) FILTER (WHERE attempt.settled_microusd IS NULL), 0) AS held_microusd
        FROM public.provider_credit_attempts AS attempt CROSS JOIN utc_end
        WHERE attempt.created_at >= utc_end.midnight - interval '192 hours'
          AND attempt.created_at < utc_end.midnight
        GROUP BY attempt.pool_id, 2
    )
    SELECT jsonb_build_object('daily', coalesce(jsonb_agg(to_jsonb(daily) ORDER BY day, pool_id), '[]'::jsonb))
    FROM daily;
$history$;
REVOKE ALL ON FUNCTION public.openmates_read_provider_spend_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_read_provider_spend_history() TO om_data_provider_spend_read;
GRANT USAGE ON SCHEMA public TO om_data_provider_spend_read;
