SET LOCAL search_path TO pg_catalog;

-- Recovery job delivery (list, lease, renew), chat deletion fence lookup, the voice call
-- lifecycle message and the owner-wide call cleanup disqualification.
-- Reproduces chat-recovery-transaction listAvailableJobs, leaseJob, renewLease,
-- lookupChatDeletionFences, persistCallLifecycle and disqualifyCallCleanupOwner.
-- Sealed payloads and ciphertext are copied verbatim; lease tokens are stored only as
-- their sha256 hex digest. The Rust service validates the field whitelist and protocol
-- version and supplies the one-time lease token for lease_job.
DO $recovery_jobs$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_jobs'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing recovery jobs role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_jobs') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_jobs NOLOGIN NOINHERIT;
    END IF;
END;
$recovery_jobs$;

-- Field validators: same limits and error codes as the extension's string/uuid/integer/hexDigest.
CREATE FUNCTION public.openmates_rj_text(body jsonb, field text, code text, max_bytes integer)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $f$
BEGIN
    IF jsonb_typeof(body -> field) IS DISTINCT FROM 'string' OR (body ->> field) = ''
       OR octet_length(body ->> field) > max_bytes THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    RETURN body ->> field;
END;
$f$;

CREATE FUNCTION public.openmates_rj_uuid(body jsonb, field text, code text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    value text := public.openmates_rj_text(body, field, code, 36);
BEGIN
    IF value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    RETURN value::uuid;
END;
$f$;

CREATE FUNCTION public.openmates_rj_hex(body jsonb, field text, code text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    value text := public.openmates_rj_text(body, field, code, 64);
BEGIN
    IF value !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    RETURN value;
END;
$f$;

CREATE FUNCTION public.openmates_rj_int(body jsonb, field text, code text)
RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $f$
DECLARE
    value numeric;
BEGIN
    IF jsonb_typeof(body -> field) IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    value := (body -> field)::text::numeric;
    IF value <> trunc(value) OR value < 0 OR value > 2147483647 THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    RETURN value::integer;
END;
$f$;

-- Base64 client ciphertext: canonical encoding of at least 29 bytes, at most 16 MiB of text.
CREATE FUNCTION public.openmates_rj_ciphertext(body jsonb, field text, code text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    encoded text := public.openmates_rj_text(body, field, code, 16 * 1024 * 1024);
    decoded bytea;
BEGIN
    IF encoded !~ '^[A-Za-z0-9+/]*={0,2}$' OR length(encoded) % 4 <> 0 THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    decoded := decode(encoded, 'base64');
    IF octet_length(decoded) < 29 OR replace(encode(decoded, 'base64'), E'\n', '') <> encoded THEN
        RAISE EXCEPTION '%', code USING ERRCODE = 'OM400';
    END IF;
    RETURN encoded;
END;
$f$;

CREATE FUNCTION public.openmates_rj_ms(value timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT to_char(value AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $f$;

CREATE FUNCTION public.openmates_rj_lock(identity text)
RETURNS void LANGUAGE sql SET search_path = pg_catalog
AS $f$ SELECT pg_advisory_xact_lock(hashtextextended(identity, 0)) $f$;

CREATE FUNCTION public.openmates_rj_unfenced_account(owner_hash text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
BEGIN
    PERFORM public.openmates_rj_lock('account-recovery:' || owner_hash);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_account_fences AS fence WHERE fence.id = owner_hash) THEN
        RAISE EXCEPTION 'account_recovery_fenced' USING ERRCODE = 'OM409';
    END IF;
END;
$f$;

-- authorizedTeamWriter: active member (viewer too for direct chats) of an active team.
CREATE FUNCTION public.openmates_rj_team_writer(team_hash text, actor_hash text, allow_viewer boolean, lock_rows boolean)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    member_role text;
    team_found boolean;
BEGIN
    IF lock_rows THEN
        SELECT m.role INTO member_role FROM public.team_memberships AS m
        WHERE m.hashed_team_id = team_hash AND m.hashed_user_id = actor_hash AND m.status = 'active' FOR SHARE;
        SELECT true INTO team_found FROM public.teams AS t
        WHERE t.hashed_team_id = team_hash AND t.status = 'active' FOR SHARE;
    ELSE
        SELECT m.role INTO member_role FROM public.team_memberships AS m
        WHERE m.hashed_team_id = team_hash AND m.hashed_user_id = actor_hash AND m.status = 'active';
        SELECT true INTO team_found FROM public.teams AS t
        WHERE t.hashed_team_id = team_hash AND t.status = 'active';
    END IF;
    IF team_found IS NOT TRUE OR member_role IS NULL
       OR (member_role NOT IN ('owner', 'admin', 'member') AND NOT (allow_viewer AND member_role = 'viewer')) THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
END;
$f$;

-- authorizedOutputChat: the chat of a recovery output, owned by or writable for the actor.
CREATE FUNCTION public.openmates_rj_output_chat(chat_key uuid, actor_hash text, lock_row boolean)
RETURNS public.chats LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    chat public.chats%ROWTYPE;
    direct_chat boolean;
BEGIN
    IF lock_row THEN
        SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
    ELSE
        SELECT * INTO chat FROM public.chats WHERE id = chat_key;
    END IF;
    IF NOT FOUND OR chat.storage_state = 'deleting' THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF nullif(chat.hashed_team_id, '') IS NULL THEN
        IF chat.hashed_user_id IS DISTINCT FROM actor_hash THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        RETURN chat;
    END IF;
    direct_chat := public.openmates_recovery_direct_participant(chat, actor_hash);
    PERFORM public.openmates_rj_team_writer(chat.hashed_team_id, actor_hash, direct_chat, lock_row);
    RETURN chat;
END;
$f$;

-- activeJob: a missing, foreign or invalidated job is not found.
CREATE FUNCTION public.openmates_rj_active_job(job_key uuid, owner_hash text)
RETURNS public.chat_completion_recovery_jobs LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    job public.chat_completion_recovery_jobs%ROWTYPE;
BEGIN
    SELECT * INTO job FROM public.chat_completion_recovery_jobs WHERE id = job_key FOR UPDATE;
    IF NOT FOUND OR job.hashed_user_id IS DISTINCT FROM owner_hash OR job.invalidated_at IS NOT NULL THEN
        RAISE EXCEPTION 'recovery_job_not_found' USING ERRCODE = 'OM404';
    END IF;
    RETURN job;
END;
$f$;

CREATE FUNCTION public.openmates_rj_verify_lease(job public.chat_completion_recovery_jobs, body jsonb, now_ts timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    generation integer := public.openmates_rj_int(body, 'lease_generation', 'invalid_lease_generation');
    device text := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
    token text := public.openmates_rj_text(body, 'lease_token', 'invalid_lease_token', 64);
BEGIN
    IF job.state IS DISTINCT FROM 'LEASED' OR job.lease_generation IS DISTINCT FROM generation
       OR job.lease_holder_hash IS DISTINCT FROM device
       OR job.lease_token_digest IS DISTINCT FROM encode(sha256(convert_to(token, 'UTF8')), 'hex')
       OR job.lease_expires_at IS NULL OR job.lease_expires_at <= now_ts THEN
        RAISE EXCEPTION 'stale_lease' USING ERRCODE = 'OM409';
    END IF;
END;
$f$;

CREATE FUNCTION public.openmates_rj_job_metadata(job public.chat_completion_recovery_jobs, origin text)
RETURNS jsonb LANGUAGE sql SET search_path = pg_catalog
AS $f$
    SELECT jsonb_build_object(
        'job_id', job.id, 'chat_id', job.chat_id, 'turn_id', job.turn_id,
        'inference_task_id', job.inference_task_id, 'assistant_message_id', job.assistant_message_id,
        'chat_key_version', job.chat_key_version, 'state', job.state)
        || CASE WHEN job.created_at IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('created_at', floor(extract(epoch FROM job.created_at))::bigint) END
        || jsonb_build_object('origin_device_hash', origin)
$f$;

CREATE FUNCTION public.openmates_rj_job_list(owner_hash text, now_ts timestamptz, leased_only boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    result jsonb := '[]'::jsonb;
    job public.chat_completion_recovery_jobs%ROWTYPE;
    origin text;
BEGIN
    FOR job IN
        SELECT * FROM public.chat_completion_recovery_jobs AS j
        WHERE j.hashed_user_id = owner_hash AND j.invalidated_at IS NULL
          AND CASE WHEN leased_only THEN j.state = 'LEASED' AND j.lease_expires_at > now_ts
                   ELSE j.state = 'AVAILABLE' OR (j.state = 'LEASED' AND j.lease_expires_at <= now_ts) END
        ORDER BY j.created_at ASC, j.id ASC LIMIT 100
    LOOP
        SELECT p.device_hash INTO origin FROM public.chat_turn_preflights AS p
        WHERE p.hashed_user_id = owner_hash AND p.id = job.preflight_id;
        result := result || jsonb_build_array(public.openmates_rj_job_metadata(job, nullif(origin, '')));
        origin := NULL;
    END LOOP;
    RETURN result;
END;
$f$;

CREATE FUNCTION public.openmates_write_chat_recovery_jobs(operation text, body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    owner_hash text;
    job public.chat_completion_recovery_jobs%ROWTYPE;
    chat public.chats%ROWTYPE;
    job_key uuid;
    chat_key uuid;
    device text;
    now_ts timestamptz := date_trunc('milliseconds', clock_timestamp());
    lease_ms constant integer := 60000;
    tenure_ms constant integer := 300000;
    tenure_started timestamptz;
    lease_expires timestamptz;
    generation integer;
    token text;
    chat_ids uuid[];
    fenced uuid[] := '{}';
    fence record;
    fence_chat public.chats%ROWTYPE;
    message_key text;
    content text;
    created integer;
    version integer;
    existing public.messages%ROWTYPE;
    stamp integer;
    changed integer;
BEGIN
    IF operation = 'list_available_jobs' THEN
        owner_hash := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
        PERFORM public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
        RETURN jsonb_build_object(
            'jobs', public.openmates_rj_job_list(owner_hash, now_ts, false),
            'pending_jobs', public.openmates_rj_job_list(owner_hash, now_ts, true));
    ELSIF operation = 'lease_job' THEN
        job_key := public.openmates_rj_uuid(body, 'job_id', 'invalid_job_id');
        owner_hash := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
        device := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
        job := public.openmates_rj_active_job(job_key, owner_hash);
        chat := public.openmates_rj_output_chat(job.chat_id, owner_hash, true);
        IF body ? 'personal_chat_id' OR body ? 'personal_turn_id' THEN
            chat_key := public.openmates_rj_uuid(body, 'personal_chat_id', 'invalid_chat');
            IF job.chat_id IS DISTINCT FROM chat_key
               OR job.turn_id IS DISTINCT FROM public.openmates_rj_uuid(body, 'personal_turn_id', 'invalid_turn')
               OR nullif(chat.hashed_team_id, '') IS NOT NULL OR chat.chat_visibility IN ('direct', 'public')
               OR NOT EXISTS (SELECT 1 FROM public.chat_turn_preflights AS p
                              WHERE p.id = job.preflight_id AND p.hashed_user_id = job.hashed_user_id
                                AND p.chat_id = chat_key AND p.turn_id = job.turn_id AND p.device_hash = device) THEN
                RAISE EXCEPTION 'recovery_job_not_found' USING ERRCODE = 'OM404';
            END IF;
        END IF;
        IF job.state = 'TERMINAL' THEN
            RETURN jsonb_build_object('job_id', job.id, 'state', 'TERMINAL', 'chat_id', job.chat_id,
                'turn_id', job.turn_id, 'assistant_message_id', job.assistant_message_id,
                'chat_key_version', job.chat_key_version, 'committed_messages_v', chat.messages_v);
        END IF;
        IF job.state = 'LEASED' AND job.lease_expires_at > now_ts THEN
            RAISE EXCEPTION 'lease_conflict' USING ERRCODE = 'OM409';
        END IF;
        tenure_started := CASE WHEN job.lease_holder_hash IS NOT DISTINCT FROM device AND job.tenure_started_at IS NOT NULL
                               THEN job.tenure_started_at ELSE now_ts END;
        IF job.lease_holder_hash IS NOT DISTINCT FROM device
           AND now_ts >= tenure_started + make_interval(secs => tenure_ms / 1000.0) THEN
            RAISE EXCEPTION 'lease_tenure_exhausted' USING ERRCODE = 'OM409';
        END IF;
        lease_expires := least(now_ts + make_interval(secs => lease_ms / 1000.0),
                               tenure_started + make_interval(secs => tenure_ms / 1000.0));
        -- The Rust service generates the 32-byte base64url token; only its digest is stored.
        token := public.openmates_rj_text(body, 'lease_token', 'invalid_request', 64);
        generation := job.lease_generation + 1;
        UPDATE public.chat_completion_recovery_jobs SET state = 'LEASED', lease_generation = generation,
            lease_token_digest = encode(sha256(convert_to(token, 'UTF8')), 'hex'),
            lease_holder_hash = device, lease_expires_at = lease_expires, tenure_started_at = tenure_started
        WHERE id = job.id AND lease_generation = job.lease_generation;
        RETURN jsonb_build_object('job_id', job.id, 'state', 'LEASED', 'lease_token', token,
            'lease_generation', generation, 'lease_expires_at', public.openmates_rj_ms(lease_expires),
            'sealed_payload', job.sealed_payload, 'chat_id', job.chat_id, 'turn_id', job.turn_id,
            'assistant_message_id', job.assistant_message_id, 'chat_key_version', job.chat_key_version);
    ELSIF operation = 'renew_lease' THEN
        job_key := public.openmates_rj_uuid(body, 'job_id', 'invalid_job_id');
        owner_hash := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
        job := public.openmates_rj_active_job(job_key, owner_hash);
        chat := public.openmates_rj_output_chat(job.chat_id, owner_hash, true);
        PERFORM public.openmates_rj_verify_lease(job, body, now_ts);
        IF now_ts >= job.tenure_started_at + make_interval(secs => tenure_ms / 1000.0) THEN
            RAISE EXCEPTION 'lease_tenure_exhausted' USING ERRCODE = 'OM409';
        END IF;
        lease_expires := least(now_ts + make_interval(secs => lease_ms / 1000.0),
                               job.tenure_started_at + make_interval(secs => tenure_ms / 1000.0));
        UPDATE public.chat_completion_recovery_jobs SET lease_expires_at = lease_expires
        WHERE id = job.id AND lease_generation = job.lease_generation;
        RETURN jsonb_build_object('job_id', job.id, 'state', job.state, 'lease_generation', job.lease_generation,
            'lease_expires_at', public.openmates_rj_ms(lease_expires));
    ELSIF operation = 'lookup_chat_deletion_fences' THEN
        owner_hash := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
        IF jsonb_typeof(body -> 'chat_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'chat_ids') > 100 THEN
            RAISE EXCEPTION 'invalid_chat_ids' USING ERRCODE = 'OM400';
        END IF;
        SELECT coalesce(array_agg(public.openmates_rj_uuid(jsonb_build_object('v', item.value), 'v', 'invalid_chat_id')
                                  ORDER BY item.ordinality), '{}')
        INTO chat_ids FROM jsonb_array_elements(body -> 'chat_ids') WITH ORDINALITY AS item(value, ordinality);
        IF (SELECT count(DISTINCT c) FROM unnest(chat_ids) AS c) <> cardinality(chat_ids) THEN
            RAISE EXCEPTION 'duplicate_chat_id' USING ERRCODE = 'OM400';
        END IF;
        IF cardinality(chat_ids) = 0 THEN RETURN jsonb_build_object('fenced_chat_ids', '[]'::jsonb); END IF;
        FOR fence IN
            SELECT f.chat_id, f.hashed_user_id, f.hashed_team_id FROM public.chat_recovery_chat_deletion_fences AS f
            WHERE f.id = ANY (chat_ids) AND coalesce(f.scope, 'chat') = 'chat'
        LOOP
            IF nullif(fence.hashed_team_id, '') IS NULL THEN
                IF fence.hashed_user_id = owner_hash THEN fenced := fenced || fence.chat_id; END IF;
                CONTINUE;
            END IF;
            BEGIN
                SELECT * INTO fence_chat FROM public.chats WHERE id = fence.chat_id;
                -- A deleted row cannot prove whether the Team fence was for a direct chat,
                -- so omit the id rather than reveal a private chat's existence.
                IF NOT FOUND OR fence_chat.hashed_team_id IS DISTINCT FROM fence.hashed_team_id THEN CONTINUE; END IF;
                PERFORM public.openmates_rj_team_writer(fence.hashed_team_id, owner_hash,
                    public.openmates_recovery_direct_participant(fence_chat, owner_hash), false);
                fenced := fenced || fence.chat_id;
            EXCEPTION WHEN SQLSTATE 'OM404' THEN
                CONTINUE;
            END;
        END LOOP;
        RETURN jsonb_build_object('fenced_chat_ids', coalesce(
            (SELECT jsonb_agg(c ORDER BY o) FROM unnest(chat_ids) WITH ORDINALITY AS u(c, o) WHERE c = ANY (fenced)),
            '[]'::jsonb));
    ELSIF operation = 'disqualify_call_cleanup_owner' THEN
        owner_hash := public.openmates_rj_hex(body, 'hashed_user_id', 'invalid_owner_hash');
        PERFORM public.openmates_rj_unfenced_account(owner_hash);
        UPDATE public.chat_call_cleanup_candidates SET state = 'DISQUALIFIED'
        WHERE hashed_user_id = owner_hash AND state IN ('CANDIDATE', 'RUNNING', 'FINISHED', 'FINISHED_UNREADY');
        GET DIAGNOSTICS changed = ROW_COUNT;
        RETURN jsonb_build_object('disqualified_candidates', changed);
    ELSIF operation = 'persist_call_lifecycle' THEN
        owner_hash := public.openmates_rj_hex(body, 'hashed_user_id', 'invalid_owner_hash');
        chat_key := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id');
        message_key := public.openmates_rj_text(body, 'message_id', 'invalid_message_id', 128);
        IF message_key !~ '^(?:00000000-voice-call-[a-f0-9]{32}-started|ffffffff-voice-call-[a-f0-9]{32}-ended)$' THEN
            RAISE EXCEPTION 'invalid_call_lifecycle' USING ERRCODE = 'OM400';
        END IF;
        content := public.openmates_rj_ciphertext(body, 'encrypted_content', 'invalid_encrypted_message');
        created := public.openmates_rj_int(body, 'created_at', 'invalid_chat_timestamp');
        PERFORM public.openmates_rj_unfenced_account(owner_hash);
        PERFORM public.openmates_rj_lock('chat-recovery-delete:' || chat_key::text);
        IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS f WHERE f.id = chat_key) THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
        IF NOT FOUND OR chat.hashed_user_id IS DISTINCT FROM owner_hash THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        IF nullif(chat.hashed_team_id, '') IS NOT NULL
           OR (chat.chat_visibility IS NOT NULL AND chat.chat_visibility <> 'team')
           OR chat.participant_user_hashes IS NOT NULL OR chat.participant_key_envelopes IS NOT NULL
           OR chat.storage_state = 'deleting' THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        version := coalesce(chat.messages_v, 0);
        IF version < 0 THEN RAISE EXCEPTION 'invalid_messages_version' USING ERRCODE = 'OM400'; END IF;
        SELECT * INTO existing FROM public.messages WHERE client_message_id = message_key FOR UPDATE;
        IF FOUND THEN
            IF existing.chat_id IS DISTINCT FROM chat_key::text OR existing.hashed_user_id IS DISTINCT FROM owner_hash
               OR existing.role IS DISTINCT FROM 'system' OR existing.encrypted_content IS DISTINCT FROM content
               OR existing.created_at IS DISTINCT FROM created THEN
                RAISE EXCEPTION 'call_lifecycle_conflict' USING ERRCODE = 'OM409';
            END IF;
            RETURN jsonb_build_object('messages_v', version, 'created', false);
        END IF;
        IF version >= 2147483647 THEN RAISE EXCEPTION 'invalid_messages_version' USING ERRCODE = 'OM409'; END IF;
        stamp := floor(extract(epoch FROM now_ts))::integer;
        INSERT INTO public.messages (id, client_message_id, chat_id, hashed_user_id, role, encrypted_content, created_at, updated_at)
        VALUES (gen_random_uuid(), message_key, chat_key::text, owner_hash, 'system', content, created, stamp);
        UPDATE public.chats SET messages_v = version + 1,
            last_edited_overall_timestamp = greatest(created, coalesce(chat.last_edited_overall_timestamp, 0)),
            last_message_timestamp = greatest(created, coalesce(chat.last_message_timestamp, 0)),
            updated_at = stamp
        WHERE id = chat_key;
        RETURN jsonb_build_object('messages_v', version + 1, 'created', true);
    END IF;
    RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_jobs(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_jobs(text,jsonb) TO om_data_chat_recovery_jobs;
GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_jobs;

REVOKE ALL ON FUNCTION public.openmates_rj_text(jsonb,text,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_uuid(jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_hex(jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_int(jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_ciphertext(jsonb,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_ms(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_lock(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_unfenced_account(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_team_writer(text,text,boolean,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_output_chat(uuid,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_active_job(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_verify_lease(public.chat_completion_recovery_jobs,jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_job_metadata(public.chat_completion_recovery_jobs,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rj_job_list(text,timestamptz,boolean) FROM PUBLIC;
