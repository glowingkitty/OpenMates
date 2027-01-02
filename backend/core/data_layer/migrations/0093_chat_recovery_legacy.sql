SET LOCAL search_path TO pg_catalog;

-- Epoch-zero (legacy) inference protocol and recovery cleanup.
-- Reproduces chat-recovery-transaction cleanupExpired, acknowledgeFailureAlert,
-- admitLegacyInference, bindOrdinaryLegacyDispatch, claimLegacyInferenceStart,
-- prepareLegacyBatch, claimLegacyBatch, markLegacyInferenceCompleted,
-- acknowledgeLegacyPersistence, authorizeLegacyCompletion, releaseLegacyInference and
-- activateProtocolEpoch. One entry function call is one extension transaction.
-- The protocol singleton columns are json (not jsonb) and the extension compares
-- lifecycle records by their JSON text, so every write here keeps the extension's key
-- order (json_build_object / json arrays, never jsonb rebuilding). Comparisons of
-- stored admissions use jsonb equality, which is key-order independent.
-- Status codes beyond 400/404/409/500: OM410 (410), OM426 (426), OM503 (503).
DO $recovery_legacy$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_legacy'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing recovery legacy role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_legacy') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_legacy NOLOGIN NOINHERIT;
    END IF;
END;
$recovery_legacy$;

CREATE FUNCTION public.openmates_rl_texts(j json) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT ARRAY(SELECT e #>> '{}' FROM json_array_elements(j) WITH ORDINALITY AS t(e, n) ORDER BY n) $f$;

CREATE FUNCTION public.openmates_rl_elems(j json) RETURNS json[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT ARRAY(SELECT e FROM json_array_elements(j) WITH ORDINALITY AS t(e, n) ORDER BY n) $f$;

-- legacyStateUpdate.
CREATE FUNCTION public.openmates_rl_write(act text[], life json[]) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, public
AS $f$
    UPDATE public.chat_recovery_protocol_state
    SET active_legacy_tasks = to_json(act), legacy_in_flight = cardinality(act),
        legacy_task_lifecycle = array_to_json(life)
    WHERE id = 'chat-recovery';
$f$;

CREATE FUNCTION public.openmates_rl_cutover(epoch integer, paused boolean, in_flight integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT jsonb_build_object('protocol_epoch', epoch, 'sends_paused', paused, 'legacy_in_flight', in_flight) $f$;

-- pruneExpiredLegacyState.
CREATE FUNCTION public.openmates_rl_prune(act_in text[], life_in json[], now_ts timestamptz,
    OUT act text[], OUT life json[], OUT changed boolean,
    OUT running_n integer, OUT awaiting_n integer, OUT persisted_n integer)
LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    rec json;
    expired_running text[] := '{}';
BEGIN
    life := '{}';
    changed := false;
    running_n := 0; awaiting_n := 0; persisted_n := 0;
    FOREACH rec IN ARRAY life_in LOOP
        IF (rec ->> 'expires_at')::timestamptz <= now_ts THEN
            changed := true;
            IF rec ->> 'state' = 'RUNNING' THEN
                running_n := running_n + 1;
                expired_running := expired_running || (rec ->> 'task_identity');
            ELSIF rec ->> 'state' = 'AWAITING_PERSISTENCE' THEN
                awaiting_n := awaiting_n + 1;
            ELSIF rec ->> 'state' = 'PERSISTED' THEN
                persisted_n := persisted_n + 1;
            END IF;
        ELSE
            life := life || rec;
        END IF;
    END LOOP;
    act := ARRAY(SELECT a FROM unnest(act_in) WITH ORDINALITY AS u(a, n)
                 WHERE NOT a = ANY (expired_running) ORDER BY n);
END;
$f$;

CREATE FUNCTION public.openmates_rl_find(life json[], identity text) RETURNS json
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT e FROM unnest(life) WITH ORDINALITY AS t(e, n) WHERE e ->> 'task_identity' = identity ORDER BY n LIMIT 1 $f$;

CREATE FUNCTION public.openmates_rl_replace(life json[], identity text, replacement json) RETURNS json[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT ARRAY(SELECT CASE WHEN e ->> 'task_identity' = identity THEN replacement ELSE e END
                 FROM unnest(life) WITH ORDINALITY AS t(e, n) ORDER BY n)
$f$;

CREATE FUNCTION public.openmates_rl_without(life json[], identity text) RETURNS json[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT ARRAY(SELECT e FROM unnest(life) WITH ORDINALITY AS t(e, n) WHERE e ->> 'task_identity' <> identity ORDER BY n)
$f$;

-- A lifecycle record with the extension's key order: task_identity, state, expires_at,
-- admission, persistence_observed.
CREATE FUNCTION public.openmates_rl_record(rec json, st text, expires text, adm json, observed boolean) RETURNS json
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $f$
DECLARE
    a json := coalesce(adm, rec -> 'admission');
    o boolean := coalesce(observed, (rec ->> 'persistence_observed')::boolean);
    s text := coalesce(st, rec ->> 'state');
    x text := coalesce(expires, rec ->> 'expires_at');
BEGIN
    IF a IS NOT NULL AND o IS NOT NULL THEN
        RETURN json_build_object('task_identity', rec ->> 'task_identity', 'state', s, 'expires_at', x,
            'admission', a, 'persistence_observed', o);
    ELSIF a IS NOT NULL THEN
        RETURN json_build_object('task_identity', rec ->> 'task_identity', 'state', s, 'expires_at', x, 'admission', a);
    ELSIF o IS NOT NULL THEN
        RETURN json_build_object('task_identity', rec ->> 'task_identity', 'state', s, 'expires_at', x,
            'persistence_observed', o);
    END IF;
    RETURN json_build_object('task_identity', rec ->> 'task_identity', 'state', s, 'expires_at', x);
END;
$f$;

-- The admission object in the extension's key order.
CREATE FUNCTION public.openmates_rl_admission_json(inp jsonb, ids jsonb, commits jsonb, commitment text,
    celery text, claimed boolean) RETURNS json
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT json_build_object('actor_user_id', inp ->> 'actor_user_id', 'hashed_user_id', inp ->> 'hashed_user_id',
        'chat_id', inp ->> 'chat_id', 'first_message_id', inp ->> 'first_message_id',
        'hashed_team_id', inp ->> 'hashed_team_id', 'batch_message_ids', ids::json,
        'batch_member_commitments', commits::json, 'batch_commitment', commitment,
        'celery_task_id', celery, 'execution_claimed', claimed)
$f$;

-- legacyAdmissionInput: NULL when no admission field is supplied.
CREATE FUNCTION public.openmates_rl_admission_input(body jsonb, task_identity text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor uuid;
    owner text;
    chat uuid;
    first_id text;
    team text;
BEGIN
    IF NOT (body ? 'actor_user_id' OR body ? 'hashed_user_id' OR body ? 'chat_id'
            OR body ? 'first_message_id' OR body ? 'hashed_team_id') THEN
        RETURN NULL;
    END IF;
    IF NOT (body ? 'actor_user_id' AND body ? 'hashed_user_id' AND body ? 'chat_id' AND body ? 'first_message_id') THEN
        RAISE EXCEPTION 'invalid_legacy_admission' USING ERRCODE = 'OM400';
    END IF;
    actor := public.openmates_rj_uuid(body, 'actor_user_id', 'invalid_actor_id');
    owner := public.openmates_rj_hex(body, 'hashed_user_id', 'invalid_owner');
    chat := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id');
    first_id := public.openmates_rj_text(body, 'first_message_id', 'invalid_message_id', 255);
    IF NOT body ? 'hashed_team_id' OR jsonb_typeof(body -> 'hashed_team_id') = 'null' THEN
        team := NULL;
    ELSE
        team := public.openmates_rj_hex(body, 'hashed_team_id', 'invalid_team');
    END IF;
    IF owner <> public.openmates_prod_hash(actor::text)
       OR task_identity <> public.openmates_prod_hash(actor::text || ':' || chat::text || ':' || first_id) THEN
        RAISE EXCEPTION 'legacy_admission_identity_mismatch' USING ERRCODE = 'OM409';
    END IF;
    RETURN jsonb_build_object('actor_user_id', actor::text, 'hashed_user_id', owner, 'chat_id', chat::text,
        'first_message_id', first_id, 'hashed_team_id', team);
END;
$f$;

-- checkedLegacyAdmissionAuthority.
CREATE FUNCTION public.openmates_rl_authority(inp jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor_status text;
    actor_found boolean;
    chat public.chats%ROWTYPE;
BEGIN
    PERFORM public.openmates_rj_unfenced_account(inp ->> 'hashed_user_id');
    PERFORM public.openmates_prod_lock_chats((inp ->> 'chat_id')::uuid);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id::text = inp ->> 'chat_id') THEN
        RAISE EXCEPTION 'producer_chat_deleted' USING ERRCODE = 'OM409';
    END IF;
    SELECT u.status, true INTO actor_status, actor_found FROM public.directus_users AS u
    WHERE u.id::text = inp ->> 'actor_user_id';
    IF actor_found IS NOT TRUE OR actor_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'legacy_producer_actor_not_found' USING ERRCODE = 'OM404';
    END IF;
    chat := public.openmates_prod_output_chat((inp ->> 'chat_id')::uuid, inp ->> 'hashed_user_id');
    IF nullif(chat.hashed_team_id, '') IS DISTINCT FROM (inp ->> 'hashed_team_id') THEN
        RAISE EXCEPTION 'producer_team_scope_changed' USING ERRCODE = 'OM409';
    END IF;
END;
$f$;

-- legacyOrdinaryRowMatches.
CREATE FUNCTION public.openmates_rl_ordinary_matches(claim public.chat_recovery_legacy_batch_claims, inp jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
    SELECT claim.kind = 'ORDINARY'
        AND claim.actor_user_id::text = inp ->> 'actor_user_id'
        AND claim.hashed_user_id = inp ->> 'hashed_user_id'
        AND nullif(claim.hashed_team_id, '') IS NOT DISTINCT FROM (inp ->> 'hashed_team_id')
        AND claim.chat_id::text = inp ->> 'chat_id'
        AND claim.first_message_id = inp ->> 'first_message_id'
        AND claim.batch_message_ids IS NULL AND claim.batch_member_commitments IS NULL
        AND claim.batch_commitment IS NULL
$f$;

CREATE FUNCTION public.openmates_rl_unwrap(j json) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $f$
BEGIN
    IF j IS NULL THEN RETURN NULL; END IF;
    IF json_typeof(j) = 'string' THEN RETURN (j #>> '{}')::jsonb; END IF;
    RETURN j::jsonb;
EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'legacy_batch_state_corrupt' USING ERRCODE = 'OM500';
END;
$f$;

-- legacyBatchRowMatches.
CREATE FUNCTION public.openmates_rl_batch_matches(claim public.chat_recovery_legacy_batch_claims, adm jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    ids jsonb := public.openmates_rl_unwrap(claim.batch_message_ids);
    commits jsonb := public.openmates_rl_unwrap(claim.batch_member_commitments);
BEGIN
    RETURN coalesce(claim.kind = 'BATCH' AND claim.id::text = adm ->> 'celery_task_id'
        AND claim.actor_user_id::text = adm ->> 'actor_user_id'
        AND claim.hashed_user_id = adm ->> 'hashed_user_id'
        AND nullif(claim.hashed_team_id, '') IS NOT DISTINCT FROM (adm ->> 'hashed_team_id')
        AND claim.chat_id::text = adm ->> 'chat_id'
        AND claim.first_message_id = adm ->> 'first_message_id'
        AND claim.batch_commitment IS NOT DISTINCT FROM (adm ->> 'batch_commitment')
        AND ids = adm -> 'batch_message_ids' AND commits = adm -> 'batch_member_commitments', false);
END;
$f$;

CREATE FUNCTION public.openmates_rl_assistant_exists(message_key text, chat text, owner text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $f$
    SELECT EXISTS (SELECT 1 FROM public.messages WHERE client_message_id = message_key
                   AND chat_id::text = chat AND hashed_user_id = owner AND role = 'assistant')
$f$;

-- legacyDispatchInput: admission fields plus broker task and dispatch binding.
CREATE FUNCTION public.openmates_rl_dispatch_input(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_hex(body, 'task_identity', 'invalid_task_identity');
    inp jsonb := public.openmates_rl_admission_input(body, identity);
BEGIN
    IF inp IS NULL THEN RAISE EXCEPTION 'invalid_legacy_admission' USING ERRCODE = 'OM400'; END IF;
    RETURN inp || jsonb_build_object('task_identity', identity,
        'broker_task_id', public.openmates_rj_text(body, 'broker_task_id', 'invalid_broker_task_id', 255),
        'dispatch_binding', public.openmates_rj_hex(body, 'dispatch_binding', 'invalid_dispatch_binding'));
END;
$f$;

-- legacyBatchInput: admission fields, task identity and the full batch admission object.
CREATE FUNCTION public.openmates_rl_batch_input(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_hex(body, 'task_identity', 'invalid_task_identity');
    inp jsonb := public.openmates_rl_admission_input(body, identity);
    member jsonb;
    message_id text;
    ids text[] := '{}';
    commits text[] := '{}';
    adm jsonb;
BEGIN
    IF inp IS NULL THEN RAISE EXCEPTION 'invalid_legacy_batch' USING ERRCODE = 'OM400'; END IF;
    IF jsonb_typeof(body -> 'members') IS DISTINCT FROM 'array'
       OR jsonb_array_length(body -> 'members') < 1 OR jsonb_array_length(body -> 'members') > 20 THEN
        RAISE EXCEPTION 'invalid_legacy_batch' USING ERRCODE = 'OM400';
    END IF;
    FOR member IN SELECT e.value FROM jsonb_array_elements(body -> 'members') WITH ORDINALITY AS e(value, n) ORDER BY e.n LOOP
        IF jsonb_typeof(member) IS DISTINCT FROM 'object'
           OR ARRAY(SELECT k FROM jsonb_object_keys(member) AS k ORDER BY k COLLATE "C")
              <> ARRAY['chat_id', 'hashed_user_id', 'message_id', 'payload_commitment'] THEN
            RAISE EXCEPTION 'invalid_legacy_batch' USING ERRCODE = 'OM400';
        END IF;
        message_id := public.openmates_rj_text(member, 'message_id', 'invalid_message_id', 255);
        IF public.openmates_rj_uuid(member, 'chat_id', 'invalid_chat_id')::text <> inp ->> 'chat_id' THEN
            RAISE EXCEPTION 'legacy_batch_scope_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF public.openmates_rj_hex(member, 'hashed_user_id', 'invalid_owner') <> inp ->> 'hashed_user_id' THEN
            RAISE EXCEPTION 'legacy_batch_scope_mismatch' USING ERRCODE = 'OM409';
        END IF;
        ids := ids || message_id;
        commits := commits || public.openmates_rj_hex(member, 'payload_commitment', 'invalid_payload_commitment');
    END LOOP;
    IF ids[1] <> inp ->> 'first_message_id' OR (SELECT count(DISTINCT i) FROM unnest(ids) AS i) <> cardinality(ids) THEN
        RAISE EXCEPTION 'legacy_batch_member_mismatch' USING ERRCODE = 'OM409';
    END IF;
    inp := inp || jsonb_build_object('task_identity', identity, 'batch_message_ids', to_jsonb(ids),
        'batch_member_commitments', to_jsonb(commits),
        'batch_commitment', public.openmates_rj_hex(body, 'batch_commitment', 'invalid_batch_commitment'),
        'celery_task_id', public.openmates_rj_uuid(body, 'celery_task_id', 'invalid_task_id')::text);
    adm := public.openmates_rl_admission_json(inp, inp -> 'batch_message_ids', inp -> 'batch_member_commitments',
        inp ->> 'batch_commitment', inp ->> 'celery_task_id', false)::jsonb;
    IF NOT public.openmates_rc_valid_admission(adm) THEN
        RAISE EXCEPTION 'invalid_legacy_batch' USING ERRCODE = 'OM400';
    END IF;
    RETURN inp;
END;
$f$;

-- cleanupExpired.
CREATE FUNCTION public.openmates_rl_cleanup(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    alerts boolean := false;
    st public.chat_recovery_protocol_state%ROWTYPE;
    pr record;
    act text[];
    life json[];
    prepared_ids uuid[];
    malformed_ids uuid[];
    enqueued_ids uuid[];
    running_ids uuid[];
    sealed_ids uuid[];
    producer_ids uuid[];
    timeout_ids uuid[];
    abandoned_ids uuid[];
    expiring uuid[];
    protected uuid[];
    abandoned_n integer := 0;
    enqueued_n integer := 0;
    timeout_n integer := 0;
    n_meta integer;
    n_meta_tomb integer;
    n_tomb integer;
    n_outbox integer;
    candidates jsonb;
BEGIN
    IF body ? 'failure_alerts_enabled' AND jsonb_typeof(body -> 'failure_alerts_enabled') <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    alerts := (body -> 'failure_alerts_enabled') = 'true'::jsonb;
    st := public.openmates_rc_state(true);
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    SELECT * INTO pr FROM public.openmates_rl_prune(act, life, now_ts);
    IF pr.changed THEN PERFORM public.openmates_rl_write(pr.act, pr.life); END IF;
    SELECT coalesce(array_agg(x.id) FILTER (WHERE x.state = 'PREPARED'), '{}'),
           coalesce(array_agg(x.id) FILTER (WHERE x.state = 'ENQUEUED' AND coalesce(x.inference_task_id::text, '') = ''), '{}'),
           coalesce(array_agg(x.id) FILTER (WHERE x.state = 'ENQUEUED' AND coalesce(x.inference_task_id::text, '') <> ''), '{}'),
           coalesce(array_agg(x.id) FILTER (WHERE x.state = 'RUNNING'), '{}')
    INTO prepared_ids, malformed_ids, enqueued_ids, running_ids
    FROM (SELECT p.id, p.state, p.inference_task_id FROM public.chat_turn_preflights AS p
          WHERE p.state IN ('PREPARED', 'ENQUEUED', 'RUNNING') AND p.expires_at <= now_ts FOR UPDATE) AS x;
    SELECT coalesce(array_agg(j.preflight_id), '{}') INTO sealed_ids
    FROM public.chat_completion_recovery_jobs AS j WHERE j.preflight_id = ANY (running_ids);
    SELECT coalesce(array_agg(o.preflight_id), '{}') INTO producer_ids
    FROM public.chat_recovery_output_producers AS o WHERE o.preflight_id = ANY (running_ids) AND o.state = 'PENDING';
    timeout_ids := ARRAY(SELECT r FROM unnest(running_ids) AS r WHERE NOT r = ANY (sealed_ids || producer_ids));
    abandoned_ids := prepared_ids || malformed_ids;
    IF cardinality(abandoned_ids) > 0 THEN
        UPDATE public.chat_turn_preflights SET state = 'ABANDONED' WHERE id = ANY (abandoned_ids);
        GET DIAGNOSTICS abandoned_n = ROW_COUNT;
    END IF;
    IF cardinality(enqueued_ids) > 0 THEN
        UPDATE public.chat_turn_preflights SET state = 'FAILED', failed_at = now_ts,
            failure_category = 'claim_expired', failure_alert_pending_at = now_ts WHERE id = ANY (enqueued_ids);
        GET DIAGNOSTICS enqueued_n = ROW_COUNT;
    END IF;
    IF cardinality(timeout_ids) > 0 THEN
        UPDATE public.chat_turn_preflights SET state = 'FAILED', failed_at = now_ts,
            failure_category = 'worker_timeout', failure_alert_pending_at = now_ts WHERE id = ANY (timeout_ids);
        GET DIAGNOSTICS timeout_n = ROW_COUNT;
    END IF;
    IF cardinality(abandoned_ids) > 0 THEN
        DELETE FROM public.chat_inference_outbox WHERE preflight_id = ANY (abandoned_ids) AND state = 'PENDING';
    END IF;
    IF cardinality(enqueued_ids) > 0 THEN
        UPDATE public.chat_inference_outbox SET state = 'FAILED', last_error_category = 'claim_expired'
        WHERE preflight_id = ANY (enqueued_ids);
    END IF;
    IF cardinality(timeout_ids) > 0 THEN
        UPDATE public.chat_inference_outbox SET state = 'FAILED', last_error_category = 'worker_timeout'
        WHERE preflight_id = ANY (timeout_ids);
    END IF;
    SELECT coalesce(array_agg(j.preflight_id), '{}') INTO expiring FROM public.chat_completion_recovery_jobs AS j
    WHERE j.state IN ('AVAILABLE', 'LEASED') AND j.expires_at <= now_ts;
    IF cardinality(expiring) > 0 THEN
        SELECT coalesce(array_agg(o.preflight_id), '{}') INTO protected FROM public.chat_recovery_output_producers AS o
        WHERE o.preflight_id = ANY (expiring) AND o.state = 'PENDING';
        UPDATE public.chat_turn_preflights SET state = 'ABANDONED'
        WHERE id = ANY (expiring) AND NOT id = ANY (protected) AND state = 'RUNNING';
    END IF;
    IF alerts THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object('preflight_id', c.id, 'inference_task_id', c.inference_task_id,
            'chat_id', c.chat_id, 'user_message_id', c.user_message_id, 'failure_category', c.failure_category)
            ORDER BY c.failed_at, c.id), '[]'::jsonb)
        INTO candidates
        FROM (SELECT p.* FROM public.chat_turn_preflights AS p
              WHERE p.state = 'FAILED'
                AND p.failure_category NOT IN ('harmful_content', 'harmful_or_illegal_detected', 'insufficient_credits',
                    'insufficient_team_credits', 'misuse_detected', 'policy_rejection', 'user_cancelled')
                AND p.failure_alert_pending_at IS NOT NULL AND p.failure_alert_queued_at IS NULL
                AND p.deletion_invalidated_at IS NULL AND p.inference_task_id IS NOT NULL
              ORDER BY p.failed_at ASC, p.id ASC LIMIT 100) AS c;
    ELSE
        candidates := '[]'::jsonb;
    END IF;
    DELETE FROM public.chat_metadata_recovery_jobs WHERE state = 'AVAILABLE' AND expires_at <= now_ts;
    GET DIAGNOSTICS n_meta = ROW_COUNT;
    DELETE FROM public.chat_metadata_recovery_jobs
    WHERE state IN ('TERMINAL', 'SUPERSEDED') AND tombstone_expires_at <= now_ts;
    GET DIAGNOSTICS n_meta_tomb = ROW_COUNT;
    DELETE FROM public.chat_completion_recovery_jobs WHERE state = 'TERMINAL' AND tombstone_expires_at <= now_ts;
    GET DIAGNOSTICS n_tomb = ROW_COUNT;
    DELETE FROM public.chat_inference_outbox
    WHERE state IN ('DISPATCHED', 'FAILED') AND created_at <= now_ts - interval '24 hours';
    GET DIAGNOSTICS n_outbox = ROW_COUNT;
    RETURN jsonb_build_object('expired_metadata_jobs', n_meta, 'expired_metadata_tombstones', n_meta_tomb,
        'expired_jobs', 0, 'expired_tombstones', n_tomb, 'abandoned_preflights', abandoned_n,
        'failed_inferences', enqueued_n + timeout_n, 'failure_alert_candidates', candidates,
        'expired_outbox', n_outbox, 'expired_legacy_running', pr.running_n,
        'expired_legacy_awaiting_persistence', pr.awaiting_n, 'expired_legacy_persisted', pr.persisted_n);
END;
$f$;

-- acknowledgeFailureAlert.
CREATE FUNCTION public.openmates_rl_ack_alert(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    preflight_key uuid := public.openmates_rj_uuid(body, 'preflight_id', 'invalid_preflight_id');
    task_key uuid := public.openmates_rj_uuid(body, 'inference_task_id', 'invalid_task_id');
    category text := public.openmates_rj_text(body, 'failure_category', 'invalid_failure_category', 64);
    row public.chat_turn_preflights%ROWTYPE;
    updated integer;
BEGIN
    IF category !~ '^[a-z0-9][a-z0-9_:-]*$' THEN
        RAISE EXCEPTION 'invalid_failure_category' USING ERRCODE = 'OM400';
    END IF;
    IF category IN ('harmful_content', 'harmful_or_illegal_detected', 'insufficient_credits',
                    'insufficient_team_credits', 'misuse_detected', 'policy_rejection', 'user_cancelled') THEN
        RAISE EXCEPTION 'failure_alert_state_mismatch' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO row FROM public.chat_turn_preflights WHERE id = preflight_key FOR UPDATE;
    IF NOT FOUND OR row.inference_task_id IS DISTINCT FROM task_key THEN
        RAISE EXCEPTION 'failure_alert_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF row.state <> 'FAILED' OR row.failure_category IS DISTINCT FROM category
       OR row.failure_alert_pending_at IS NULL OR row.deletion_invalidated_at IS NOT NULL THEN
        RAISE EXCEPTION 'failure_alert_state_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF row.failure_alert_queued_at IS NOT NULL THEN
        RETURN jsonb_build_object('preflight_id', preflight_key, 'acknowledged', false, 'idempotent', true);
    END IF;
    UPDATE public.chat_turn_preflights SET failure_alert_queued_at = now_ts
    WHERE id = preflight_key AND inference_task_id = task_key AND state = 'FAILED'
      AND failure_category = category AND failure_alert_queued_at IS NULL;
    GET DIAGNOSTICS updated = ROW_COUNT;
    IF updated <> 1 THEN
        RAISE EXCEPTION 'failure_alert_ack_conflict' USING ERRCODE = 'OM409';
    END IF;
    RETURN jsonb_build_object('preflight_id', preflight_key, 'acknowledged', true, 'idempotent', false);
END;
$f$;

-- admitLegacyInference.
CREATE FUNCTION public.openmates_rl_admit(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_text(body, 'task_identity', 'invalid_task_identity', 255);
    server_trigger boolean := starts_with(identity, 'server-trigger:');
    inp jsonb;
    adm_json json;
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    found_claim boolean;
    pr record;
    act text[];
    life json[];
    existing json;
BEGIN
    inp := public.openmates_rl_admission_input(body, identity);
    IF inp IS NOT NULL THEN
        adm_json := public.openmates_rl_admission_json(inp, NULL, NULL, NULL, NULL, false);
        PERFORM public.openmates_rl_authority(inp);
    END IF;
    st := public.openmates_rc_state(true);
    IF st.protocol_epoch <> 0 AND NOT server_trigger THEN
        RAISE EXCEPTION 'client_update_required' USING ERRCODE = 'OM426';
    END IF;
    IF st.sends_paused AND NOT server_trigger THEN
        RAISE EXCEPTION 'inference_temporarily_paused' USING ERRCODE = 'OM503';
    END IF;
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    found_claim := FOUND;
    IF found_claim AND (inp IS NULL OR NOT public.openmates_rl_ordinary_matches(claim, inp)) THEN
        RAISE EXCEPTION 'legacy_task_identity_reserved' USING ERRCODE = 'OM409';
    END IF;
    IF found_claim AND claim.state <> 'PREPARED' THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('admitted', false, 'idempotent', true, 'state', claim.state,
                                  'admission_recorded', true);
    END IF;
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    SELECT * INTO pr FROM public.openmates_rl_prune(act, life, now_ts);
    IF pr.changed THEN
        PERFORM public.openmates_rl_write(pr.act, pr.life);
        act := pr.act;
        life := pr.life;
    END IF;
    existing := public.openmates_rl_find(life, identity);
    IF existing IS NOT NULL THEN
        IF coalesce((existing::jsonb) -> 'admission', 'null'::jsonb)
           IS DISTINCT FROM coalesce(adm_json::jsonb, 'null'::jsonb) THEN
            RAISE EXCEPTION 'legacy_admission_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, cardinality(act))
            || jsonb_build_object('admitted', false, 'idempotent', true, 'state', existing ->> 'state')
            || CASE WHEN inp IS NOT NULL THEN jsonb_build_object('admission_recorded', true) ELSE '{}'::jsonb END;
    END IF;
    IF inp IS NOT NULL AND NOT found_claim THEN
        INSERT INTO public.chat_recovery_legacy_batch_claims
            (id, task_identity, kind, broker_task_id, dispatch_binding, actor_user_id, hashed_user_id,
             hashed_team_id, chat_id, first_message_id, batch_message_ids, batch_member_commitments,
             batch_commitment, state, worker_completed, persistence_observed, created_at)
        VALUES (gen_random_uuid(), identity, 'ORDINARY', NULL, NULL, (inp ->> 'actor_user_id')::uuid,
                inp ->> 'hashed_user_id', inp ->> 'hashed_team_id', (inp ->> 'chat_id')::uuid,
                inp ->> 'first_message_id', NULL, NULL, NULL, 'PREPARED', false, false, now_ts);
    END IF;
    act := act || identity;
    IF inp IS NOT NULL THEN
        life := life || json_build_object('task_identity', identity, 'state', 'RUNNING',
            'expires_at', public.openmates_rj_ms(now_ts + interval '15 minutes'), 'admission', adm_json);
    ELSE
        life := life || json_build_object('task_identity', identity, 'state', 'RUNNING',
            'expires_at', public.openmates_rj_ms(now_ts + interval '15 minutes'));
    END IF;
    PERFORM public.openmates_rl_write(act, life);
    RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, cardinality(act))
        || jsonb_build_object('admitted', true, 'idempotent', false, 'state', 'RUNNING')
        || CASE WHEN inp IS NOT NULL THEN jsonb_build_object('admission_recorded', true) ELSE '{}'::jsonb END;
END;
$f$;

-- bindOrdinaryLegacyDispatch and claimLegacyInferenceStart (start = true).
CREATE FUNCTION public.openmates_rl_dispatch(body jsonb, now_ts timestamptz, start boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    d jsonb := public.openmates_rl_dispatch_input(body);
    identity text := d ->> 'task_identity';
    adm jsonb := public.openmates_rl_admission_json(d, NULL, NULL, NULL, NULL, false)::jsonb;
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    record json;
BEGIN
    PERFORM public.openmates_rl_authority(d);
    st := public.openmates_rc_state(true);
    IF st.protocol_epoch <> 0 OR st.sends_paused THEN
        RAISE EXCEPTION 'legacy_admission_closed' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'legacy_admission_not_running' USING ERRCODE = 'OM409';
    END IF;
    IF NOT public.openmates_rl_ordinary_matches(claim, d) THEN
        RAISE EXCEPTION 'legacy_admission_not_running' USING ERRCODE = 'OM409';
    END IF;
    IF start THEN
        IF coalesce(claim.broker_task_id, '') = '' OR claim.broker_task_id <> d ->> 'broker_task_id'
           OR claim.dispatch_binding IS DISTINCT FROM (d ->> 'dispatch_binding') THEN
            RAISE EXCEPTION 'legacy_dispatch_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF claim.state <> 'PREPARED' THEN
            RETURN jsonb_build_object('authorized', false, 'claimed', false, 'task_identity', identity,
                                      'status', claim.state);
        END IF;
    ELSE
        IF coalesce(claim.broker_task_id, '') <> ''
           AND (claim.broker_task_id <> d ->> 'broker_task_id'
                OR claim.dispatch_binding IS DISTINCT FROM (d ->> 'dispatch_binding')) THEN
            RAISE EXCEPTION 'legacy_dispatch_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF claim.state <> 'PREPARED' THEN
            RETURN jsonb_build_object('bound', true, 'idempotent', true, 'enqueue_allowed', false,
                                      'task_identity', identity, 'status', claim.state);
        END IF;
    END IF;
    record := public.openmates_rl_find(public.openmates_rl_elems(st.legacy_task_lifecycle), identity);
    IF record IS NULL OR record ->> 'state' <> 'RUNNING'
       OR NOT identity = ANY (public.openmates_rl_texts(st.active_legacy_tasks))
       OR (record::jsonb) -> 'admission' IS DISTINCT FROM adm
       OR (record ->> 'expires_at')::timestamptz <= now_ts THEN
        RAISE EXCEPTION 'legacy_admission_not_running' USING ERRCODE = 'OM409';
    END IF;
    IF public.openmates_rl_assistant_exists(d ->> 'broker_task_id', d ->> 'chat_id', d ->> 'hashed_user_id') THEN
        IF start THEN
            RETURN jsonb_build_object('authorized', false, 'claimed', false, 'task_identity', identity,
                                      'status', 'CANONICAL_PRESENT');
        END IF;
        RETURN jsonb_build_object('bound', false, 'idempotent', true, 'enqueue_allowed', false,
                                  'task_identity', identity, 'status', 'CANONICAL_PRESENT');
    END IF;
    IF start THEN
        UPDATE public.chat_recovery_legacy_batch_claims SET state = 'CLAIMED', claimed_at = now_ts
        WHERE task_identity = identity AND state = 'PREPARED';
        RETURN jsonb_build_object('authorized', true, 'claimed', true, 'task_identity', identity, 'status', 'RUNNING');
    END IF;
    IF coalesce(claim.broker_task_id, '') = '' THEN
        UPDATE public.chat_recovery_legacy_batch_claims
        SET broker_task_id = d ->> 'broker_task_id', dispatch_binding = d ->> 'dispatch_binding'
        WHERE task_identity = identity AND state = 'PREPARED';
    END IF;
    RETURN jsonb_build_object('bound', true, 'idempotent', coalesce(claim.broker_task_id, '') <> '',
                              'enqueue_allowed', true, 'task_identity', identity, 'status', 'PREPARED');
END;
$f$;

-- prepareLegacyBatch.
CREATE FUNCTION public.openmates_rl_prepare_batch(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    inp jsonb := public.openmates_rl_batch_input(body);
    identity text := inp ->> 'task_identity';
    adm_json json := public.openmates_rl_admission_json(inp, inp -> 'batch_message_ids',
        inp -> 'batch_member_commitments', inp ->> 'batch_commitment', inp ->> 'celery_task_id', false);
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    found_claim boolean;
    pr record;
    act text[];
    life json[];
    existing json;
BEGIN
    PERFORM public.openmates_rl_authority(inp);
    st := public.openmates_rc_state(true);
    IF st.protocol_epoch <> 0 THEN
        RAISE EXCEPTION 'client_update_required' USING ERRCODE = 'OM426';
    END IF;
    IF st.sends_paused THEN
        RAISE EXCEPTION 'inference_temporarily_paused' USING ERRCODE = 'OM503';
    END IF;
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    SELECT * INTO pr FROM public.openmates_rl_prune(act, life, now_ts);
    IF pr.changed THEN
        PERFORM public.openmates_rl_write(pr.act, pr.life);
        act := pr.act;
        life := pr.life;
    END IF;
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    found_claim := FOUND;
    IF found_claim AND NOT public.openmates_rl_batch_matches(claim, adm_json::jsonb) THEN
        RAISE EXCEPTION 'legacy_batch_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF found_claim AND claim.state = 'INVALIDATED' THEN
        RAISE EXCEPTION 'legacy_batch_invalidated' USING ERRCODE = 'OM409';
    END IF;
    IF found_claim AND claim.state IN ('CLAIMED', 'COMPLETED') THEN
        RETURN jsonb_build_object('task_identity', identity, 'status', claim.state,
                                  'execution_claimed', true, 'idempotent', true);
    END IF;
    existing := public.openmates_rl_find(life, identity);
    IF existing IS NOT NULL THEN
        IF (existing -> 'admission') IS NULL
           OR ((existing::jsonb) -> 'admission') || '{"execution_claimed": false}'::jsonb
              IS DISTINCT FROM adm_json::jsonb THEN
            RAISE EXCEPTION 'legacy_batch_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF ((existing::jsonb) -> 'admission' -> 'execution_claimed') = 'true'::jsonb THEN
            RAISE EXCEPTION 'legacy_batch_state_corrupt' USING ERRCODE = 'OM500';
        END IF;
        RETURN jsonb_build_object('task_identity', identity, 'status', 'PREPARED',
                                  'execution_claimed', false, 'idempotent', true);
    END IF;
    IF NOT found_claim THEN
        INSERT INTO public.chat_recovery_legacy_batch_claims
            (id, task_identity, kind, broker_task_id, dispatch_binding, actor_user_id, hashed_user_id,
             hashed_team_id, chat_id, first_message_id, batch_message_ids, batch_member_commitments,
             batch_commitment, state, worker_completed, persistence_observed, created_at)
        VALUES ((inp ->> 'celery_task_id')::uuid, identity, 'BATCH', inp ->> 'celery_task_id', NULL,
                (inp ->> 'actor_user_id')::uuid, inp ->> 'hashed_user_id', inp ->> 'hashed_team_id',
                (inp ->> 'chat_id')::uuid, inp ->> 'first_message_id',
                (inp -> 'batch_message_ids')::json, (inp -> 'batch_member_commitments')::json,
                inp ->> 'batch_commitment', 'PREPARED', false, false, now_ts);
    END IF;
    act := act || identity;
    life := life || json_build_object('task_identity', identity, 'state', 'RUNNING',
        'expires_at', public.openmates_rj_ms(now_ts + interval '15 minutes'), 'admission', adm_json);
    PERFORM public.openmates_rl_write(act, life);
    RETURN jsonb_build_object('task_identity', identity, 'status', 'PREPARED', 'execution_claimed', false,
                              'idempotent', found_claim);
END;
$f$;

-- claimLegacyBatch.
CREATE FUNCTION public.openmates_rl_claim_batch(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    inp jsonb := public.openmates_rl_batch_input(body);
    identity text := inp ->> 'task_identity';
    adm_json json := public.openmates_rl_admission_json(inp, inp -> 'batch_message_ids',
        inp -> 'batch_member_commitments', inp ->> 'batch_commitment', inp ->> 'celery_task_id', false);
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    act text[];
    life json[];
    record json;
BEGIN
    PERFORM public.openmates_rl_authority(inp);
    st := public.openmates_rc_state(true);
    IF st.protocol_epoch <> 0 THEN
        RAISE EXCEPTION 'legacy_batch_epoch_changed' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    IF NOT FOUND OR NOT public.openmates_rl_batch_matches(claim, adm_json::jsonb) THEN
        RAISE EXCEPTION 'legacy_batch_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF claim.state = 'INVALIDATED' THEN
        RAISE EXCEPTION 'legacy_batch_invalidated' USING ERRCODE = 'OM409';
    END IF;
    IF claim.state <> 'PREPARED' THEN
        RETURN jsonb_build_object('task_identity', identity, 'status', claim.state, 'claimed', false);
    END IF;
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    record := public.openmates_rl_find(life, identity);
    IF record IS NULL OR (record -> 'admission') IS NULL OR record ->> 'state' <> 'RUNNING'
       OR ((record::jsonb) -> 'admission') || '{"execution_claimed": false}'::jsonb
          IS DISTINCT FROM adm_json::jsonb THEN
        RAISE EXCEPTION 'legacy_batch_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF ((record::jsonb) -> 'admission' -> 'execution_claimed') = 'true'::jsonb THEN
        RAISE EXCEPTION 'legacy_batch_state_corrupt' USING ERRCODE = 'OM500';
    END IF;
    IF (record ->> 'expires_at')::timestamptz <= now_ts OR NOT identity = ANY (act) THEN
        RAISE EXCEPTION 'legacy_batch_expired' USING ERRCODE = 'OM410';
    END IF;
    IF public.openmates_rl_assistant_exists(inp ->> 'celery_task_id', inp ->> 'chat_id', inp ->> 'hashed_user_id') THEN
        RETURN jsonb_build_object('task_identity', identity, 'status', 'CANONICAL_PRESENT', 'claimed', false);
    END IF;
    PERFORM public.openmates_rl_write(act, public.openmates_rl_replace(life, identity,
        public.openmates_rl_record(record, NULL, NULL, public.openmates_rl_admission_json(inp,
            inp -> 'batch_message_ids', inp -> 'batch_member_commitments', inp ->> 'batch_commitment',
            inp ->> 'celery_task_id', true), NULL)));
    UPDATE public.chat_recovery_legacy_batch_claims SET state = 'CLAIMED', claimed_at = now_ts
    WHERE task_identity = identity AND state = 'PREPARED';
    RETURN jsonb_build_object('task_identity', identity, 'status', 'RUNNING', 'claimed', true);
END;
$f$;

-- markLegacyInferenceCompleted.
CREATE FUNCTION public.openmates_rl_complete(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_text(body, 'task_identity', 'invalid_task_identity', 255);
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    act text[];
    life json[];
    record json;
    new_state text;
BEGIN
    st := public.openmates_rc_state(true);
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    IF FOUND AND claim.state = 'CLAIMED' AND NOT claim.worker_completed THEN
        IF claim.persistence_observed THEN
            UPDATE public.chat_recovery_legacy_batch_claims
            SET worker_completed = true, state = 'COMPLETED', completed_at = now_ts WHERE task_identity = identity;
        ELSE
            UPDATE public.chat_recovery_legacy_batch_claims SET worker_completed = true
            WHERE task_identity = identity;
        END IF;
    END IF;
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    record := public.openmates_rl_find(life, identity);
    IF record IS NULL THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('completed', false, 'idempotent', true, 'state', NULL);
    END IF;
    IF record ->> 'state' <> 'RUNNING' THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('completed', false, 'idempotent', true, 'state', record ->> 'state');
    END IF;
    new_state := CASE WHEN (record ->> 'persistence_observed')::boolean IS TRUE
                      THEN 'PERSISTED' ELSE 'AWAITING_PERSISTENCE' END;
    act := ARRAY(SELECT a FROM unnest(act) WITH ORDINALITY AS u(a, n) WHERE a <> identity ORDER BY n);
    PERFORM public.openmates_rl_write(act, public.openmates_rl_replace(life, identity,
        public.openmates_rl_record(record, new_state, public.openmates_rj_ms(now_ts + interval '24 hours'),
                                   NULL, NULL)));
    RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, cardinality(act))
        || jsonb_build_object('completed', true, 'idempotent', false, 'state', new_state);
END;
$f$;

-- acknowledgeLegacyPersistence.
CREATE FUNCTION public.openmates_rl_ack_persistence(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    supplied text := public.openmates_rj_text(body, 'task_identity', 'invalid_task_identity', 255);
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    found_claim boolean;
    identity text;
    chat uuid;
    owner text;
    assistant text;
    expected text;
    encrypted text;
    message_found boolean;
    life json[];
    record json;
    new_state text;
    receipt jsonb;
BEGIN
    st := public.openmates_rc_state(true);
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE broker_task_id = supplied
    ORDER BY id LIMIT 1 FOR UPDATE;
    found_claim := FOUND;
    IF NOT found_claim THEN
        SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = supplied
        LIMIT 1 FOR UPDATE;
        found_claim := FOUND;
    END IF;
    identity := CASE WHEN found_claim THEN claim.task_identity ELSE supplied END;
    receipt := CASE WHEN found_claim THEN jsonb_build_object('output_receipt_verified', true) ELSE '{}'::jsonb END;
    IF found_claim THEN
        IF claim.state = 'INVALIDATED' THEN
            RAISE EXCEPTION 'legacy_task_invalidated' USING ERRCODE = 'OM409';
        END IF;
        IF NOT (body ? 'chat_id' AND body ? 'hashed_user_id' AND body ? 'assistant_message_id'
                AND body ? 'ciphertext_digest') THEN
            RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
                || jsonb_build_object('acknowledged', false, 'idempotent', true, 'state', claim.state,
                                      'output_receipt_required', true);
        END IF;
        chat := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id');
        owner := public.openmates_rj_hex(body, 'hashed_user_id', 'invalid_owner');
        assistant := public.openmates_rj_text(body, 'assistant_message_id', 'invalid_message_id', 255);
        expected := public.openmates_rj_hex(body, 'ciphertext_digest', 'invalid_ciphertext_digest');
        IF chat <> claim.chat_id OR owner <> claim.hashed_user_id
           OR assistant IS DISTINCT FROM claim.broker_task_id OR supplied IS DISTINCT FROM claim.broker_task_id THEN
            RAISE EXCEPTION 'legacy_output_receipt_mismatch' USING ERRCODE = 'OM409';
        END IF;
        SELECT m.encrypted_content, true INTO encrypted, message_found FROM public.messages AS m
        WHERE m.client_message_id = assistant AND m.chat_id::text = chat::text AND m.hashed_user_id = owner
          AND m.role = 'assistant' LIMIT 1 FOR SHARE;
        IF message_found IS NOT TRUE OR encrypted IS NULL OR public.openmates_prod_hash(encrypted) <> expected THEN
            RAISE EXCEPTION 'legacy_output_receipt_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF claim.state = 'PREPARED' THEN
            RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
                || jsonb_build_object('acknowledged', false, 'idempotent', true, 'state', 'PREPARED',
                                      'output_receipt_required', true);
        END IF;
    END IF;
    IF found_claim AND claim.state = 'CLAIMED' AND NOT claim.persistence_observed THEN
        IF claim.worker_completed THEN
            UPDATE public.chat_recovery_legacy_batch_claims
            SET persistence_observed = true, state = 'COMPLETED', completed_at = now_ts WHERE task_identity = identity;
        ELSE
            UPDATE public.chat_recovery_legacy_batch_claims SET persistence_observed = true
            WHERE task_identity = identity;
        END IF;
    END IF;
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    record := public.openmates_rl_find(life, identity);
    IF record IS NULL THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('acknowledged', found_claim, 'idempotent', true, 'state', NULL) || receipt;
    END IF;
    IF record ->> 'state' = 'PERSISTED' THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('acknowledged', found_claim, 'idempotent', true, 'state', record ->> 'state')
            || receipt;
    END IF;
    new_state := CASE WHEN record ->> 'state' = 'AWAITING_PERSISTENCE' THEN 'PERSISTED' ELSE 'RUNNING' END;
    PERFORM public.openmates_rl_write(public.openmates_rl_texts(st.active_legacy_tasks),
        public.openmates_rl_replace(life, identity, public.openmates_rl_record(record, new_state, NULL, NULL, true)));
    RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
        || jsonb_build_object('acknowledged', true, 'idempotent', false, 'state', new_state) || receipt;
END;
$f$;

-- authorizeLegacyCompletion.
CREATE FUNCTION public.openmates_rl_authorize(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_text(body, 'task_identity', 'invalid_task_identity', 255);
    st public.chat_recovery_protocol_state%ROWTYPE;
    record json;
BEGIN
    st := public.openmates_rc_state(true);
    record := public.openmates_rl_find(public.openmates_rl_elems(st.legacy_task_lifecycle), identity);
    IF record IS NULL THEN
        RAISE EXCEPTION 'legacy_completion_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF (record ->> 'expires_at')::timestamptz <= now_ts THEN
        RAISE EXCEPTION 'legacy_completion_expired' USING ERRCODE = 'OM410';
    END IF;
    IF record ->> 'state' = 'RUNNING' THEN
        RAISE EXCEPTION 'legacy_completion_not_ready' USING ERRCODE = 'OM409';
    END IF;
    RETURN jsonb_build_object('authorized', true, 'task_identity', identity, 'state', record ->> 'state');
END;
$f$;

-- releaseLegacyInference.
CREATE FUNCTION public.openmates_rl_release(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    identity text := public.openmates_rj_text(body, 'task_identity', 'invalid_task_identity', 255);
    st public.chat_recovery_protocol_state%ROWTYPE;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    found_claim boolean;
    act text[];
    life json[];
    record json;
BEGIN
    st := public.openmates_rc_state(true);
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    record := public.openmates_rl_find(life, identity);
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE task_identity = identity FOR UPDATE;
    found_claim := FOUND;
    IF (found_claim AND claim.state IN ('CLAIMED', 'COMPLETED'))
       OR (NOT found_claim AND ((record -> 'admission' ->> 'execution_claimed')::boolean) IS TRUE) THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('released', false, 'held', true, 'idempotent', true);
    END IF;
    UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE legacy_task_identity = identity AND state IN ('PENDING', 'RUNNING');
    IF NOT identity = ANY (act) AND record IS NULL THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('released', false, 'idempotent', true);
    END IF;
    act := ARRAY(SELECT a FROM unnest(act) WITH ORDINALITY AS u(a, n) WHERE a <> identity ORDER BY n);
    PERFORM public.openmates_rl_write(act, public.openmates_rl_without(life, identity));
    RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, cardinality(act))
        || jsonb_build_object('released', true, 'idempotent', false);
END;
$f$;

-- activateProtocolEpoch, including the stale producer and claim retirement.
CREATE FUNCTION public.openmates_rl_activate(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    target integer := public.openmates_rj_int(body, 'target_epoch', 'invalid_protocol_epoch');
    st public.chat_recovery_protocol_state%ROWTYPE;
    pr record;
    act text[];
    life json[];
    cutoff timestamptz := now_ts - interval '24 hours';
BEGIN
    st := public.openmates_rc_state(true);
    act := public.openmates_rl_texts(st.active_legacy_tasks);
    life := public.openmates_rl_elems(st.legacy_task_lifecycle);
    SELECT * INTO pr FROM public.openmates_rl_prune(act, life, now_ts);
    IF pr.changed THEN
        PERFORM public.openmates_rl_write(pr.act, pr.life);
        st.legacy_in_flight := cardinality(pr.act);
    END IF;
    IF target < st.protocol_epoch THEN
        RAISE EXCEPTION 'protocol_epoch_rollback' USING ERRCODE = 'OM409';
    END IF;
    IF target = st.protocol_epoch THEN
        RETURN public.openmates_rl_cutover(st.protocol_epoch, st.sends_paused, st.legacy_in_flight)
            || jsonb_build_object('activated', false);
    END IF;
    IF target <> 1 THEN
        RAISE EXCEPTION 'invalid_protocol_epoch' USING ERRCODE = 'OM400';
    END IF;
    IF NOT st.sends_paused THEN
        RAISE EXCEPTION 'sends_not_paused' USING ERRCODE = 'OM409';
    END IF;
    IF st.legacy_in_flight <> 0 THEN
        RAISE EXCEPTION 'legacy_in_flight' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'PENDING' AND registered_at <= cutoff;
    UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'RUNNING' AND started_at <= cutoff;
    UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'RUNNING' AND started_at IS NULL AND registered_at <= cutoff;
    IF EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE state IN ('PENDING', 'RUNNING')) THEN
        RAISE EXCEPTION 'legacy_output_producers_pending' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.chat_recovery_legacy_batch_claims SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'PREPARED' AND created_at < cutoff;
    UPDATE public.chat_recovery_legacy_batch_claims SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'CLAIMED' AND claimed_at < cutoff;
    UPDATE public.chat_recovery_legacy_batch_claims SET state = 'INVALIDATED', invalidated_at = now_ts
    WHERE state = 'CLAIMED' AND claimed_at IS NULL AND created_at < cutoff;
    IF EXISTS (SELECT 1 FROM public.chat_recovery_legacy_batch_claims WHERE state IN ('PREPARED', 'CLAIMED')) THEN
        RAISE EXCEPTION 'legacy_batches_pending' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.chat_recovery_protocol_state SET protocol_epoch = target WHERE id = 'chat-recovery';
    RETURN public.openmates_rl_cutover(target, st.sends_paused, st.legacy_in_flight)
        || jsonb_build_object('activated', true);
END;
$f$;

CREATE FUNCTION public.openmates_write_chat_recovery_legacy(operation text, body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    now_ts timestamptz := clock_timestamp();
BEGIN
    RETURN CASE operation
        WHEN 'cleanup_expired' THEN public.openmates_rl_cleanup(body, now_ts)
        WHEN 'acknowledge_failure_alert' THEN public.openmates_rl_ack_alert(body, now_ts)
        WHEN 'admit_legacy_inference' THEN public.openmates_rl_admit(body, now_ts)
        WHEN 'bind_ordinary_legacy_dispatch' THEN public.openmates_rl_dispatch(body, now_ts, false)
        WHEN 'claim_legacy_inference_start' THEN public.openmates_rl_dispatch(body, now_ts, true)
        WHEN 'prepare_legacy_batch' THEN public.openmates_rl_prepare_batch(body, now_ts)
        WHEN 'claim_legacy_batch' THEN public.openmates_rl_claim_batch(body, now_ts)
        WHEN 'mark_legacy_inference_completed' THEN public.openmates_rl_complete(body, now_ts)
        WHEN 'acknowledge_legacy_persistence' THEN public.openmates_rl_ack_persistence(body, now_ts)
        WHEN 'authorize_legacy_completion' THEN public.openmates_rl_authorize(body, now_ts)
        WHEN 'release_legacy_inference' THEN public.openmates_rl_release(body, now_ts)
        WHEN 'activate_protocol_epoch' THEN public.openmates_rl_activate(body, now_ts)
        ELSE NULL END;
END;
$write$;

DO $revoke$
DECLARE
    fn regprocedure;
BEGIN
    FOR fn IN SELECT p.oid::regprocedure FROM pg_proc AS p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'openmates\_rl\_%'
                AND p.proname <> 'openmates_write_chat_recovery_legacy' LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    END LOOP;
END;
$revoke$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_legacy(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_legacy(text,jsonb) TO om_data_chat_recovery_legacy;
GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_legacy;
