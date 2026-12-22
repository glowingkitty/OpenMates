SET LOCAL search_path TO pg_catalog;

-- Personal storage billing operations ported from the sub-chat orchestration
-- Directus extension (src/operations.js, freezeStoragePeriod ... markStorageWarningManualReview).
-- Every function validates its request exactly like the extension and raises
-- OMxxx errors whose message is the extension's error code (status = xxx).

DO $storage_billing$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_storage_billing'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing storage billing role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_storage_billing') IS NULL THEN
        CREATE ROLE om_data_storage_billing NOLOGIN NOINHERIT;
    END IF;
END;
$storage_billing$;

CREATE FUNCTION public.openmates_storage_fail(status integer, code text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = 'OM' || status::text;
END;
$fn$;

-- string(value, code, max): non-empty string within a UTF-8 byte budget.
CREATE FUNCTION public.openmates_storage_str(v jsonb, code text, max_bytes integer DEFAULT 255) RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    IF v IS NULL OR jsonb_typeof(v) <> 'string' OR octet_length(v #>> '{}') = 0
       OR octet_length(v #>> '{}') > max_bytes THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    RETURN v #>> '{}';
END;
$fn$;

-- integer(value, code): 0 .. 2^31-1.
CREATE FUNCTION public.openmates_storage_int(v jsonb, code text) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE n numeric;
BEGIN
    IF v IS NULL OR jsonb_typeof(v) <> 'number' THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    n := (v #>> '{}')::numeric;
    IF n <> trunc(n) OR n < 0 OR n > 2147483647 THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    RETURN n::bigint;
END;
$fn$;

-- Number.isSafeInteger(value) && value >= 0.
CREATE FUNCTION public.openmates_storage_safe(v jsonb, code text) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE n numeric;
BEGIN
    IF v IS NULL OR jsonb_typeof(v) <> 'number' THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    n := (v #>> '{}')::numeric;
    IF n <> trunc(n) OR n < 0 OR n > 9007199254740991 THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    RETURN n::bigint;
END;
$fn$;

CREATE FUNCTION public.openmates_storage_uuid(v jsonb, code text) RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE s text;
BEGIN
    s := public.openmates_storage_str(v, code, 36);
    IF s !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        PERFORM public.openmates_storage_fail(400, code);
    END IF;
    RETURN s;
END;
$fn$;

CREATE FUNCTION public.openmates_storage_hash(v text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$ SELECT encode(sha256(convert_to(v, 'UTF8')), 'hex') $fn$;

-- operationBody + storageOwner: allowed keys, protocol version, owner identity.
CREATE FUNCTION public.openmates_storage_owner_request(
    input jsonb, allowed text[], OUT user_id text, OUT owner_hash text
) RETURNS record
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    IF input IS NULL OR jsonb_typeof(input) <> 'object' THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_request');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(input) AS k WHERE k <> ALL (allowed)) THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_request');
    END IF;
    IF jsonb_typeof(input -> 'protocol_version') IS DISTINCT FROM 'number'
       OR (input ->> 'protocol_version')::numeric <> 1 THEN
        PERFORM public.openmates_storage_fail(426, 'client_update_required');
    END IF;
    user_id := public.openmates_storage_uuid(input -> 'user_id', 'invalid_user_id');
    owner_hash := public.openmates_storage_str(input -> 'hashed_user_id', 'invalid_owner', 64);
    IF owner_hash <> public.openmates_storage_hash(user_id) THEN
        PERFORM public.openmates_storage_fail(403, 'storage_owner_mismatch');
    END IF;
END;
$fn$;

-- lockedStorageOwner: advisory lock, row lock, create-on-first-touch.
CREATE FUNCTION public.openmates_storage_locked_owner(uid text, ohash text)
RETURNS public.storage_billing_owner_state
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE o public.storage_billing_owner_state%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || ohash, 0));
    SELECT * INTO o FROM public.storage_billing_owner_state WHERE id = ohash FOR UPDATE;
    IF FOUND AND o.user_id::text <> uid THEN
        PERFORM public.openmates_storage_fail(403, 'storage_owner_mismatch');
    END IF;
    IF NOT FOUND THEN
        INSERT INTO public.storage_billing_owner_state (id, user_id, warning_count, updated_at)
        VALUES (ohash, uid::uuid, 0, now())
        RETURNING * INTO o;
    END IF;
    RETURN o;
END;
$fn$;

CREATE FUNCTION public.openmates_storage_ts(t timestamptz) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT CASE WHEN t IS NULL THEN 'null'::jsonb
        ELSE to_jsonb(to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END
$fn$;

CREATE FUNCTION public.openmates_storage_period_json(p public.storage_billing_periods) RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT jsonb_build_object(
        'id', p.id, 'user_id', p.user_id, 'hashed_user_id', p.hashed_user_id,
        'period_start_at', p.period_start_at, 'measured_bytes', p.measured_bytes,
        'credits_due', p.credits_due, 'free_bytes', p.free_bytes,
        'credits_per_gib', p.credits_per_gib, 'policy_version', p.policy_version,
        'source_version', p.source_version, 'category_bytes', p.category_bytes::jsonb,
        'charge_id', p.charge_id, 'state', p.state,
        'created_at', public.openmates_storage_ts(p.created_at),
        'paid_at', public.openmates_storage_ts(p.paid_at))
$fn$;

-- Clears the owner's warning episode, selection and review markers.
CREATE FUNCTION public.openmates_storage_reset_owner(ohash text, full_reset boolean) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    UPDATE public.storage_billing_owner_state SET
        episode_id = NULL, warning_count = 0, first_warning_at = NULL,
        last_warning_at = NULL, deadline_at = NULL, advertised_not_before_at = NULL,
        warning_manual_review_at = NULL, warning_manual_review_reason = NULL,
        selection_hash = CASE WHEN full_reset THEN NULL ELSE selection_hash END,
        selection_at = CASE WHEN full_reset THEN NULL ELSE selection_at END,
        selected_bytes = CASE WHEN full_reset THEN NULL ELSE selected_bytes END,
        warned_period_ids = CASE WHEN full_reset THEN NULL ELSE warned_period_ids END,
        selection_source_version = CASE WHEN full_reset THEN NULL ELSE selection_source_version END,
        selection_policy_version = CASE WHEN full_reset THEN NULL ELSE selection_policy_version END,
        updated_at = now()
    WHERE id = ohash;
END;
$fn$;

-- Parses the delivery metadata like the extension: a JSON string is parsed,
-- anything else is used as is; unparsable text yields ok = false.
CREATE FUNCTION public.openmates_storage_metadata(raw jsonb, OUT ok boolean, OUT val jsonb) RETURNS record
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    ok := true;
    val := raw;
    IF jsonb_typeof(raw) = 'string' THEN
        BEGIN
            val := (raw #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            ok := false;
            val := NULL;
        END;
    END IF;
END;
$fn$;

-- Date.parse('YYYY-MM-DDT00:00:00Z') in epoch seconds, NULL when invalid.
CREATE FUNCTION public.openmates_storage_date_epoch(d text) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    RETURN floor(extract(epoch FROM (d || 'T00:00:00Z')::timestamptz))::bigint;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RETURN NULL;
END;
$fn$;

CREATE FUNCTION public.openmates_freeze_storage_period(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; ps bigint; bytes bigint; credits bigint; rate bigint; excess numeric;
    expected numeric; pv text; sv text; cats jsonb; cid text; pid text;
    o public.storage_billing_owner_state%ROWTYPE;
    ex public.storage_billing_periods%ROWTYPE;
    per public.storage_billing_periods%ROWTYPE;
BEGIN
    req := public.openmates_storage_owner_request(input, ARRAY[
        'protocol_version','user_id','hashed_user_id','period_start_at','measured_bytes',
        'credits_due','charge_id','free_bytes','credits_per_gib','policy_version',
        'source_version','category_bytes']);
    ps := public.openmates_storage_int(input -> 'period_start_at', 'invalid_storage_period');
    bytes := public.openmates_storage_safe(input -> 'measured_bytes', 'invalid_storage_bytes');
    credits := public.openmates_storage_int(input -> 'credits_due', 'invalid_storage_credits');
    IF credits <= 0 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_credits'); END IF;
    IF jsonb_typeof(input -> 'free_bytes') IS DISTINCT FROM 'number'
       OR (input ->> 'free_bytes')::numeric <> 1073741824 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_policy_mismatch');
    END IF;
    rate := public.openmates_storage_int(input -> 'credits_per_gib', 'invalid_storage_rate');
    excess := greatest(0, bytes - 1073741824);
    expected := div(excess + 1073741824 - 1, 1073741824) * rate;
    IF rate <> 3 OR credits <> expected THEN
        PERFORM public.openmates_storage_fail(409, 'storage_quote_mismatch');
    END IF;
    pv := public.openmates_storage_str(input -> 'policy_version', 'invalid_storage_policy_version', 100);
    sv := public.openmates_storage_str(input -> 'source_version', 'invalid_storage_source_version', 100);
    cats := input -> 'category_bytes';
    IF cats IS NULL OR jsonb_typeof(cats) <> 'object' THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_request');
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(cats)) > 20 OR EXISTS (
        SELECT 1 FROM jsonb_each(cats) AS e
        WHERE jsonb_typeof(e.value) <> 'number'
           OR (e.value #>> '{}')::numeric <> trunc((e.value #>> '{}')::numeric)
           OR (e.value #>> '{}')::numeric < 0 OR (e.value #>> '{}')::numeric > 9007199254740991
    ) THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_storage_categories');
    END IF;
    cid := public.openmates_storage_str(input -> 'charge_id', 'invalid_charge_id', 255);
    IF cid <> 'storage:' || req.owner_hash || ':' || ps::text THEN
        PERFORM public.openmates_storage_fail(409, 'storage_charge_identity_mismatch');
    END IF;
    pid := public.openmates_storage_hash('storage-period:' || req.owner_hash || ':' || ps::text);

    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN PERFORM public.openmates_storage_fail(409, 'storage_owner_closed'); END IF;
    SELECT * INTO ex FROM public.storage_billing_periods WHERE id = pid FOR UPDATE;
    IF FOUND THEN
        IF ex.user_id::text <> req.user_id OR ex.hashed_user_id <> req.owner_hash
           OR ex.period_start_at <> ps OR ex.charge_id <> cid THEN
            PERFORM public.openmates_storage_fail(409, 'storage_period_identity_mismatch');
        END IF;
        RETURN jsonb_build_object('period', public.openmates_storage_period_json(ex), 'idempotent', true);
    END IF;
    INSERT INTO public.storage_billing_periods (
        id, user_id, hashed_user_id, period_start_at, measured_bytes, credits_due, free_bytes,
        credits_per_gib, policy_version, source_version, category_bytes, charge_id, state,
        created_at, paid_at)
    VALUES (pid, req.user_id::uuid, req.owner_hash, ps, bytes, credits, 1073741824, rate, pv, sv,
        cats, cid, 'unpaid', now(), NULL)
    RETURNING * INTO per;
    RETURN jsonb_build_object('period', public.openmates_storage_period_json(per), 'idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_list_storage_debt(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; o public.storage_billing_owner_state%ROWTYPE; rows jsonb;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id']);
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN
        RETURN jsonb_build_object('periods', '[]'::jsonb, 'has_more', false, 'closed', true);
    END IF;
    SELECT coalesce(jsonb_agg(public.openmates_storage_period_json(p) ORDER BY p.period_start_at), '[]'::jsonb)
      INTO rows
      FROM (SELECT * FROM public.storage_billing_periods
             WHERE hashed_user_id = req.owner_hash AND state = 'unpaid'
             ORDER BY period_start_at ASC LIMIT 21) AS p;
    RETURN jsonb_build_object(
        'periods', coalesce((SELECT jsonb_agg(e.value ORDER BY e.ord) FROM jsonb_array_elements(rows)
            WITH ORDINALITY AS e(value, ord) WHERE e.ord <= 20), '[]'::jsonb),
        'has_more', jsonb_array_length(rows) > 20,
        'warning_count', o.warning_count, 'deadline_at', o.deadline_at);
END;
$fn$;

CREATE FUNCTION public.openmates_mark_storage_period_paid(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; pid text; o public.storage_billing_owner_state%ROWTYPE;
    per public.storage_billing_periods%ROWTYPE; charge public.billing_charge_identities%ROWTYPE;
    remaining boolean;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id','period_id']);
    pid := public.openmates_storage_str(input -> 'period_id', 'invalid_storage_period', 64);
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN PERFORM public.openmates_storage_fail(409, 'storage_owner_closed'); END IF;
    SELECT * INTO per FROM public.storage_billing_periods
     WHERE id = pid AND hashed_user_id = req.owner_hash FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_storage_fail(404, 'storage_period_not_found'); END IF;
    IF per.state NOT IN ('unpaid', 'paid') THEN
        PERFORM public.openmates_storage_fail(409, 'storage_period_not_chargeable');
    END IF;
    SELECT * INTO charge FROM public.billing_charge_identities WHERE charge_id = per.charge_id FOR UPDATE;
    IF NOT FOUND OR charge.hashed_user_id IS DISTINCT FROM req.owner_hash
       OR charge.app_id IS DISTINCT FROM 'system' OR charge.skill_id IS DISTINCT FROM 'storage'
       OR charge.requested_credits IS DISTINCT FROM per.credits_due
       OR charge.charged_credits IS DISTINCT FROM per.credits_due
       OR charge.state IS DISTINCT FROM 'committed' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_charge_not_fully_committed');
    END IF;
    IF per.state <> 'paid' THEN
        UPDATE public.storage_billing_periods SET state = 'paid', paid_at = now() WHERE id = pid;
    END IF;
    remaining := EXISTS (SELECT 1 FROM public.storage_billing_periods
                          WHERE hashed_user_id = req.owner_hash AND state = 'unpaid');
    IF NOT remaining THEN
        PERFORM public.openmates_storage_reset_owner(req.owner_hash, true);
    END IF;
    RETURN jsonb_build_object('state', 'paid', 'all_debt_settled', NOT remaining,
                              'idempotent', per.state = 'paid');
END;
$fn$;

CREATE FUNCTION public.openmates_claim_storage_warning(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; now_at bigint; o public.storage_billing_owner_state%ROWTYPE;
    oldest public.storage_billing_periods%ROWTYPE; episode uuid; total numeric;
    interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id','now_at']);
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN RETURN jsonb_build_object('due', false, 'reason', 'owner_closed'); END IF;
    IF o.warning_manual_review_at IS NOT NULL THEN
        RETURN jsonb_build_object('due', false, 'reason', 'manual_review');
    END IF;
    SELECT * INTO oldest FROM public.storage_billing_periods
     WHERE hashed_user_id = req.owner_hash AND state = 'unpaid'
     ORDER BY period_start_at ASC LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('due', false, 'reason', 'no_debt'); END IF;
    IF o.warning_count >= 4 THEN
        RETURN jsonb_build_object('due', false, 'reason', 'four_delivered',
            'episode_id', o.episode_id, 'deadline_at', o.deadline_at);
    END IF;
    IF o.last_warning_at IS NOT NULL AND now_at < o.last_warning_at + interval_s THEN
        RETURN jsonb_build_object('due', false, 'reason', 'waiting',
            'next_due_at', o.last_warning_at + interval_s);
    END IF;
    episode := coalesce(o.episode_id, gen_random_uuid());
    IF o.episode_id IS NULL THEN
        UPDATE public.storage_billing_owner_state SET episode_id = episode, updated_at = now()
         WHERE id = req.owner_hash;
    END IF;
    SELECT sum(credits_due) INTO total FROM public.storage_billing_periods
     WHERE hashed_user_id = req.owner_hash AND state = 'unpaid';
    RETURN jsonb_build_object('due', true, 'episode_id', episode,
        'warning_stage', o.warning_count + 1, 'oldest_period_id', oldest.id,
        'measured_bytes', oldest.measured_bytes::numeric, 'credits_due', oldest.credits_due,
        'outstanding_credits', total, 'first_warning_at', o.first_warning_at);
END;
$fn$;

CREATE FUNCTION public.openmates_acknowledge_storage_warning(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; episode text; stage bigint; delivery_id text; now_at bigint;
    o public.storage_billing_owner_state%ROWTYPE; d public.email_deliveries%ROWTYPE;
    expected_key text; sent_at bigint; first_at bigint; meta record; date_text text;
    advertised bigint; interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    req := public.openmates_storage_owner_request(input, ARRAY[
        'protocol_version','user_id','hashed_user_id','episode_id','warning_stage',
        'delivery_id','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    delivery_id := public.openmates_storage_uuid(input -> 'delivery_id', 'invalid_storage_delivery');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF stage < 1 OR stage > 4 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_warning'); END IF;
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN PERFORM public.openmates_storage_fail(409, 'storage_owner_closed'); END IF;
    IF o.episode_id IS DISTINCT FROM episode::uuid THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF o.warning_count >= stage THEN
        RETURN jsonb_build_object('warning_count', o.warning_count, 'idempotent', true);
    END IF;
    IF o.warning_count + 1 <> stage THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_order_mismatch');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.storage_billing_periods
                    WHERE hashed_user_id = req.owner_hash AND state = 'unpaid') THEN
        PERFORM public.openmates_storage_fail(409, 'storage_debt_settled');
    END IF;
    SELECT * INTO d FROM public.email_deliveries WHERE id = delivery_id::uuid FOR SHARE;
    expected_key := 'storage-billing-warning:' || episode || ':directus_user:' || req.user_id
        || ':week-' || stage::text;
    IF NOT FOUND OR d.delivery_key IS DISTINCT FROM expected_key OR d.status IS DISTINCT FROM 'sent'
       OR d.provider_delivery_state IS DISTINCT FROM 'delivered' OR d.provider_delivered_at IS NULL THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_not_delivered');
    END IF;
    sent_at := floor(extract(epoch FROM d.provider_delivered_at))::bigint;
    IF sent_at > now_at + 60 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_receipt_in_future');
    END IF;
    first_at := CASE WHEN stage = 1 THEN sent_at ELSE coalesce(o.first_warning_at, 0) END;
    meta := public.openmates_storage_metadata(to_jsonb(d.metadata));
    IF NOT meta.ok THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_advertised_deadline_missing');
    END IF;
    IF o.selection_hash IS NULL OR o.selection_at IS NULL OR sent_at < o.selection_at
       OR jsonb_typeof(meta.val #> '{context,unit_selection_hash}') IS DISTINCT FROM 'string'
       OR (meta.val #>> '{context,unit_selection_hash}') <> o.selection_hash THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_selection_mismatch');
    END IF;
    IF jsonb_typeof(meta.val #> '{context,deadline_date}') IS DISTINCT FROM 'string'
       OR (meta.val #>> '{context,deadline_date}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_advertised_deadline_missing');
    END IF;
    date_text := meta.val #>> '{context,deadline_date}';
    advertised := public.openmates_storage_date_epoch(date_text);
    IF advertised IS NULL THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_advertised_deadline_invalid');
    END IF;
    IF stage > 1 AND (o.last_warning_at IS NULL OR sent_at < o.last_warning_at + interval_s) THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_too_early');
    END IF;
    UPDATE public.storage_billing_owner_state SET
        warning_count = stage, first_warning_at = first_at, last_warning_at = sent_at,
        deadline_at = first_at + 4 * interval_s, updated_at = now(),
        advertised_not_before_at = greatest(coalesce(o.advertised_not_before_at, 0), advertised),
        warning_manual_review_at = NULL, warning_manual_review_reason = NULL
     WHERE id = req.owner_hash;
    UPDATE public.email_deliveries SET storage_warning_acknowledged_at = now() WHERE id = delivery_id::uuid;
    RETURN jsonb_build_object('warning_count', stage, 'first_warning_at', first_at,
        'deadline_at', first_at + 4 * interval_s, 'idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_record_storage_delivery_receipt(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; episode text; stage bigint; delivery_id text; message_id text; state text;
    observed bigint; now_at bigint; o public.storage_billing_owner_state%ROWTYPE;
    d public.email_deliveries%ROWTYPE; key text;
BEGIN
    req := public.openmates_storage_owner_request(input, ARRAY[
        'protocol_version','user_id','hashed_user_id','episode_id','warning_stage',
        'delivery_id','message_id','state','observed_at','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    delivery_id := public.openmates_storage_uuid(input -> 'delivery_id', 'invalid_storage_delivery');
    message_id := public.openmates_storage_str(input -> 'message_id', 'invalid_provider_message_id', 255);
    state := public.openmates_storage_str(input -> 'state', 'invalid_provider_delivery_state', 24);
    observed := public.openmates_storage_int(input -> 'observed_at', 'invalid_provider_event_time');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF stage < 1 OR stage > 4 OR state NOT IN ('delivered', 'failed') OR observed > now_at + 60 THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_provider_delivery_receipt');
    END IF;
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    SELECT * INTO d FROM public.email_deliveries WHERE id = delivery_id::uuid FOR UPDATE;
    key := 'storage-billing-warning:' || episode || ':directus_user:' || req.user_id
        || ':week-' || stage::text;
    IF NOT FOUND OR d.delivery_key IS DISTINCT FROM key
       OR d.provider_message_id IS DISTINCT FROM message_id OR d.status IS DISTINCT FROM 'sent' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_delivery_identity_mismatch');
    END IF;
    IF o.episode_id IS DISTINCT FROM episode::uuid OR o.closed_at IS NOT NULL THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF state = 'delivered' AND (d.sent_at IS NULL
       OR observed < floor(extract(epoch FROM d.sent_at))::bigint - 60) THEN
        PERFORM public.openmates_storage_fail(409, 'storage_delivery_event_before_submission');
    END IF;
    IF state = 'failed' THEN
        IF d.provider_delivery_state IS DISTINCT FROM 'failed' THEN
            UPDATE public.email_deliveries SET provider_delivery_state = 'failed' WHERE id = delivery_id::uuid;
        END IF;
        UPDATE public.storage_billing_owner_state SET
            warning_manual_review_at = now(), warning_manual_review_reason = 'provider_delivery_failed',
            updated_at = now() WHERE id = req.owner_hash;
        RETURN jsonb_build_object('state', 'failed', 'held', true);
    END IF;
    IF d.provider_delivery_state IS NOT DISTINCT FROM 'failed' THEN
        RETURN jsonb_build_object('state', 'failed', 'held', true);
    END IF;
    IF d.provider_delivery_state IS DISTINCT FROM 'delivered' THEN
        UPDATE public.email_deliveries SET provider_delivery_state = 'delivered',
            provider_delivered_at = to_timestamp(observed) WHERE id = delivery_id::uuid;
    END IF;
    RETURN jsonb_build_object('state', 'delivered', 'held', false);
END;
$fn$;

-- storageExpiryGate: the four delivered, acknowledged weekly notices and every
-- advertised date must have passed before expiry is due.
CREATE FUNCTION public.openmates_storage_expiry_gate(
    o public.storage_billing_owner_state, uid text, now_at bigint
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    d public.email_deliveries%ROWTYPE; warning_stage integer; at bigint; first_at bigint; prior_at bigint;
    meta record; date_text text; advertised bigint; interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    IF o.closed_at IS NOT NULL OR o.warning_manual_review_at IS NOT NULL
       OR o.selection_hash IS NULL OR o.warning_count <> 4 THEN
        RETURN false;
    END IF;
    FOR warning_stage IN 1..4 LOOP
        SELECT * INTO d FROM public.email_deliveries
         WHERE delivery_key = 'storage-billing-warning:' || o.episode_id::text
               || ':directus_user:' || uid || ':week-' || warning_stage::text FOR SHARE;
        IF NOT FOUND OR d.provider_delivered_at IS NULL THEN RETURN false; END IF;
        at := floor(extract(epoch FROM d.provider_delivered_at))::bigint;
        meta := public.openmates_storage_metadata(to_jsonb(d.metadata));
        IF NOT meta.ok THEN RETURN false; END IF;
        IF d.status IS DISTINCT FROM 'sent' OR d.provider_delivery_state IS DISTINCT FROM 'delivered'
           OR d.storage_warning_acknowledged_at IS NULL OR at < coalesce(o.selection_at, 0)
           OR jsonb_typeof(meta.val #> '{context,unit_selection_hash}') IS DISTINCT FROM 'string'
           OR (meta.val #>> '{context,unit_selection_hash}') <> o.selection_hash
           OR jsonb_typeof(meta.val #> '{context,deadline_date}') IS DISTINCT FROM 'string'
           OR (meta.val #>> '{context,deadline_date}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
            RETURN false;
        END IF;
        date_text := meta.val #>> '{context,deadline_date}';
        advertised := public.openmates_storage_date_epoch(date_text);
        IF advertised IS NULL OR now_at < advertised
           OR (prior_at IS NOT NULL AND at < prior_at + interval_s) THEN
            RETURN false;
        END IF;
        first_at := coalesce(first_at, at);
        prior_at := at;
    END LOOP;
    RETURN now_at >= first_at + 4 * interval_s AND now_at >= prior_at + interval_s
        AND now_at >= coalesce(o.deadline_at, 0) AND now_at >= coalesce(o.advertised_not_before_at, 0);
END;
$fn$;

CREATE FUNCTION public.openmates_inspect_storage_expiry(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; now_at bigint; o public.storage_billing_owner_state%ROWTYPE;
    oldest public.storage_billing_periods%ROWTYPE; due boolean;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id','now_at']);
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN RETURN jsonb_build_object('due', false, 'reason', 'owner_closed'); END IF;
    IF o.warning_manual_review_at IS NOT NULL THEN
        RETURN jsonb_build_object('due', false, 'reason', 'manual_review');
    END IF;
    SELECT * INTO oldest FROM public.storage_billing_periods
     WHERE hashed_user_id = req.owner_hash AND state = 'unpaid'
     ORDER BY period_start_at ASC LIMIT 1;
    due := FOUND AND public.openmates_storage_expiry_gate(o, req.user_id, now_at);
    RETURN jsonb_build_object('due', due,
        'oldest_period_id', CASE WHEN due THEN oldest.id END,
        'episode_id', CASE WHEN due THEN o.episode_id END, 'deadline_at', o.deadline_at);
END;
$fn$;

CREATE FUNCTION public.openmates_close_storage_billing_for_deleted_account(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; o public.storage_billing_owner_state%ROWTYPE; p public.storage_billing_periods%ROWTYPE;
    c public.billing_charge_identities%ROWTYPE; waived integer := 0; paid integer := 0; fully_paid boolean;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id']);
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL THEN
        RETURN jsonb_build_object('closed', true, 'waived_count', 0, 'idempotent', true);
    END IF;
    -- Personal charges lock this user row before committing a ledger identity.
    PERFORM 1 FROM public.directus_users WHERE id = req.user_id::uuid FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_storage_fail(404, 'billing_user_not_found'); END IF;
    FOR p IN SELECT * FROM public.storage_billing_periods
              WHERE hashed_user_id = req.owner_hash AND state = 'unpaid'
              ORDER BY period_start_at ASC LOOP
        SELECT * INTO c FROM public.billing_charge_identities WHERE charge_id = p.charge_id;
        fully_paid := FOUND AND c.hashed_user_id IS NOT DISTINCT FROM req.owner_hash
            AND c.app_id IS NOT DISTINCT FROM 'system' AND c.skill_id IS NOT DISTINCT FROM 'storage'
            AND c.requested_credits IS NOT DISTINCT FROM p.credits_due
            AND c.charged_credits IS NOT DISTINCT FROM p.credits_due
            AND c.state IS NOT DISTINCT FROM 'committed';
        IF fully_paid THEN
            UPDATE public.storage_billing_periods SET state = 'paid', paid_at = now() WHERE id = p.id;
            paid := paid + 1;
        ELSE
            UPDATE public.storage_billing_periods SET state = 'waived' WHERE id = p.id;
            waived := waived + 1;
        END IF;
    END LOOP;
    UPDATE public.storage_billing_owner_state SET
        closed_at = now(), episode_id = NULL, warning_count = 0, first_warning_at = NULL,
        last_warning_at = NULL, deadline_at = NULL, advertised_not_before_at = NULL,
        warning_manual_review_at = NULL, warning_manual_review_reason = NULL, updated_at = now()
     WHERE id = req.owner_hash;
    RETURN jsonb_build_object('closed', true, 'waived_count', waived, 'paid_count', paid, 'idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_mark_storage_warning_manual_review(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; episode text; stage bigint; delivery_id text; now_at bigint;
    o public.storage_billing_owner_state%ROWTYPE; d public.email_deliveries%ROWTYPE;
    started bigint; accepted_expired boolean; reason text;
BEGIN
    req := public.openmates_storage_owner_request(input, ARRAY[
        'protocol_version','user_id','hashed_user_id','episode_id','warning_stage',
        'delivery_id','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    delivery_id := public.openmates_storage_uuid(input -> 'delivery_id', 'invalid_storage_delivery');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF stage < 1 OR stage > 4 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_warning'); END IF;
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    SELECT * INTO d FROM public.email_deliveries WHERE id = delivery_id::uuid FOR UPDATE;
    IF NOT FOUND OR d.delivery_key IS DISTINCT FROM 'storage-billing-warning:' || episode
        || ':directus_user:' || req.user_id || ':week-' || stage::text THEN
        PERFORM public.openmates_storage_fail(409, 'storage_delivery_identity_mismatch');
    END IF;
    started := floor(extract(epoch FROM d.processing_started_at))::bigint;
    accepted_expired := d.status = 'sent' AND d.provider_delivery_state = 'accepted'
        AND (started IS NULL OR now_at >= started + 90 * 86400);
    IF d.status NOT IN ('failed', 'processing') AND NOT coalesce(accepted_expired, false) THEN
        RETURN jsonb_build_object('held', false, 'reason', 'delivery_changed');
    END IF;
    IF started IS NOT NULL AND now_at < started + 600 THEN
        RETURN jsonb_build_object('held', false, 'reason', 'retry_window_open');
    END IF;
    reason := CASE WHEN coalesce(accepted_expired, false)
        THEN 'provider_delivery_unverified' ELSE 'provider_receipt_uncertain' END;
    UPDATE public.email_deliveries SET status = 'manual_review', error = reason WHERE id = delivery_id::uuid;
    IF o.closed_at IS NULL AND o.episode_id IS NOT DISTINCT FROM episode::uuid
       AND o.warning_count + 1 = stage THEN
        UPDATE public.storage_billing_owner_state SET
            warning_manual_review_at = now(), warning_manual_review_reason = reason, updated_at = now()
         WHERE id = req.owner_hash;
        RETURN jsonb_build_object('held', true, 'reason', reason);
    END IF;
    RETURN jsonb_build_object('held', false, 'reason', 'owner_episode_changed');
END;
$fn$;

DO $grants$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'openmates_freeze_storage_period', 'openmates_list_storage_debt',
        'openmates_mark_storage_period_paid', 'openmates_claim_storage_warning',
        'openmates_acknowledge_storage_warning', 'openmates_record_storage_delivery_receipt',
        'openmates_inspect_storage_expiry', 'openmates_close_storage_billing_for_deleted_account',
        'openmates_mark_storage_warning_manual_review'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%I(jsonb) FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(jsonb) TO om_data_storage_billing', f);
    END LOOP;
    FOREACH f IN ARRAY ARRAY[
        'openmates_storage_fail(integer, text)', 'openmates_storage_str(jsonb, text, integer)',
        'openmates_storage_int(jsonb, text)', 'openmates_storage_safe(jsonb, text)',
        'openmates_storage_uuid(jsonb, text)', 'openmates_storage_hash(text)',
        'openmates_storage_owner_request(jsonb, text[])',
        'openmates_storage_locked_owner(text, text)', 'openmates_storage_ts(timestamptz)',
        'openmates_storage_period_json(public.storage_billing_periods)',
        'openmates_storage_reset_owner(text, boolean)', 'openmates_storage_metadata(jsonb)',
        'openmates_storage_date_epoch(text)',
        'openmates_storage_expiry_gate(public.storage_billing_owner_state, text, bigint)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    END LOOP;
END;
$grants$;
GRANT USAGE ON SCHEMA public TO om_data_storage_billing;
