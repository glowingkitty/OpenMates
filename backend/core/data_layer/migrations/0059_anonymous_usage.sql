SET LOCAL search_path TO pg_catalog;

DO $anonymous_usage$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_anonymous_usage'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing anonymous usage role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_anonymous_usage') IS NULL THEN
        CREATE ROLE om_data_anonymous_usage NOLOGIN NOINHERIT;
    END IF;
END;
$anonymous_usage$;

-- Anonymous shared free usage: port of the anonymous-usage-transaction
-- extension. Locks always proceed budget, reservation, then identities in
-- byte order. Callers pass only HMACs; request validation lives in the Rust
-- route, which hands this function a normalized argument object.

CREATE FUNCTION public.openmates_anon_count(value bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT greatest(coalesce(value, 0), 0)::bigint; $f$;

CREATE FUNCTION public.openmates_anon_ts(value timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT to_char(value AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); $f$;

CREATE FUNCTION public.openmates_anon_fail(status text, code text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $f$
BEGIN
    RAISE EXCEPTION USING ERRCODE = 'OM' || status, MESSAGE = code;
END;
$f$;

-- Index 1 day, 2 Monday of the week, 3 month (UTC), matching the extension.
CREATE FUNCTION public.openmates_anon_keys(now_at timestamptz) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog SET TimeZone = 'UTC'
AS $f$
    SELECT ARRAY[
        to_char(now_at, 'YYYY-MM-DD'),
        to_char((now_at::date - (extract(isodow FROM now_at)::integer - 1))::timestamp, 'YYYY-MM-DD'),
        to_char(now_at, 'YYYY-MM')
    ];
$f$;

CREATE FUNCTION public.openmates_anon_checkpoint(r public.anonymous_free_usage_reservations)
RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF r.checkpoint_credits IS NOT NULL AND r.checkpoint_credits < 0 THEN
        PERFORM public.openmates_anon_fail('400', 'invalid_stored_checkpoint');
    END IF;
    RETURN r.checkpoint_credits;
END;
$f$;

CREATE FUNCTION public.openmates_anon_hold(r public.anonymous_free_usage_reservations)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF r.checkpoint_credits IS NULL THEN
        RETURN public.openmates_anon_count(r.reserved_credits);
    END IF;
    RETURN public.openmates_anon_checkpoint(r);
END;
$f$;

CREATE FUNCTION public.openmates_anon_reservation_json(r public.anonymous_free_usage_reservations, idempotent boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object(
        'request_id', r.request_id, 'charge_id', r.charge_id,
        'reserved_credits', public.openmates_anon_count(r.reserved_credits),
        'checkpoint_credits', public.openmates_anon_checkpoint(r),
        'effective_hold_credits', CASE WHEN r.status = 'reserved' THEN public.openmates_anon_hold(r) ELSE 0 END,
        'finalized_credits', public.openmates_anon_count(r.finalized_credits),
        'status', r.status, 'idempotent', idempotent);
$f$;

CREATE FUNCTION public.openmates_anon_budget_json(b public.anonymous_free_usage_budget)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object(
        'id', b.id, 'enabled', coalesce(b.enabled, false),
        'monthly_budget_credits', public.openmates_anon_count(b.monthly_budget_credits),
        'daily_hard_cap_percent', public.openmates_anon_count(b.daily_hard_cap_percent),
        'weekly_cap_percent', public.openmates_anon_count(b.weekly_cap_percent),
        'per_identity_daily_cap_credits', least(public.openmates_anon_count(b.per_identity_daily_cap_credits), 400),
        'daily_used_credits', public.openmates_anon_count(b.daily_used_credits),
        'weekly_used_credits', public.openmates_anon_count(b.weekly_used_credits),
        'monthly_used_credits', public.openmates_anon_count(b.monthly_used_credits),
        'daily_window_date', b.daily_window_date, 'weekly_window_start', b.weekly_window_start,
        'monthly_window_month', b.monthly_window_month,
        'updated_by_admin_user_id', b.updated_by_admin_user_id,
        'updated_at', public.openmates_anon_ts(b.updated_at));
$f$;

-- Caps by name: monthly, daily, weekly, identity.
CREATE FUNCTION public.openmates_anon_caps(b public.anonymous_free_usage_budget)
RETURNS bigint[] LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    WITH monthly AS (SELECT least(public.openmates_anon_count(b.monthly_budget_credits), 60000) AS value)
    SELECT ARRAY[
        monthly.value,
        least(floor(monthly.value * least(public.openmates_anon_count(b.daily_hard_cap_percent), 100) / 100.0)::bigint, 3000),
        least(floor(monthly.value * least(public.openmates_anon_count(b.weekly_cap_percent), 100) / 100.0)::bigint, 15000),
        least(public.openmates_anon_count(b.per_identity_daily_cap_credits), 400)
    ] FROM monthly;
$f$;

CREATE FUNCTION public.openmates_anon_locked_budget(now_at timestamptz)
RETURNS public.anonymous_free_usage_budget
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp SET TimeZone = 'UTC'
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    keys text[] := public.openmates_anon_keys(now_at);
    changed boolean := false;
BEGIN
    SELECT * INTO b FROM public.anonymous_free_usage_budget AS current_budget
    ORDER BY current_budget.updated_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        PERFORM public.openmates_anon_fail('409', 'budget_not_configured');
    END IF;
    IF b.daily_window_date IS DISTINCT FROM keys[1] THEN
        b.daily_window_date := keys[1]; b.daily_used_credits := 0; changed := true;
    END IF;
    IF b.weekly_window_start IS DISTINCT FROM keys[2] THEN
        b.weekly_window_start := keys[2]; b.weekly_used_credits := 0; changed := true;
    END IF;
    IF b.monthly_window_month IS DISTINCT FROM keys[3] THEN
        b.monthly_window_month := keys[3]; b.monthly_used_credits := 0; changed := true;
    END IF;
    IF changed THEN
        b.updated_at := now_at;
        UPDATE public.anonymous_free_usage_budget AS target SET
            daily_window_date = b.daily_window_date, daily_used_credits = b.daily_used_credits,
            weekly_window_start = b.weekly_window_start, weekly_used_credits = b.weekly_used_credits,
            monthly_window_month = b.monthly_window_month, monthly_used_credits = b.monthly_used_credits,
            updated_at = b.updated_at
        WHERE target.id = b.id;
    END IF;
    RETURN b;
END;
$f$;

-- Locks (creating when absent) the identity rows in byte order of their hash.
CREATE FUNCTION public.openmates_anon_identities(hashes text[], day text)
RETURNS TABLE (identity_id uuid, identity_used integer)
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    h text;
    found_id uuid;
    found_used integer;
BEGIN
    FOR h IN
        SELECT ordered.value FROM (
            SELECT DISTINCT item AS value FROM unnest(hashes) AS item WHERE item IS NOT NULL
        ) AS ordered ORDER BY ordered.value COLLATE "C"
    LOOP
        SELECT existing.id, existing.used_credits INTO found_id, found_used
        FROM public.anonymous_free_usage_identity_daily AS existing
        WHERE existing.identity_hash = h AND existing.window_date = day FOR UPDATE;
        IF NOT FOUND THEN
            found_id := gen_random_uuid(); found_used := 0;
            INSERT INTO public.anonymous_free_usage_identity_daily (id, identity_hash, window_date, used_credits)
            VALUES (found_id, h, day, 0);
        END IF;
        identity_id := found_id; identity_used := found_used;
        RETURN NEXT;
    END LOOP;
END;
$f$;

-- Subtract a hold from the budget counters of windows the row still belongs to.
CREATE FUNCTION public.openmates_anon_refund_budget(b public.anonymous_free_usage_budget,
    r public.anonymous_free_usage_reservations, amount bigint, now_at timestamptz)
RETURNS public.anonymous_free_usage_budget
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF r.daily_window_date = b.daily_window_date THEN
        b.daily_used_credits := greatest(0, public.openmates_anon_count(b.daily_used_credits) - amount);
    END IF;
    IF r.weekly_window_start = b.weekly_window_start THEN
        b.weekly_used_credits := greatest(0, public.openmates_anon_count(b.weekly_used_credits) - amount);
    END IF;
    IF r.monthly_window_month = b.monthly_window_month THEN
        b.monthly_used_credits := greatest(0, public.openmates_anon_count(b.monthly_used_credits) - amount);
    END IF;
    UPDATE public.anonymous_free_usage_budget AS target SET
        daily_used_credits = b.daily_used_credits, weekly_used_credits = b.weekly_used_credits,
        monthly_used_credits = b.monthly_used_credits, updated_at = now_at
    WHERE target.id = b.id;
    RETURN b;
END;
$f$;

CREATE FUNCTION public.openmates_anon_refund_identities(hashes text[], day text, amount bigint, now_at timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE locked record;
BEGIN
    FOR locked IN SELECT * FROM public.openmates_anon_identities(hashes, day) LOOP
        UPDATE public.anonymous_free_usage_identity_daily AS target SET
            used_credits = greatest(0, public.openmates_anon_count(locked.identity_used) - amount),
            updated_at = now_at
        WHERE target.id = locked.identity_id;
    END LOOP;
END;
$f$;

CREATE FUNCTION public.openmates_anon_expire(b public.anonymous_free_usage_budget, now_at timestamptz)
RETURNS public.anonymous_free_usage_budget
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE r public.anonymous_free_usage_reservations; amount bigint;
BEGIN
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS due
             WHERE due.status = 'reserved' AND due.expires_at <= now_at FOR UPDATE
    LOOP
        amount := public.openmates_anon_hold(r);
        b := public.openmates_anon_refund_budget(b, r, amount, now_at);
        IF r.daily_window_date = b.daily_window_date THEN
            PERFORM public.openmates_anon_refund_identities(ARRAY[r.local_id_hash, r.ip_hash], b.daily_window_date, amount, now_at);
        END IF;
        UPDATE public.anonymous_free_usage_reservations AS target
        SET status = 'expired', release_reason = 'timeout', updated_at = now_at
        WHERE target.id = r.id AND target.status = 'reserved';
    END LOOP;
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS due
             WHERE due.status = 'request_open' AND due.expires_at <= now_at FOR UPDATE
    LOOP
        IF NOT EXISTS (SELECT 1 FROM public.anonymous_free_usage_reservations AS child
                       WHERE child.parent_request_id = r.request_id AND child.status = 'reserved') THEN
            DELETE FROM public.anonymous_free_usage_reservations AS target
            WHERE target.id = r.id AND target.status = 'request_open';
        END IF;
    END LOOP;
    RETURN b;
END;
$f$;

CREATE FUNCTION public.openmates_anon_get_status(now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE b public.anonymous_free_usage_budget;
BEGIN
    PERFORM 1 FROM public.anonymous_free_usage_budget AS current_budget
    ORDER BY current_budget.updated_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('enabled', false, 'monthly_budget_credits', 0, 'daily_hard_cap_percent', 0,
            'weekly_cap_percent', 0, 'per_identity_daily_cap_credits', 0, 'daily_used_credits', 0,
            'weekly_used_credits', 0, 'monthly_used_credits', 0, 'updated_by_admin_user_id', NULL);
    END IF;
    b := public.openmates_anon_locked_budget(now_at);
    b := public.openmates_anon_expire(b, now_at);
    RETURN public.openmates_anon_budget_json(b);
END;
$f$;

CREATE FUNCTION public.openmates_anon_save_budget(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    keys text[] := public.openmates_anon_keys(now_at);
BEGIN
    SELECT * INTO b FROM public.anonymous_free_usage_budget AS current_budget
    ORDER BY current_budget.updated_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        b.id := gen_random_uuid()::text;
        b.daily_used_credits := 0; b.weekly_used_credits := 0; b.monthly_used_credits := 0;
        b.daily_window_date := keys[1]; b.weekly_window_start := keys[2]; b.monthly_window_month := keys[3];
        b.created_at := now_at;
        INSERT INTO public.anonymous_free_usage_budget (id, daily_used_credits, weekly_used_credits, monthly_used_credits,
            daily_window_date, weekly_window_start, monthly_window_month, created_at)
        VALUES (b.id, 0, 0, 0, b.daily_window_date, b.weekly_window_start, b.monthly_window_month, b.created_at);
    ELSE
        b := public.openmates_anon_locked_budget(now_at);
    END IF;
    b.enabled := (args ->> 'enabled')::boolean;
    b.monthly_budget_credits := (args ->> 'monthly_budget_credits')::integer;
    b.daily_hard_cap_percent := (args ->> 'daily_hard_cap_percent')::integer;
    b.weekly_cap_percent := (args ->> 'weekly_cap_percent')::integer;
    b.per_identity_daily_cap_credits := (args ->> 'per_identity_daily_cap_credits')::integer;
    b.updated_by_admin_user_id := args ->> 'updated_by_admin_user_id';
    b.updated_at := now_at;
    UPDATE public.anonymous_free_usage_budget AS target SET
        enabled = b.enabled, monthly_budget_credits = b.monthly_budget_credits,
        daily_hard_cap_percent = b.daily_hard_cap_percent, weekly_cap_percent = b.weekly_cap_percent,
        per_identity_daily_cap_credits = b.per_identity_daily_cap_credits,
        updated_by_admin_user_id = b.updated_by_admin_user_id, updated_at = b.updated_at
    WHERE target.id = b.id;
    RETURN public.openmates_anon_budget_json(b);
END;
$f$;

CREATE FUNCTION public.openmates_anon_open_request(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    existing public.anonymous_free_usage_reservations;
    created public.anonymous_free_usage_reservations;
    limits bigint[];
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    b := public.openmates_anon_expire(b, now_at);
    SELECT * INTO existing FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'request_id' FOR UPDATE;
    IF FOUND THEN
        RETURN public.openmates_anon_reservation_json(existing, true);
    END IF;
    limits := public.openmates_anon_caps(b);
    IF NOT coalesce(b.enabled, false) THEN
        PERFORM public.openmates_anon_fail('409', 'budget_inactive');
    END IF;
    IF limits[1] = 0 OR limits[2] = 0 OR limits[3] = 0 OR limits[4] = 0
       OR public.openmates_anon_count(b.monthly_used_credits) >= limits[1]
       OR public.openmates_anon_count(b.daily_used_credits) >= limits[2]
       OR public.openmates_anon_count(b.weekly_used_credits) >= limits[3] THEN
        PERFORM public.openmates_anon_fail('409', 'budget_exhausted');
    END IF;
    created.id := gen_random_uuid(); created.request_id := args ->> 'request_id';
    created.local_id_hash := args ->> 'local_id_hash'; created.ip_hash := args ->> 'ip_hash';
    created.reserved_credits := 0; created.finalized_credits := 0; created.status := 'request_open';
    created.created_at := now_at; created.updated_at := now_at;
    created.expires_at := now_at + interval '120 minutes';
    INSERT INTO public.anonymous_free_usage_reservations (id, request_id, parent_request_id, charge_id, local_id_hash,
        ip_hash, reserved_credits, checkpoint_credits, finalized_credits, status, created_at, updated_at, expires_at)
    VALUES (created.id, created.request_id, NULL, NULL, created.local_id_hash, created.ip_hash, 0, NULL, 0,
        'request_open', now_at, now_at, created.expires_at);
    RETURN public.openmates_anon_reservation_json(created, false);
END;
$f$;

CREATE FUNCTION public.openmates_anon_reserve_operation(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    existing public.anonymous_free_usage_reservations;
    parent public.anonymous_free_usage_reservations;
    created public.anonymous_free_usage_reservations;
    limits bigint[];
    quoted bigint := (args ->> 'quoted_credits')::bigint;
    identity_ids uuid[];
    identity_used integer[];
    slot integer;
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    b := public.openmates_anon_expire(b, now_at);
    SELECT * INTO existing FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'operation_id' FOR UPDATE;
    IF FOUND THEN
        IF existing.parent_request_id IS DISTINCT FROM args ->> 'parent_request_id'
           OR existing.charge_id IS DISTINCT FROM args ->> 'charge_id'
           OR public.openmates_anon_count(existing.reserved_credits) <> quoted THEN
            PERFORM public.openmates_anon_fail('409', 'operation_identity_mismatch');
        END IF;
        RETURN public.openmates_anon_reservation_json(existing, true);
    END IF;
    SELECT * INTO parent FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'parent_request_id' FOR UPDATE;
    IF NOT FOUND OR parent.status <> 'request_open' THEN
        PERFORM public.openmates_anon_fail('409', 'request_closed');
    END IF;
    limits := public.openmates_anon_caps(b);
    SELECT array_agg(held.identity_id), array_agg(held.identity_used) INTO identity_ids, identity_used
    FROM public.openmates_anon_identities(ARRAY[parent.local_id_hash, parent.ip_hash], b.daily_window_date) AS held;
    IF NOT coalesce(b.enabled, false) THEN
        PERFORM public.openmates_anon_fail('409', 'budget_inactive');
    END IF;
    IF public.openmates_anon_count(b.daily_used_credits) + quoted > limits[2]
       OR public.openmates_anon_count(b.weekly_used_credits) + quoted > limits[3]
       OR public.openmates_anon_count(b.monthly_used_credits) + quoted > limits[1] THEN
        PERFORM public.openmates_anon_fail('409', 'budget_exhausted');
    END IF;
    FOR slot IN 1 .. coalesce(array_length(identity_ids, 1), 0) LOOP
        IF public.openmates_anon_count(identity_used[slot]) + quoted > limits[4] THEN
            PERFORM public.openmates_anon_fail('409', 'identity_budget_exhausted');
        END IF;
    END LOOP;
    UPDATE public.anonymous_free_usage_budget AS target SET
        daily_used_credits = public.openmates_anon_count(b.daily_used_credits) + quoted,
        weekly_used_credits = public.openmates_anon_count(b.weekly_used_credits) + quoted,
        monthly_used_credits = public.openmates_anon_count(b.monthly_used_credits) + quoted,
        updated_at = now_at
    WHERE target.id = b.id;
    FOR slot IN 1 .. coalesce(array_length(identity_ids, 1), 0) LOOP
        UPDATE public.anonymous_free_usage_identity_daily AS target SET
            used_credits = public.openmates_anon_count(identity_used[slot]) + quoted, updated_at = now_at
        WHERE target.id = identity_ids[slot];
    END LOOP;
    created.id := gen_random_uuid(); created.request_id := args ->> 'operation_id';
    created.parent_request_id := args ->> 'parent_request_id'; created.charge_id := args ->> 'charge_id';
    created.local_id_hash := parent.local_id_hash; created.ip_hash := parent.ip_hash;
    created.reserved_credits := quoted; created.finalized_credits := 0; created.status := 'reserved';
    created.expires_at := now_at + interval '120 minutes';
    INSERT INTO public.anonymous_free_usage_reservations (id, request_id, parent_request_id, charge_id, local_id_hash,
        ip_hash, reserved_credits, checkpoint_credits, finalized_credits, status, daily_window_date,
        weekly_window_start, monthly_window_month, created_at, updated_at, expires_at)
    VALUES (created.id, created.request_id, created.parent_request_id, created.charge_id, created.local_id_hash,
        created.ip_hash, quoted, NULL, 0, 'reserved', b.daily_window_date, b.weekly_window_start,
        b.monthly_window_month, now_at, now_at, created.expires_at);
    UPDATE public.anonymous_free_usage_reservations AS target
    SET expires_at = now_at + interval '120 minutes', updated_at = now_at WHERE target.id = parent.id;
    RETURN public.openmates_anon_reservation_json(created, false);
END;
$f$;

CREATE FUNCTION public.openmates_anon_checkpoint_operation(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    r public.anonymous_free_usage_reservations;
    checkpoint bigint := (args ->> 'checkpoint_credits')::bigint;
    quoted bigint;
    amount bigint;
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    b := public.openmates_anon_expire(b, now_at);
    SELECT * INTO r FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'operation_id' FOR UPDATE;
    IF NOT FOUND THEN
        PERFORM public.openmates_anon_fail('404', 'reservation_not_found');
    END IF;
    IF r.checkpoint_credits IS NOT NULL THEN
        IF public.openmates_anon_checkpoint(r) <> checkpoint THEN
            PERFORM public.openmates_anon_fail('409', 'operation_checkpoint_mismatch');
        END IF;
        RETURN public.openmates_anon_reservation_json(r, true);
    END IF;
    IF r.status <> 'reserved' THEN
        PERFORM public.openmates_anon_fail('409', 'operation_state_mismatch');
    END IF;
    quoted := public.openmates_anon_count(r.reserved_credits);
    IF checkpoint > quoted THEN
        PERFORM public.openmates_anon_fail('409', 'checkpoint_exceeds_quote');
    END IF;
    amount := quoted - checkpoint;
    b := public.openmates_anon_refund_budget(b, r, amount, now_at);
    IF r.daily_window_date = b.daily_window_date AND amount <> 0 THEN
        PERFORM public.openmates_anon_refund_identities(ARRAY[r.local_id_hash, r.ip_hash], b.daily_window_date, amount, now_at);
    END IF;
    UPDATE public.anonymous_free_usage_reservations AS target
    SET checkpoint_credits = checkpoint, updated_at = now_at WHERE target.id = r.id AND target.status = 'reserved';
    r.checkpoint_credits := checkpoint; r.updated_at := now_at;
    RETURN public.openmates_anon_reservation_json(r, false);
END;
$f$;

CREATE FUNCTION public.openmates_anon_get_request_budget(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    parent public.anonymous_free_usage_reservations;
    limits bigint[];
    lowest bigint;
    locked record;
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    b := public.openmates_anon_expire(b, now_at);
    SELECT * INTO parent FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'parent_request_id' FOR UPDATE;
    IF NOT FOUND OR parent.status <> 'request_open' THEN
        PERFORM public.openmates_anon_fail('409', 'request_closed');
    END IF;
    limits := public.openmates_anon_caps(b);
    lowest := least(limits[2] - public.openmates_anon_count(b.daily_used_credits),
                    limits[3] - public.openmates_anon_count(b.weekly_used_credits),
                    limits[1] - public.openmates_anon_count(b.monthly_used_credits));
    FOR locked IN SELECT * FROM public.openmates_anon_identities(ARRAY[parent.local_id_hash, parent.ip_hash], b.daily_window_date) LOOP
        lowest := least(lowest, limits[4] - public.openmates_anon_count(locked.identity_used));
    END LOOP;
    RETURN jsonb_build_object('parent_request_id', args ->> 'parent_request_id',
        'available_credits', CASE WHEN coalesce(b.enabled, false) THEN greatest(0, lowest) ELSE 0 END);
END;
$f$;

CREATE FUNCTION public.openmates_anon_finalize_charge(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    r public.anonymous_free_usage_reservations;
    first_row public.anonymous_free_usage_reservations;
    actual bigint := (args ->> 'actual_credits')::bigint;
    total_quote bigint := 0;
    total_final bigint := 0;
    live_hold bigint := 0;
    remaining bigint;
    hold bigint;
    finalized bigint;
    unused bigint;
    refund_daily bigint := 0;
    refund_weekly bigint := 0;
    refund_monthly bigint := 0;
    identity_refund bigint := 0;
    seen boolean := false;
    any_reserved boolean := false;
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS current_row
             WHERE current_row.charge_id = args ->> 'charge_id' ORDER BY current_row.request_id ASC FOR UPDATE
    LOOP
        IF NOT seen THEN
            first_row := r; seen := true;
        ELSIF r.local_id_hash IS DISTINCT FROM first_row.local_id_hash OR r.ip_hash IS DISTINCT FROM first_row.ip_hash THEN
            PERFORM public.openmates_anon_fail('409', 'charge_identity_mismatch');
        END IF;
    END LOOP;
    IF NOT seen THEN
        PERFORM public.openmates_anon_fail('404', 'reservation_not_found');
    END IF;
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS current_row
             WHERE current_row.charge_id = args ->> 'charge_id'
    LOOP
        total_quote := total_quote + public.openmates_anon_count(r.reserved_credits);
        IF r.status = 'finalized' THEN
            total_final := total_final + public.openmates_anon_count(r.finalized_credits);
        END IF;
        IF r.status = 'reserved' THEN
            any_reserved := true;
        END IF;
    END LOOP;
    IF actual > total_quote THEN
        PERFORM public.openmates_anon_fail('409', 'actual_exceeds_quote');
    END IF;
    IF NOT any_reserved THEN
        IF actual <> total_final THEN
            PERFORM public.openmates_anon_fail('409', 'charge_identity_mismatch');
        END IF;
        RETURN jsonb_build_object('charge_id', args ->> 'charge_id', 'actual_credits', actual, 'idempotent', true);
    END IF;
    IF EXISTS (SELECT 1 FROM public.anonymous_free_usage_reservations AS current_row
               WHERE current_row.charge_id = args ->> 'charge_id' AND current_row.status NOT IN ('reserved', 'finalized')) THEN
        PERFORM public.openmates_anon_fail('409', 'charge_identity_mismatch');
    END IF;
    IF actual < total_final THEN
        PERFORM public.openmates_anon_fail('409', 'charge_identity_mismatch');
    END IF;
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS current_row
             WHERE current_row.charge_id = args ->> 'charge_id' AND current_row.status = 'reserved'
    LOOP
        live_hold := live_hold + public.openmates_anon_hold(r);
    END LOOP;
    IF actual > total_final + live_hold THEN
        PERFORM public.openmates_anon_fail('409', 'actual_exceeds_hold');
    END IF;
    remaining := actual - total_final;
    FOR r IN SELECT * FROM public.anonymous_free_usage_reservations AS current_row
             WHERE current_row.charge_id = args ->> 'charge_id' ORDER BY current_row.request_id ASC
    LOOP
        IF r.status = 'finalized' THEN CONTINUE; END IF;
        hold := public.openmates_anon_hold(r);
        finalized := least(hold, remaining);
        remaining := remaining - finalized;
        unused := hold - finalized;
        IF r.daily_window_date = b.daily_window_date THEN
            refund_daily := refund_daily + unused; identity_refund := identity_refund + unused;
        END IF;
        IF r.weekly_window_start = b.weekly_window_start THEN refund_weekly := refund_weekly + unused; END IF;
        IF r.monthly_window_month = b.monthly_window_month THEN refund_monthly := refund_monthly + unused; END IF;
        UPDATE public.anonymous_free_usage_reservations AS target
        SET status = 'finalized', finalized_credits = finalized, updated_at = now_at WHERE target.id = r.id;
    END LOOP;
    UPDATE public.anonymous_free_usage_budget AS target SET
        daily_used_credits = greatest(0, public.openmates_anon_count(b.daily_used_credits) - refund_daily),
        weekly_used_credits = greatest(0, public.openmates_anon_count(b.weekly_used_credits) - refund_weekly),
        monthly_used_credits = greatest(0, public.openmates_anon_count(b.monthly_used_credits) - refund_monthly),
        updated_at = now_at
    WHERE target.id = b.id;
    IF identity_refund <> 0 THEN
        PERFORM public.openmates_anon_refund_identities(ARRAY[first_row.local_id_hash, first_row.ip_hash],
            b.daily_window_date, identity_refund, now_at);
    END IF;
    RETURN jsonb_build_object('charge_id', args ->> 'charge_id', 'actual_credits', actual, 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_anon_release_operation(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    b public.anonymous_free_usage_budget;
    r public.anonymous_free_usage_reservations;
    hold bigint;
BEGIN
    b := public.openmates_anon_locked_budget(now_at);
    SELECT * INTO r FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'operation_id' FOR UPDATE;
    IF NOT FOUND THEN
        PERFORM public.openmates_anon_fail('404', 'reservation_not_found');
    END IF;
    IF r.status <> 'reserved' THEN
        RETURN public.openmates_anon_reservation_json(r, true);
    END IF;
    hold := public.openmates_anon_hold(r);
    b := public.openmates_anon_refund_budget(b, r, hold, now_at);
    IF r.daily_window_date = b.daily_window_date THEN
        PERFORM public.openmates_anon_refund_identities(ARRAY[r.local_id_hash, r.ip_hash], b.daily_window_date, hold, now_at);
    END IF;
    UPDATE public.anonymous_free_usage_reservations AS target
    SET status = 'released', release_reason = args ->> 'reason', updated_at = now_at WHERE target.id = r.id;
    r.status := 'released';
    RETURN public.openmates_anon_reservation_json(r, false);
END;
$f$;

CREATE FUNCTION public.openmates_anon_close_request(args jsonb, now_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE r public.anonymous_free_usage_reservations;
BEGIN
    PERFORM public.openmates_anon_locked_budget(now_at);
    SELECT * INTO r FROM public.anonymous_free_usage_reservations AS current_row
    WHERE current_row.request_id = args ->> 'request_id' FOR UPDATE;
    IF NOT FOUND OR r.status <> 'request_open' THEN
        PERFORM public.openmates_anon_fail('409', 'request_closed');
    END IF;
    PERFORM 1 FROM public.anonymous_free_usage_reservations AS child
    WHERE child.parent_request_id = args ->> 'request_id' AND child.status = 'reserved' FOR UPDATE;
    IF FOUND THEN
        PERFORM public.openmates_anon_fail('409', 'request_has_reserved_operations');
    END IF;
    UPDATE public.anonymous_free_usage_reservations AS target
    SET status = 'released', release_reason = 'closed', updated_at = now_at WHERE target.id = r.id;
    r.status := 'released';
    RETURN public.openmates_anon_reservation_json(r, false);
END;
$f$;

CREATE FUNCTION public.openmates_anonymous_usage(operation text, args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp SET TimeZone = 'UTC'
AS $f$
DECLARE now_at timestamptz := date_trunc('milliseconds', clock_timestamp());
BEGIN
    CASE operation
        WHEN 'get_status' THEN RETURN public.openmates_anon_get_status(now_at);
        WHEN 'save_budget' THEN RETURN public.openmates_anon_save_budget(args, now_at);
        WHEN 'open_request' THEN RETURN public.openmates_anon_open_request(args, now_at);
        WHEN 'reserve_operation' THEN RETURN public.openmates_anon_reserve_operation(args, now_at);
        WHEN 'checkpoint_operation' THEN RETURN public.openmates_anon_checkpoint_operation(args, now_at);
        WHEN 'get_request_budget' THEN RETURN public.openmates_anon_get_request_budget(args, now_at);
        WHEN 'finalize_charge' THEN RETURN public.openmates_anon_finalize_charge(args, now_at);
        WHEN 'release_operation' THEN RETURN public.openmates_anon_release_operation(args, now_at);
        WHEN 'close_request' THEN RETURN public.openmates_anon_close_request(args, now_at);
        WHEN 'health_check' THEN
            PERFORM 1;
            RETURN jsonb_build_object('status', 'ok', 'protocol_version', 1);
        ELSE PERFORM public.openmates_anon_fail('400', 'unsupported_operation');
    END CASE;
    RETURN NULL;
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_anon_count(bigint), public.openmates_anon_ts(timestamptz),
    public.openmates_anon_fail(text, text), public.openmates_anon_keys(timestamptz),
    public.openmates_anon_checkpoint(public.anonymous_free_usage_reservations),
    public.openmates_anon_hold(public.anonymous_free_usage_reservations),
    public.openmates_anon_reservation_json(public.anonymous_free_usage_reservations, boolean),
    public.openmates_anon_budget_json(public.anonymous_free_usage_budget),
    public.openmates_anon_caps(public.anonymous_free_usage_budget),
    public.openmates_anon_locked_budget(timestamptz), public.openmates_anon_identities(text[], text),
    public.openmates_anon_refund_budget(public.anonymous_free_usage_budget, public.anonymous_free_usage_reservations, bigint, timestamptz),
    public.openmates_anon_refund_identities(text[], text, bigint, timestamptz),
    public.openmates_anon_expire(public.anonymous_free_usage_budget, timestamptz),
    public.openmates_anon_get_status(timestamptz), public.openmates_anon_save_budget(jsonb, timestamptz),
    public.openmates_anon_open_request(jsonb, timestamptz), public.openmates_anon_reserve_operation(jsonb, timestamptz),
    public.openmates_anon_checkpoint_operation(jsonb, timestamptz), public.openmates_anon_get_request_budget(jsonb, timestamptz),
    public.openmates_anon_finalize_charge(jsonb, timestamptz), public.openmates_anon_release_operation(jsonb, timestamptz),
    public.openmates_anon_close_request(jsonb, timestamptz), public.openmates_anonymous_usage(text, jsonb)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_anonymous_usage(text, jsonb) TO om_data_anonymous_usage;
GRANT USAGE ON SCHEMA public TO om_data_anonymous_usage;
