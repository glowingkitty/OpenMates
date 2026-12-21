SET LOCAL search_path TO pg_catalog;

DO $inference_outbox_release$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_inference_outbox_release'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing inference outbox release role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_inference_outbox_release') IS NULL THEN
        CREATE ROLE om_data_inference_outbox_release NOLOGIN NOINHERIT;
    END IF;
END;
$inference_outbox_release$;

-- Authorize Direct chat metadata without exposing key envelopes to this workload.
CREATE FUNCTION public.openmates_recovery_direct_participant(chat public.chats, actor_hash text)
RETURNS boolean
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog
AS $participant$
DECLARE
    participants jsonb := chat.participant_user_hashes::jsonb;
    envelopes jsonb := chat.participant_key_envelopes::jsonb;
    member text;
    envelope jsonb;
    has_v2 boolean;
    key_text text;
BEGIN
    IF (chat.chat_visibility IS NULL OR chat.chat_visibility = 'team')
       AND coalesce(participants, 'null'::jsonb) = 'null'::jsonb
       AND coalesce(envelopes, 'null'::jsonb) = 'null'::jsonb THEN
        RETURN false;
    END IF;
    IF jsonb_typeof(participants) = 'string' THEN participants := (participants #>> '{}')::jsonb; END IF;
    IF jsonb_typeof(envelopes) = 'string' THEN envelopes := (envelopes #>> '{}')::jsonb; END IF;
    IF chat.chat_visibility IS DISTINCT FROM 'direct' OR nullif(chat.hashed_team_id, '') IS NULL
       OR chat.encrypted_chat_key IS NOT NULL OR jsonb_typeof(participants) IS DISTINCT FROM 'array'
       OR jsonb_typeof(envelopes) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF jsonb_array_length(participants) <> 2 OR (SELECT count(*) FROM jsonb_object_keys(envelopes)) <> 2
       OR participants -> 0 = participants -> 1 OR NOT (participants ? actor_hash)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(participants) AS people(value)
                  WHERE jsonb_typeof(people.value) <> 'string') THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    FOR member IN SELECT jsonb_array_elements_text(participants) LOOP
        IF member IS NULL OR member !~ '^[0-9a-f]{64}$' THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        envelope := envelopes -> member;
        IF jsonb_typeof(envelope) IS DISTINCT FROM 'object'
           OR jsonb_typeof(envelope -> 'key_id') IS DISTINCT FROM 'string'
           OR (envelope ->> 'key_id') !~ '^[A-Za-z0-9_.:-]{1,128}$' THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        has_v2 := envelope ? 'encrypted_chat_key_v2';
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(envelope) AS fields(name) WHERE name NOT IN (
            'key_id', 'encrypted_chat_key', 'pq_key_id', 'encrypted_chat_key_v2', 'pq_confirmed'))
           OR has_v2 IS DISTINCT FROM (envelope ? 'pq_key_id')
           OR (envelope ? 'pq_confirmed' AND (NOT has_v2 OR jsonb_typeof(envelope -> 'pq_confirmed') <> 'boolean')) THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        key_text := envelope ->> 'encrypted_chat_key';
        IF key_text IS NULL THEN
            IF NOT has_v2 THEN RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404'; END IF;
        ELSIF jsonb_typeof(envelope -> 'encrypted_chat_key') <> 'string'
           OR octet_length(key_text) > 16384 OR key_text !~ '^OMDM1\.[A-Za-z0-9._-]{16,}$' THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        IF has_v2 AND (jsonb_typeof(envelope -> 'pq_key_id') <> 'string'
           OR (envelope ->> 'pq_key_id') !~ '^[0-9a-f]{64}$'
           OR jsonb_typeof(envelope -> 'encrypted_chat_key_v2') <> 'string'
           OR octet_length(envelope ->> 'encrypted_chat_key_v2') > 4096
           OR (envelope ->> 'encrypted_chat_key_v2') !~ '^OMDM2\.[A-Za-z0-9_-]{16,}$') THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
END;
$participant$;
REVOKE ALL ON FUNCTION public.openmates_recovery_direct_participant(public.chats,text) FROM PUBLIC;

CREATE FUNCTION public.openmates_lock_recovery_team_writer(team_hash text, actor_hash text, allow_viewer boolean)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $team$
DECLARE
    member_role text;
BEGIN
    SELECT role INTO member_role FROM public.team_memberships
    WHERE hashed_team_id = team_hash AND hashed_user_id = actor_hash AND status = 'active' FOR SHARE;
    PERFORM 1 FROM public.teams WHERE hashed_team_id = team_hash AND status = 'active' FOR SHARE;
    IF NOT FOUND OR member_role IS NULL OR
       (member_role NOT IN ('owner','admin','member') AND NOT (allow_viewer AND member_role = 'viewer')) THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
END;
$team$;
REVOKE ALL ON FUNCTION public.openmates_lock_recovery_team_writer(text,text,boolean) FROM PUBLIC;

CREATE FUNCTION public.openmates_release_inference_outbox(
    preflight_id uuid, task_id uuid, outbox_id uuid, actor_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $release$
DECLARE
    preflight public.chat_turn_preflights%ROWTYPE;
    chat public.chats%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
    message public.messages%ROWTYPE;
    allow_viewer boolean;
BEGIN
    IF actor_hash IS NULL OR actor_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid_owner_hash' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = preflight_id FOR UPDATE;
    IF NOT FOUND OR preflight.hashed_user_id IS DISTINCT FROM actor_hash
       OR preflight.inference_task_id IS DISTINCT FROM task_id OR preflight.outbox_id IS DISTINCT FROM outbox_id
       OR preflight.deletion_invalidated_at IS NOT NULL THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;

    SELECT * INTO chat FROM public.chats WHERE id = preflight.chat_id FOR UPDATE;
    IF NOT FOUND OR chat.storage_state = 'deleting' THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF nullif(chat.hashed_team_id, '') IS NULL THEN
        IF chat.hashed_user_id IS DISTINCT FROM actor_hash THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
    ELSE
        allow_viewer := public.openmates_recovery_direct_participant(chat, actor_hash);
        PERFORM public.openmates_lock_recovery_team_writer(chat.hashed_team_id, actor_hash, allow_viewer);
    END IF;

    SELECT * INTO outbox FROM public.chat_inference_outbox WHERE id = outbox_id FOR UPDATE;
    IF NOT FOUND OR outbox.preflight_id IS DISTINCT FROM preflight_id OR outbox.inference_task_id IS DISTINCT FROM task_id
       OR outbox.hashed_user_id IS DISTINCT FROM actor_hash OR outbox.chat_id IS DISTINCT FROM preflight.chat_id
       OR coalesce(preflight.state, '') NOT IN ('ENQUEUED','RUNNING','TERMINAL') THEN
        RETURN jsonb_build_object('status', 'conflict');
    END IF;
    SELECT * INTO message FROM public.messages
    WHERE chat_id = preflight.chat_id::text AND client_message_id = preflight.user_message_id
      AND hashed_user_id = actor_hash AND role = 'user';
    IF FOUND AND (nullif(message.queue_dispatch_status, '') IS NOT NULL OR message.queue_pending_revision IS NOT NULL) THEN
        RETURN jsonb_build_object('status', 'conflict');
    END IF;
    IF outbox.state IN ('PENDING','DISPATCHED') THEN
        RETURN jsonb_build_object('status', 'already_released');
    END IF;
    IF preflight.state IS DISTINCT FROM 'ENQUEUED' OR outbox.state IS DISTINCT FROM 'HELD' THEN
        RETURN jsonb_build_object('status', 'conflict');
    END IF;
    UPDATE public.chat_inference_outbox SET state = 'PENDING' WHERE id = outbox_id AND state = 'HELD';
    IF NOT FOUND THEN RAISE EXCEPTION 'outbox_release_conflict' USING ERRCODE = 'OM409'; END IF;
    RETURN jsonb_build_object('status', 'released');
END;
$release$;
REVOKE ALL ON FUNCTION public.openmates_release_inference_outbox(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_release_inference_outbox(uuid,uuid,uuid,text) TO om_data_inference_outbox_release;
GRANT USAGE ON SCHEMA public TO om_data_inference_outbox_release;
