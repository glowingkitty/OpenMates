SET LOCAL search_path TO pg_catalog;

-- Team storage billing operations ported from the sub-chat orchestration
-- Directus extension (src/operations.js, freezeTeamStoragePeriod ...
-- inspectTeamStorageExpiry). Reuses the helpers and the workload role of 0070.
-- Left on the extension (they need the storage unit discovery and reference
-- tombstone logic): freeze_team_storage_warning_units, apply_team_storage_expiry.

-- operationBody + teamStorageOwner: allowed keys, protocol version, team hash.
CREATE FUNCTION public.openmates_team_storage_request(input jsonb, allowed text[]) RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE team_hash text;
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
    team_hash := public.openmates_storage_str(input -> 'hashed_team_id', 'invalid_team', 64);
    IF team_hash !~ '^[a-f0-9]{64}$' THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_team');
    END IF;
    RETURN team_hash;
END;
$fn$;

-- jsonValue(): a JSON string column value is parsed, anything else is used as is.
CREATE FUNCTION public.openmates_team_storage_jv(j jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT CASE WHEN jsonb_typeof(j) = 'string' THEN (j #>> '{}')::jsonb ELSE j END
$fn$;

-- teamStorageRecipients: sorted active owner/admin hashes, each resolvable to a user.
CREATE FUNCTION public.openmates_team_storage_recipients(team_hash text) RETURNS text[]
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE raw_count integer; hashes text[]; resolved integer;
BEGIN
    SELECT count(*), array_agg(DISTINCT sub.hashed_user_id ORDER BY sub.hashed_user_id)
      INTO raw_count, hashes
      FROM (SELECT m.hashed_user_id FROM public.team_memberships AS m
             WHERE m.hashed_team_id = team_hash AND m.status = 'active'
               AND m.role IN ('owner', 'admin') LIMIT 101) AS sub;
    IF hashes IS NULL OR raw_count > 100 OR EXISTS (
        SELECT 1 FROM unnest(hashes) AS h WHERE h IS NULL OR h !~ '^[a-f0-9]{64}$') THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_recipients_unresolved');
    END IF;
    SELECT count(*) INTO resolved FROM public.directus_users AS u
     WHERE public.openmates_storage_hash(u.id::text) = ANY (hashes);
    IF resolved <> cardinality(hashes) THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_recipients_unresolved');
    END IF;
    RETURN hashes;
END;
$fn$;

-- lockedTeamStorageOwner: advisory lock, active team, row lock, create-on-first-touch.
CREATE FUNCTION public.openmates_team_storage_locked_owner(team_hash text)
RETURNS public.team_storage_billing_owner_state
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE o public.team_storage_billing_owner_state%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('team-storage-billing:' || team_hash, 0));
    IF NOT EXISTS (SELECT 1 FROM public.teams AS t WHERE t.hashed_team_id = team_hash AND t.status = 'active') THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_owner_inactive');
    END IF;
    SELECT * INTO o FROM public.team_storage_billing_owner_state AS s WHERE s.id = team_hash FOR UPDATE;
    IF FOUND AND (o.hashed_team_id IS DISTINCT FROM team_hash OR o.owner_kind IS DISTINCT FROM 'team') THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_owner_mismatch');
    END IF;
    IF NOT FOUND THEN
        INSERT INTO public.team_storage_billing_owner_state
            (id, owner_kind, hashed_team_id, episode_id, warning_count, updated_at)
        VALUES (team_hash, 'team', team_hash, NULL, 0, now())
        RETURNING * INTO o;
    END IF;
    RETURN o;
END;
$fn$;

-- resetTeamStorageWarning: clears the warning episode, selection and review markers.
CREATE FUNCTION public.openmates_team_storage_reset_warning(team_hash text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    UPDATE public.team_storage_billing_owner_state SET
        episode_id = NULL, warning_count = 0, first_warning_at = NULL, last_warning_at = NULL,
        deadline_at = NULL, advertised_not_before_at = NULL, warning_manual_review_at = NULL,
        warning_manual_review_reason = NULL, selection_hash = NULL, selection_at = NULL,
        selection_source_version = NULL, selection_policy_version = NULL, selected_bytes = NULL,
        warned_period_ids = NULL, warned_recipient_hashes = NULL, updated_at = now()
     WHERE id = team_hash;
END;
$fn$;

CREATE FUNCTION public.openmates_team_storage_period_json(p public.team_storage_billing_periods) RETURNS jsonb
LANGUAGE sql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT jsonb_build_object(
        'id', p.id, 'owner_kind', p.owner_kind, 'hashed_team_id', p.hashed_team_id,
        'period_start_at', p.period_start_at, 'measured_bytes', p.measured_bytes,
        'credits_due', p.credits_due, 'free_bytes', p.free_bytes,
        'credits_per_gib', p.credits_per_gib, 'policy_version', p.policy_version,
        'source_version', p.source_version, 'category_bytes', p.category_bytes::jsonb,
        'charge_id', p.charge_id, 'state', p.state,
        'created_at', public.openmates_storage_ts(p.created_at),
        'paid_at', public.openmates_storage_ts(p.paid_at),
        'waived_at', public.openmates_storage_ts(p.waived_at),
        'waived_episode_id', p.waived_episode_id,
        'waiver_audit', p.waiver_audit::jsonb)
$fn$;

-- teamStorageStageReceipts: exactly one provider receipt row per recipient for a
-- stage, each with the expected delivery key; NULL when the set is not complete.
CREATE FUNCTION public.openmates_team_storage_stage_receipts(
    o public.team_storage_billing_owner_state, v_stage integer, recipients text[]
) RETURNS public.email_deliveries[]
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    r public.email_deliveries%ROWTYPE; acc public.email_deliveries[] := ARRAY[]::public.email_deliveries[];
    seen text[] := ARRAY[]::text[]; uh text;
BEGIN
    FOR r IN SELECT * FROM public.email_deliveries AS e
              WHERE e.email_type = 'team-storage-billing-warning'
                AND e.campaign_key::text IS NOT DISTINCT FROM o.episode_id::text
                AND e.stage = 'week-' || v_stage::text FOR SHARE LOOP
        acc := array_append(acc, r);
    END LOOP;
    IF cardinality(acc) <> cardinality(recipients) THEN RETURN NULL; END IF;
    FOREACH r IN ARRAY acc LOOP
        IF r.recipient_kind IS DISTINCT FROM 'directus_user' OR r.recipient_id IS NULL THEN RETURN NULL; END IF;
        uh := public.openmates_storage_hash(r.recipient_id::text);
        IF NOT (uh = ANY (recipients)) OR uh = ANY (seen) OR r.delivery_key IS DISTINCT FROM
           'team-storage-billing-warning:' || o.episode_id::text || ':directus_user:'
           || r.recipient_id::text || ':week-' || v_stage::text THEN
            RETURN NULL;
        END IF;
        seen := array_append(seen, uh);
    END LOOP;
    IF cardinality(seen) = cardinality(recipients) THEN RETURN acc; END IF;
    RETURN NULL;
END;
$fn$;

-- teamStorageCurrentEmailHashes: user hash -> current verified email hash (hex), or NULL.
CREATE FUNCTION public.openmates_team_storage_current_emails(recipients text[]) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    u record; c record; result jsonb := '{}'::jsonb; user_count integer := 0; contact_count integer;
BEGIN
    FOR u IN SELECT du.id, du.hashed_email FROM public.directus_users AS du
              WHERE public.openmates_storage_hash(du.id::text) = ANY (recipients) FOR SHARE LOOP
        user_count := user_count + 1;
    END LOOP;
    IF user_count <> cardinality(recipients) THEN RETURN NULL; END IF;
    SELECT count(*) INTO contact_count FROM (
        SELECT 1 FROM public.account_contact_emails AS a
         WHERE a.user_id::text IN (SELECT du.id::text FROM public.directus_users AS du
                                    WHERE public.openmates_storage_hash(du.id::text) = ANY (recipients))
           AND a.purpose = 'account_lifecycle' FOR SHARE) AS locked_contacts;
    IF contact_count <> cardinality(recipients) THEN RETURN NULL; END IF;
    FOR u IN SELECT du.id, du.hashed_email FROM public.directus_users AS du
              WHERE public.openmates_storage_hash(du.id::text) = ANY (recipients) LOOP
        IF u.hashed_email IS NULL OR u.hashed_email !~ '^[A-Za-z0-9+/]{43}=$' THEN RETURN NULL; END IF;
        SELECT a.verified_at, a.hashed_email INTO c FROM public.account_contact_emails AS a
         WHERE a.user_id::text = u.id::text AND a.purpose = 'account_lifecycle' LIMIT 1;
        IF NOT FOUND OR c.verified_at IS NULL OR c.hashed_email IS DISTINCT FROM u.hashed_email THEN
            RETURN NULL;
        END IF;
        IF length(decode(u.hashed_email, 'base64')) <> 32 THEN RETURN NULL; END IF;
        result := result || jsonb_build_object(public.openmates_storage_hash(u.id::text),
                                               encode(decode(u.hashed_email, 'base64'), 'hex'));
    END LOOP;
    IF (SELECT count(*) FROM jsonb_object_keys(result)) = cardinality(recipients) THEN RETURN result; END IF;
    RETURN NULL;
END;
$fn$;

-- teamStorageDeliveredReceipt: provider-delivered evidence of one notice.
CREATE FUNCTION public.openmates_team_storage_delivered_receipt(
    d public.email_deliveries, o public.team_storage_billing_owner_state, now_at bigint,
    OUT r_ok boolean, OUT r_sent bigint, OUT r_adv bigint
) RETURNS record
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE meta record; date_text text; hash_node jsonb;
BEGIN
    r_ok := false;
    IF d.provider_delivered_at IS NULL THEN RETURN; END IF;
    r_sent := floor(extract(epoch FROM d.provider_delivered_at))::bigint;
    meta := public.openmates_storage_metadata(to_jsonb(d.metadata));
    IF NOT meta.ok THEN RETURN; END IF;
    date_text := meta.val #>> '{context,deadline_date}';
    IF jsonb_typeof(meta.val #> '{context,deadline_date}') = 'string' AND date_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        r_adv := public.openmates_storage_date_epoch(date_text);
    END IF;
    hash_node := meta.val #> '{context,unit_selection_hash}';
    IF d.status IS DISTINCT FROM 'sent' OR d.provider_delivery_state IS DISTINCT FROM 'delivered'
       OR r_sent < coalesce(o.selection_at, 0) OR r_sent > now_at + 60 OR r_adv IS NULL
       OR NOT ((jsonb_typeof(hash_node) = 'string' AND (hash_node #>> '{}') IS NOT DISTINCT FROM o.selection_hash)
               OR (o.selection_hash IS NULL AND jsonb_typeof(hash_node) = 'null')) THEN
        RETURN;
    END IF;
    r_ok := true;
END;
$fn$;

-- teamStorageExpiryGate: every recipient received, acknowledged and waited out all four notices.
CREATE FUNCTION public.openmates_team_storage_expiry_gate(
    o public.team_storage_billing_owner_state, team_hash text, now_at bigint
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    recipients text[]; emails jsonb; v_stage integer; rows public.email_deliveries[];
    r public.email_deliveries%ROWTYPE; ev record; stage_at bigint; first_at bigint; prior_at bigint;
    interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    IF o.warning_manual_review_at IS NOT NULL OR o.warning_manual_review_reason IS NOT NULL
       OR o.selection_hash IS NULL OR o.warning_count <> 4 THEN
        RETURN false;
    END IF;
    recipients := public.openmates_team_storage_recipients(team_hash);
    IF to_jsonb(recipients) IS DISTINCT FROM public.openmates_team_storage_jv(o.warned_recipient_hashes::jsonb) THEN
        RETURN false;
    END IF;
    emails := public.openmates_team_storage_current_emails(recipients);
    IF emails IS NULL THEN RETURN false; END IF;
    FOR v_stage IN 1..4 LOOP
        rows := public.openmates_team_storage_stage_receipts(o, v_stage, recipients);
        IF rows IS NULL THEN RETURN false; END IF;
        stage_at := 0;
        FOREACH r IN ARRAY rows LOOP
            IF (emails ->> public.openmates_storage_hash(r.recipient_id::text)) IS DISTINCT FROM r.recipient_hash THEN
                RETURN false;
            END IF;
            ev := public.openmates_team_storage_delivered_receipt(r, o, now_at);
            IF NOT ev.r_ok OR r.storage_warning_acknowledged_at IS NULL OR now_at < ev.r_adv THEN
                RETURN false;
            END IF;
            stage_at := greatest(stage_at, ev.r_sent);
        END LOOP;
        IF prior_at IS NOT NULL AND stage_at < prior_at + interval_s THEN RETURN false; END IF;
        first_at := coalesce(first_at, stage_at);
        prior_at := stage_at;
    END LOOP;
    RETURN now_at >= first_at + 4 * interval_s AND now_at >= prior_at + interval_s
        AND now_at >= coalesce(o.deadline_at, 0) AND now_at >= coalesce(o.advertised_not_before_at, 0);
END;
$fn$;

CREATE FUNCTION public.openmates_freeze_team_storage_period(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; ps bigint; bytes numeric; credits bigint; rate bigint; free_node jsonb; expected numeric;
    pv text; sv text; cats jsonb; cid text; pid text;
    ex public.team_storage_billing_periods%ROWTYPE; per public.team_storage_billing_periods%ROWTYPE;
    o public.team_storage_billing_owner_state%ROWTYPE;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'period_start_at','measured_bytes','credits_due','charge_id','free_bytes','credits_per_gib',
        'policy_version','source_version','category_bytes']);
    ps := public.openmates_storage_int(input -> 'period_start_at', 'invalid_storage_period');
    IF jsonb_typeof(input -> 'measured_bytes') IS DISTINCT FROM 'number' THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_storage_bytes');
    END IF;
    bytes := (input ->> 'measured_bytes')::numeric;
    IF bytes <> trunc(bytes) OR abs(bytes) > 9007199254740991 OR bytes <= 1073741824 THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_storage_bytes');
    END IF;
    credits := public.openmates_storage_int(input -> 'credits_due', 'invalid_storage_credits');
    free_node := input -> 'free_bytes';
    rate := public.openmates_storage_int(input -> 'credits_per_gib', 'invalid_storage_rate');
    expected := ceil((bytes - 1073741824) / 1073741824) * 3;
    IF jsonb_typeof(free_node) IS DISTINCT FROM 'number' OR (free_node #>> '{}')::numeric <> 1073741824
       OR rate <> 3 OR credits <> expected THEN
        PERFORM public.openmates_storage_fail(409, 'storage_quote_mismatch');
    END IF;
    pv := public.openmates_storage_str(input -> 'policy_version', 'invalid_storage_policy_version', 100);
    sv := public.openmates_storage_str(input -> 'source_version', 'invalid_storage_source_version', 100);
    IF pv <> 'team-storage-1gb-3credits-week-v1' OR sv <> 'logical-s3-v1' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_policy_mismatch');
    END IF;
    cats := input -> 'category_bytes';
    IF cats IS NULL OR jsonb_typeof(cats) <> 'object' THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_request');
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(cats)) > 20 OR EXISTS (
        SELECT 1 FROM jsonb_each(cats) AS e
        WHERE jsonb_typeof(e.value) <> 'number'
           OR (e.value #>> '{}')::numeric <> trunc((e.value #>> '{}')::numeric)
           OR (e.value #>> '{}')::numeric < 0 OR (e.value #>> '{}')::numeric > 9007199254740991
    ) OR (SELECT coalesce(sum((e.value #>> '{}')::numeric), 0) FROM jsonb_each(cats) AS e) <> bytes THEN
        PERFORM public.openmates_storage_fail(409, 'storage_quote_mismatch');
    END IF;
    cid := public.openmates_storage_str(input -> 'charge_id', 'invalid_charge_id', 255);
    IF cid <> 'team-storage:' || th || ':' || ps::text THEN
        PERFORM public.openmates_storage_fail(409, 'storage_charge_identity_mismatch');
    END IF;
    pid := public.openmates_storage_hash('team-storage-period:' || th || ':' || ps::text);

    o := public.openmates_team_storage_locked_owner(th);
    SELECT * INTO ex FROM public.team_storage_billing_periods AS p WHERE p.id = pid FOR UPDATE;
    IF FOUND THEN
        IF ex.owner_kind IS DISTINCT FROM 'team' OR ex.hashed_team_id IS DISTINCT FROM th
           OR ex.charge_id IS DISTINCT FROM cid OR ex.measured_bytes::numeric <> bytes
           OR ex.credits_due IS DISTINCT FROM credits::integer OR ex.policy_version IS DISTINCT FROM pv
           OR ex.source_version IS DISTINCT FROM sv THEN
            PERFORM public.openmates_storage_fail(409, 'storage_period_identity_mismatch');
        END IF;
        RETURN jsonb_build_object('period', public.openmates_team_storage_period_json(ex), 'idempotent', true);
    END IF;
    INSERT INTO public.team_storage_billing_periods (
        id, owner_kind, hashed_team_id, period_start_at, measured_bytes, credits_due, free_bytes,
        credits_per_gib, policy_version, source_version, category_bytes, charge_id, state,
        created_at, paid_at)
    VALUES (pid, 'team', th, ps, bytes::bigint::text, credits, '1073741824', rate, pv, sv, cats, cid,
        'unpaid', now(), NULL)
    RETURNING * INTO per;
    RETURN jsonb_build_object('period',
        (public.openmates_team_storage_period_json(per) - 'waived_at' - 'waived_episode_id' - 'waiver_audit')
        || jsonb_build_object('measured_bytes', bytes, 'free_bytes', 1073741824),
        'idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_list_team_storage_debt(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE th text; o public.team_storage_billing_owner_state%ROWTYPE; rows jsonb; total numeric;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id']);
    o := public.openmates_team_storage_locked_owner(th);
    SELECT coalesce(jsonb_agg(public.openmates_team_storage_period_json(p) ORDER BY p.period_start_at), '[]'::jsonb)
      INTO rows
      FROM (SELECT * FROM public.team_storage_billing_periods AS q
             WHERE q.hashed_team_id = th AND q.state = 'unpaid'
             ORDER BY q.period_start_at ASC LIMIT 21) AS p;
    SELECT coalesce(sum(q.credits_due), 0) INTO total FROM public.team_storage_billing_periods AS q
     WHERE q.hashed_team_id = th AND q.state = 'unpaid';
    RETURN jsonb_build_object(
        'periods', coalesce((SELECT jsonb_agg(e.value ORDER BY e.ord) FROM jsonb_array_elements(rows)
            WITH ORDINALITY AS e(value, ord) WHERE e.ord <= 20), '[]'::jsonb),
        'has_more', jsonb_array_length(rows) > 20, 'outstanding_credits', total,
        'warning_count', o.warning_count, 'deadline_at', o.deadline_at);
END;
$fn$;

CREATE FUNCTION public.openmates_commit_team_storage_charge(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; pid text; expected_version bigint; occurred bigint; actor text;
    o public.team_storage_billing_owner_state%ROWTYPE; per public.team_storage_billing_periods%ROWTYPE;
    account public.team_credit_accounts%ROWTYPE; ev public.team_credit_events%ROWTYPE;
    held bigint; updated integer;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'period_id','expected_version','occurred_at']);
    pid := public.openmates_storage_str(input -> 'period_id', 'invalid_storage_period', 64);
    expected_version := public.openmates_storage_int(input -> 'expected_version', 'invalid_account_version');
    occurred := public.openmates_storage_int(input -> 'occurred_at', 'invalid_occurred_at');
    actor := public.openmates_storage_hash('system:team-storage');
    o := public.openmates_team_storage_locked_owner(th);
    SELECT * INTO per FROM public.team_storage_billing_periods AS p
     WHERE p.id = pid AND p.hashed_team_id = th FOR UPDATE;
    IF NOT FOUND OR per.owner_kind IS DISTINCT FROM 'team' THEN
        PERFORM public.openmates_storage_fail(404, 'storage_period_not_found');
    END IF;
    account := public.openmates_sco_team_account(th);
    SELECT * INTO ev FROM public.team_credit_events AS e WHERE e.event_id = per.charge_id FOR UPDATE;
    IF per.state = 'paid' THEN
        IF NOT FOUND OR ev.hashed_team_id IS DISTINCT FROM th OR ev.actor_user_hash IS DISTINCT FROM actor
           OR ev.event_type IS DISTINCT FROM 'deduction' OR ev.amount IS DISTINCT FROM -per.credits_due THEN
            PERFORM public.openmates_storage_fail(409, 'storage_charge_not_fully_committed');
        END IF;
        RETURN jsonb_build_object('state', 'paid', 'idempotent', true,
            'charged_credits', per.credits_due, 'account', to_jsonb(account));
    END IF;
    IF per.state IS DISTINCT FROM 'unpaid' OR FOUND THEN
        PERFORM public.openmates_storage_fail(409, 'storage_period_not_chargeable');
    END IF;
    IF account.version IS DISTINCT FROM expected_version THEN
        PERFORM public.openmates_storage_fail(409, 'stale_team_credit_balance');
    END IF;
    SELECT coalesce(sum(r.quoted_credits), 0) INTO held FROM public.billing_reservations AS r
     WHERE r.subject_kind = 'team' AND r.subject_hash = th AND r.state = 'reserved';
    IF account.balance_credits - held < per.credits_due THEN
        PERFORM public.openmates_storage_fail(402, 'insufficient_team_credits');
    END IF;
    -- encrypted_balance is an opaque client snapshot; the numeric ledger and the
    -- version are authoritative for this trusted SYSTEM debit.
    UPDATE public.team_credit_accounts AS a SET
        balance_credits = account.balance_credits - per.credits_due,
        version = expected_version + 1, updated_at = occurred
     WHERE a.id = account.id AND a.version = expected_version AND a.balance_credits >= per.credits_due;
    GET DIAGNOSTICS updated = ROW_COUNT;
    IF updated <> 1 THEN PERFORM public.openmates_storage_fail(409, 'stale_team_credit_balance'); END IF;
    INSERT INTO public.team_credit_events (id, event_id, hashed_team_id, actor_user_hash, event_type,
                                           amount, encrypted_metadata, created_at)
    VALUES (gen_random_uuid(), per.charge_id, th, actor, 'deduction', -per.credits_due, NULL, occurred);
    INSERT INTO public.team_usage_events (id, event_id, hashed_team_id, actor_user_hash, workspace_type,
                                          object_id_hash, credit_amount, created_at)
    VALUES (gen_random_uuid(), per.charge_id, th, actor, 'team_storage', NULL, per.credits_due, occurred);
    UPDATE public.team_storage_billing_periods SET state = 'paid', paid_at = now()
     WHERE id = per.id AND state = 'unpaid';
    IF NOT EXISTS (SELECT 1 FROM public.team_storage_billing_periods AS p
                    WHERE p.hashed_team_id = th AND p.state = 'unpaid') THEN
        PERFORM public.openmates_team_storage_reset_warning(th);
    END IF;
    RETURN jsonb_build_object('state', 'paid', 'idempotent', false, 'charged_credits', per.credits_due,
        'account', to_jsonb(account) || jsonb_build_object(
            'balance_credits', account.balance_credits - per.credits_due, 'version', expected_version + 1));
END;
$fn$;

CREATE FUNCTION public.openmates_claim_team_storage_warning(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; now_at bigint; o public.team_storage_billing_owner_state%ROWTYPE; recipients text[];
    oldest public.team_storage_billing_periods%ROWTYPE; frozen jsonb; episode uuid; total numeric;
    interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id','now_at']);
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    o := public.openmates_team_storage_locked_owner(th);
    recipients := public.openmates_team_storage_recipients(th);
    SELECT * INTO oldest FROM public.team_storage_billing_periods AS p
     WHERE p.hashed_team_id = th AND p.state = 'unpaid' ORDER BY p.period_start_at ASC LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('due', false, 'reason', 'no_debt'); END IF;
    frozen := public.openmates_team_storage_jv(o.warned_recipient_hashes::jsonb);
    IF frozen IS NOT NULL AND frozen <> 'null'::jsonb AND frozen <> to_jsonb(recipients) THEN
        -- Newly appointed owners/admins need their own four-week notice clock.
        PERFORM public.openmates_team_storage_reset_warning(th);
        SELECT * INTO o FROM public.team_storage_billing_owner_state AS s WHERE s.id = th;
    END IF;
    IF o.warning_manual_review_at IS NOT NULL THEN
        RETURN jsonb_build_object('due', false, 'reason', 'manual_review');
    END IF;
    IF o.warning_count >= 4 THEN
        RETURN jsonb_build_object('due', false, 'reason', 'four_delivered', 'episode_id', o.episode_id,
            'deadline_at', o.deadline_at, 'recipient_hashes', to_jsonb(recipients));
    END IF;
    IF o.last_warning_at IS NOT NULL AND now_at < o.last_warning_at + interval_s THEN
        RETURN jsonb_build_object('due', false, 'reason', 'waiting', 'next_due_at', o.last_warning_at + interval_s);
    END IF;
    episode := coalesce(o.episode_id, gen_random_uuid());
    IF o.episode_id IS NULL THEN
        UPDATE public.team_storage_billing_owner_state SET episode_id = episode,
            warned_recipient_hashes = to_jsonb(recipients), updated_at = now() WHERE id = th;
    END IF;
    SELECT sum(p.credits_due) INTO total FROM public.team_storage_billing_periods AS p
     WHERE p.hashed_team_id = th AND p.state = 'unpaid';
    RETURN jsonb_build_object('due', true, 'episode_id', episode, 'warning_stage', o.warning_count + 1,
        'oldest_period_id', oldest.id, 'measured_bytes', oldest.measured_bytes::bigint,
        'credits_due', oldest.credits_due, 'outstanding_credits', total,
        'first_warning_at', o.first_warning_at, 'recipient_hashes', to_jsonb(recipients));
END;
$fn$;

CREATE FUNCTION public.openmates_list_team_storage_recipients(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE th text; o public.team_storage_billing_owner_state%ROWTYPE; hashes text[]; result jsonb;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id']);
    o := public.openmates_team_storage_locked_owner(th);
    hashes := public.openmates_team_storage_recipients(th);
    SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', u.id::text,
               'user_hash', public.openmates_storage_hash(u.id::text))
               ORDER BY public.openmates_storage_hash(u.id::text) COLLATE "C"), '[]'::jsonb)
      INTO result FROM public.directus_users AS u
     WHERE public.openmates_storage_hash(u.id::text) = ANY (hashes);
    IF jsonb_array_length(result) <> cardinality(hashes) THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_recipients_unresolved');
    END IF;
    RETURN jsonb_build_object('recipients', result);
END;
$fn$;

CREATE FUNCTION public.openmates_list_team_storage_warning_units(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; episode text; lim bigint; after text; o public.team_storage_billing_owner_state%ROWTYPE;
    rows jsonb := '[]'::jsonb; units jsonb; more boolean;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'episode_id','limit','after_unit_id']);
    IF jsonb_typeof(input -> 'episode_id') IS DISTINCT FROM 'null' AND input -> 'episode_id' IS NOT NULL THEN
        episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    END IF;
    IF input -> 'limit' IS NULL OR jsonb_typeof(input -> 'limit') = 'null' THEN lim := 100;
    ELSE lim := public.openmates_storage_int(input -> 'limit', 'invalid_storage_unit_limit'); END IF;
    IF lim < 1 OR lim > 100 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_unit_limit'); END IF;
    IF input -> 'after_unit_id' IS NOT NULL AND jsonb_typeof(input -> 'after_unit_id') <> 'null' THEN
        after := public.openmates_storage_str(input -> 'after_unit_id', 'invalid_storage_unit_cursor', 64);
    END IF;
    o := public.openmates_team_storage_locked_owner(th);
    IF episode IS NOT NULL AND episode IS DISTINCT FROM o.episode_id::text THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF o.episode_id IS NOT NULL THEN
        SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                   'unit_id', q.unit_id,
                   'kind', CASE q.kind WHEN 'independent_upload' THEN 'upload'
                       WHEN 'archived_chat_graph' THEN 'cold_chat'
                       WHEN 'artifact_history_prefix' THEN 'artifact_history' END,
                   'resource_id', q.resource_id, 'oldest_at', q.oldest_at, 'bytes', q.bytes::bigint,
                   'fingerprint', q.fingerprint)) ORDER BY q.unit_id), '[]'::jsonb)
          INTO rows
          FROM (SELECT * FROM public.team_storage_billing_warning_units AS w
                 WHERE w.hashed_team_id = th AND w.episode_id = o.episode_id
                   AND (after IS NULL OR w.unit_id > after)
                 ORDER BY w.unit_id ASC LIMIT lim + 1) AS q;
    END IF;
    more := jsonb_array_length(rows) > lim;
    SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb) INTO units
      FROM jsonb_array_elements(rows) WITH ORDINALITY AS e(value, ord) WHERE e.ord <= lim;
    RETURN jsonb_build_object('episode_id', o.episode_id, 'warning_count', o.warning_count,
        'deadline_at', o.deadline_at, 'manual_review', o.warning_manual_review_at IS NOT NULL,
        'notice_held', o.warning_manual_review_reason IS NOT NULL AND o.warning_manual_review_at IS NULL,
        'notice_hold_reason', CASE WHEN o.warning_manual_review_at IS NOT NULL THEN NULL
                              ELSE o.warning_manual_review_reason END,
        'unit_selection_hash', o.selection_hash, 'units', units, 'has_more', more,
        'next_after_unit_id', CASE WHEN more THEN units -> (jsonb_array_length(units) - 1) -> 'unit_id' END);
END;
$fn$;

CREATE FUNCTION public.openmates_acknowledge_team_storage_warning(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; episode text; v_stage bigint; now_at bigint; o public.team_storage_billing_owner_state%ROWTYPE;
    recipients text[]; rows public.email_deliveries[]; r public.email_deliveries%ROWTYPE; ev record;
    delivered_at bigint := 0; advertised_at bigint := 0; first_at bigint; ids uuid[] := ARRAY[]::uuid[];
    interval_s constant bigint := 7 * 24 * 60 * 60;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'episode_id','warning_stage','recipient_hashes','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    v_stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF v_stage < 1 OR v_stage > 4 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_warning'); END IF;
    o := public.openmates_team_storage_locked_owner(th);
    IF o.episode_id::text IS DISTINCT FROM episode OR o.selection_hash IS NULL THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    recipients := public.openmates_team_storage_recipients(th);
    IF to_jsonb(recipients) IS DISTINCT FROM public.openmates_team_storage_jv(o.warned_recipient_hashes::jsonb)
       OR to_jsonb(recipients) IS DISTINCT FROM (input -> 'recipient_hashes') THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_recipients_changed');
    END IF;
    IF o.warning_count >= v_stage THEN
        RETURN jsonb_build_object('warning_count', o.warning_count, 'idempotent', true);
    END IF;
    IF o.warning_count + 1 <> v_stage THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_order_mismatch');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.team_storage_billing_periods AS p
                    WHERE p.hashed_team_id = th AND p.state = 'unpaid') THEN
        PERFORM public.openmates_storage_fail(409, 'storage_debt_settled');
    END IF;
    rows := public.openmates_team_storage_stage_receipts(o, v_stage::integer, recipients);
    IF rows IS NULL THEN PERFORM public.openmates_storage_fail(409, 'storage_warning_not_delivered'); END IF;
    FOREACH r IN ARRAY rows LOOP
        ev := public.openmates_team_storage_delivered_receipt(r, o, now_at);
        IF NOT ev.r_ok THEN PERFORM public.openmates_storage_fail(409, 'storage_warning_not_delivered'); END IF;
        delivered_at := greatest(delivered_at, ev.r_sent);
        advertised_at := greatest(advertised_at, ev.r_adv);
        ids := array_append(ids, r.id);
    END LOOP;
    IF v_stage > 1 AND (o.last_warning_at IS NULL OR delivered_at < o.last_warning_at + interval_s) THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_too_early');
    END IF;
    first_at := CASE WHEN v_stage = 1 THEN delivered_at ELSE coalesce(o.first_warning_at, 0) END;
    UPDATE public.team_storage_billing_owner_state SET
        warning_count = v_stage, first_warning_at = first_at, last_warning_at = delivered_at,
        deadline_at = first_at + 4 * interval_s,
        advertised_not_before_at = greatest(coalesce(o.advertised_not_before_at, 0), advertised_at),
        warning_manual_review_at = NULL, warning_manual_review_reason = NULL, updated_at = now()
     WHERE id = th;
    UPDATE public.email_deliveries SET storage_warning_acknowledged_at = now() WHERE id = ANY (ids);
    RETURN jsonb_build_object('warning_count', v_stage, 'first_warning_at', first_at,
        'deadline_at', first_at + 4 * interval_s, 'idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_record_team_storage_delivery_receipt(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; episode text; v_stage bigint; user_hash text; delivery_id text; message_id text; v_state text;
    observed bigint; now_at bigint; o public.team_storage_billing_owner_state%ROWTYPE; recipients text[];
    d public.email_deliveries%ROWTYPE; key text;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'episode_id','warning_stage','recipient_hash','delivery_id','message_id','state','observed_at','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    v_stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    user_hash := public.openmates_storage_str(input -> 'recipient_hash', 'invalid_storage_recipient', 64);
    delivery_id := public.openmates_storage_uuid(input -> 'delivery_id', 'invalid_storage_delivery');
    message_id := public.openmates_storage_str(input -> 'message_id', 'invalid_provider_message_id', 255);
    v_state := public.openmates_storage_str(input -> 'state', 'invalid_provider_delivery_state', 24);
    observed := public.openmates_storage_int(input -> 'observed_at', 'invalid_provider_event_time');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF v_stage < 1 OR v_stage > 4 OR v_state NOT IN ('delivered', 'failed') OR observed > now_at + 60 THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_provider_delivery_receipt');
    END IF;
    o := public.openmates_team_storage_locked_owner(th);
    IF o.episode_id::text IS DISTINCT FROM episode THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    recipients := public.openmates_team_storage_recipients(th);
    IF NOT (user_hash = ANY (recipients))
       OR to_jsonb(recipients) IS DISTINCT FROM public.openmates_team_storage_jv(o.warned_recipient_hashes::jsonb) THEN
        PERFORM public.openmates_storage_fail(409, 'team_storage_recipients_changed');
    END IF;
    SELECT * INTO d FROM public.email_deliveries AS e WHERE e.id = delivery_id::uuid FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_storage_fail(409, 'storage_delivery_identity_mismatch'); END IF;
    key := 'team-storage-billing-warning:' || episode || ':directus_user:' || d.recipient_id::text
        || ':week-' || v_stage::text;
    IF public.openmates_storage_hash(d.recipient_id::text) IS DISTINCT FROM user_hash
       OR d.delivery_key IS DISTINCT FROM key OR d.provider_message_id IS DISTINCT FROM message_id
       OR d.status IS DISTINCT FROM 'sent' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_delivery_identity_mismatch');
    END IF;
    IF v_state = 'delivered' AND (d.sent_at IS NULL
       OR observed < floor(extract(epoch FROM d.sent_at))::bigint - 60) THEN
        PERFORM public.openmates_storage_fail(409, 'storage_delivery_event_before_submission');
    END IF;
    IF v_state = 'failed' THEN
        UPDATE public.email_deliveries SET provider_delivery_state = 'failed' WHERE id = d.id;
        UPDATE public.team_storage_billing_owner_state SET warning_manual_review_at = now(),
            warning_manual_review_reason = 'provider_delivery_failed', updated_at = now() WHERE id = th;
        RETURN jsonb_build_object('state', 'failed', 'held', true);
    END IF;
    IF d.provider_delivery_state IS NOT DISTINCT FROM 'failed' THEN
        RETURN jsonb_build_object('state', 'failed', 'held', true);
    END IF;
    IF d.provider_delivery_state IS DISTINCT FROM 'delivered' THEN
        UPDATE public.email_deliveries SET provider_delivery_state = 'delivered',
            provider_delivered_at = to_timestamp(observed) WHERE id = d.id;
    END IF;
    RETURN jsonb_build_object('state', 'delivered', 'held', false);
END;
$fn$;

CREATE FUNCTION public.openmates_mark_team_storage_warning_manual_review(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; episode text; v_stage bigint; user_hash text; delivery_id text; now_at bigint;
    o public.team_storage_billing_owner_state%ROWTYPE; d public.email_deliveries%ROWTYPE;
    started bigint; accepted_expired boolean; reason text;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'episode_id','warning_stage','recipient_hash','delivery_id','now_at']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    v_stage := public.openmates_storage_int(input -> 'warning_stage', 'invalid_storage_warning');
    user_hash := public.openmates_storage_str(input -> 'recipient_hash', 'invalid_storage_recipient', 64);
    delivery_id := public.openmates_storage_uuid(input -> 'delivery_id', 'invalid_storage_delivery');
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF v_stage < 1 OR v_stage > 4 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_warning'); END IF;
    o := public.openmates_team_storage_locked_owner(th);
    SELECT * INTO d FROM public.email_deliveries AS e WHERE e.id = delivery_id::uuid FOR UPDATE;
    IF NOT FOUND OR public.openmates_storage_hash(d.recipient_id::text) IS DISTINCT FROM user_hash
       OR d.delivery_key IS DISTINCT FROM 'team-storage-billing-warning:' || episode
           || ':directus_user:' || d.recipient_id::text || ':week-' || v_stage::text THEN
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
    UPDATE public.email_deliveries SET status = 'manual_review', error = reason WHERE id = d.id;
    IF o.episode_id::text IS NOT DISTINCT FROM episode AND o.warning_count + 1 = v_stage THEN
        UPDATE public.team_storage_billing_owner_state SET warning_manual_review_at = now(),
            warning_manual_review_reason = reason, updated_at = now() WHERE id = th;
        RETURN jsonb_build_object('held', true, 'reason', reason);
    END IF;
    RETURN jsonb_build_object('held', false, 'reason', 'owner_episode_changed');
END;
$fn$;

CREATE FUNCTION public.openmates_set_team_storage_notice_hold(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE th text; episode text; reason text; o public.team_storage_billing_owner_state%ROWTYPE;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id',
        'episode_id','reason']);
    episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    IF jsonb_typeof(input -> 'reason') IS DISTINCT FROM 'null' THEN
        reason := public.openmates_storage_str(input -> 'reason', 'invalid_storage_notice_hold', 80);
        IF reason <> 'recipient_contact_unavailable' THEN
            PERFORM public.openmates_storage_fail(400, 'invalid_storage_notice_hold');
        END IF;
    END IF;
    o := public.openmates_team_storage_locked_owner(th);
    IF o.episode_id::text IS DISTINCT FROM episode OR o.warning_manual_review_at IS NOT NULL THEN
        RETURN jsonb_build_object('held', false, 'reason', 'owner_episode_changed');
    END IF;
    UPDATE public.team_storage_billing_owner_state SET warning_manual_review_reason = reason,
        updated_at = now() WHERE id = th;
    RETURN jsonb_build_object('held', reason IS NOT NULL, 'reason', reason);
END;
$fn$;

CREATE FUNCTION public.openmates_inspect_team_storage_expiry(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; now_at bigint; o public.team_storage_billing_owner_state%ROWTYPE;
    oldest public.team_storage_billing_periods%ROWTYPE; due boolean;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id','now_at']);
    now_at := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    o := public.openmates_team_storage_locked_owner(th);
    SELECT * INTO oldest FROM public.team_storage_billing_periods AS p
     WHERE p.hashed_team_id = th AND p.state = 'unpaid' ORDER BY p.period_start_at ASC LIMIT 1;
    due := FOUND AND public.openmates_team_storage_expiry_gate(o, th, now_at);
    RETURN jsonb_build_object('due', due, 'oldest_period_id', CASE WHEN due THEN oldest.id END,
        'episode_id', CASE WHEN due THEN o.episode_id END, 'deadline_at', o.deadline_at);
END;
$fn$;

DO $grants$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'openmates_freeze_team_storage_period', 'openmates_list_team_storage_debt',
        'openmates_commit_team_storage_charge', 'openmates_claim_team_storage_warning',
        'openmates_list_team_storage_recipients', 'openmates_list_team_storage_warning_units',
        'openmates_acknowledge_team_storage_warning', 'openmates_record_team_storage_delivery_receipt',
        'openmates_mark_team_storage_warning_manual_review', 'openmates_set_team_storage_notice_hold',
        'openmates_inspect_team_storage_expiry'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%I(jsonb) FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(jsonb) TO om_data_storage_billing', f);
    END LOOP;
    FOREACH f IN ARRAY ARRAY[
        'openmates_team_storage_request(jsonb, text[])', 'openmates_team_storage_jv(jsonb)',
        'openmates_team_storage_recipients(text)', 'openmates_team_storage_locked_owner(text)',
        'openmates_team_storage_reset_warning(text)',
        'openmates_team_storage_period_json(public.team_storage_billing_periods)',
        'openmates_team_storage_stage_receipts(public.team_storage_billing_owner_state, integer, text[])',
        'openmates_team_storage_current_emails(text[])',
        'openmates_team_storage_delivered_receipt(public.email_deliveries, public.team_storage_billing_owner_state, bigint)',
        'openmates_team_storage_expiry_gate(public.team_storage_billing_owner_state, text, bigint)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    END LOOP;
END;
$grants$;
