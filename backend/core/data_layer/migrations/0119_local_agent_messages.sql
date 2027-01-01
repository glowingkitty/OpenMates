-- Messages of a chat that is answered by an agent on the user's own computer.
--
-- Spec: projects.local-agents.regular-chat. One transaction checks the chat, its key and the
-- answered question, stores the ciphertext and advances the chat version. No text is readable
-- here, and no model call, job or credit use starts from it. The login may only call the function.
SET LOCAL search_path TO pg_catalog;

DO $local_agent_messages$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_local_agent_messages'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing local agent messages role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_local_agent_messages') IS NULL THEN
        CREATE ROLE om_data_local_agent_messages NOLOGIN NOINHERIT;
    END IF;
END;
$local_agent_messages$;

-- The non-secret mark of the key a ciphertext was made with: "OM" and four bytes, which are the
-- first eight base64 characters. Older ciphertext has no mark.
CREATE FUNCTION public.openmates_ciphertext_key_mark(ciphertext text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $mark$
    SELECT CASE WHEN left(ciphertext, 8) ~ '^T0[0-3][A-Za-z0-9+/]{5}$'
                THEN encode(substring(decode(left(ciphertext, 8), 'base64') FROM 3 FOR 4), 'hex') END
$mark$;
REVOKE ALL ON FUNCTION public.openmates_ciphertext_key_mark(text) FROM PUBLIC;

-- Returns {"code": ...} when the message is refused, else its outcome and versions.
-- "row" is the stored message, only when this call changed it.
CREATE FUNCTION public.openmates_store_local_agent_message(owner_hash text, message jsonb, key_mark text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $store$
DECLARE
    chat public.chats%ROWTYPE;
    stored public.messages%ROWTYPE;
    chat_mark text;
    wanted integer := (message ->> 'revision')::integer;
    sent_at integer := (message ->> 'created_at')::integer;
    outcome text;
    chat_version integer;
BEGIN
    -- The chat row is the lock: two devices cannot store the same message twice.
    SELECT * INTO chat FROM public.chats WHERE id = (message ->> 'chat_id')::uuid FOR UPDATE;
    IF NOT FOUND OR chat.hashed_user_id IS DISTINCT FROM owner_hash
       OR nullif(chat.hashed_team_id, '') IS NOT NULL
       OR coalesce(chat.chat_visibility, '') IN ('team', 'direct') THEN
        RETURN jsonb_build_object('code', 'local_agent_chat_not_owned');
    END IF;
    IF message ->> 'role' = 'assistant' AND NOT EXISTS (
        SELECT 1 FROM public.messages AS question
        WHERE question.chat_id = chat.id::text AND question.client_message_id = message ->> 'user_message_id'
          AND question.hashed_user_id = owner_hash AND question.role = 'user'
    ) THEN
        RETURN jsonb_build_object('code', 'local_agent_message_not_authorized');
    END IF;

    -- A message made with another key would be unreadable in this chat. The chat's own fields
    -- decide; without a mark there, the oldest message that has one.
    SELECT public.openmates_ciphertext_key_mark(field) INTO chat_mark
    FROM unnest(ARRAY[chat.encrypted_title, chat.encrypted_category, chat.encrypted_icon,
        chat.encrypted_chat_summary, chat.encrypted_share_cta_text, chat.encrypted_chat_tags,
        chat.encrypted_follow_up_request_suggestions, chat.encrypted_top_recommended_apps_for_chat,
        chat.encrypted_recommendations, chat.encrypted_active_focus_id, chat.encrypted_focus_phase_state,
        chat.encrypted_wellbeing_scores, chat.encrypted_auto_speak_response]) WITH ORDINALITY AS fields(field, place)
    WHERE public.openmates_ciphertext_key_mark(field) IS NOT NULL ORDER BY place LIMIT 1;
    IF chat_mark IS NULL THEN
        SELECT marks.mark INTO chat_mark
        FROM public.messages AS earlier, LATERAL (
            SELECT min(public.openmates_ciphertext_key_mark(field)) AS mark
            FROM unnest(ARRAY[earlier.encrypted_content, earlier.encrypted_sender_name,
                earlier.encrypted_category, earlier.encrypted_model_name,
                earlier.encrypted_thinking_content, earlier.encrypted_thinking_signature]) AS field
        ) AS marks
        WHERE earlier.chat_id = chat.id::text AND marks.mark IS NOT NULL
        ORDER BY earlier.created_at, earlier.id LIMIT 1;
    END IF;
    IF key_mark IS NOT NULL AND chat_mark IS NOT NULL AND key_mark <> chat_mark THEN
        RETURN jsonb_build_object('code', 'chat_key_mismatch');
    END IF;

    SELECT * INTO stored FROM public.messages
    WHERE chat_id = chat.id::text AND client_message_id = message ->> 'message_id'
    ORDER BY id LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        IF wanted <> 1 THEN
            RETURN jsonb_build_object('code', 'local_agent_message_revision_gap');
        END IF;
        -- The id follows from the message id, so the same message cannot stand in two chats.
        INSERT INTO public.messages (
            id, client_message_id, chat_id, hashed_user_id, role, encrypted_content, encrypted_category,
            encrypted_model_name, encrypted_sender_name, user_message_id, created_at, queue_revision
        ) VALUES (
            encode(substring(sha256(convert_to('local-agent-message:' || (message ->> 'message_id'), 'UTF8'))
                             FROM 1 FOR 16), 'hex')::uuid,
            message ->> 'message_id', chat.id::text, owner_hash, message ->> 'role',
            message ->> 'encrypted_content', message ->> 'encrypted_category',
            message ->> 'encrypted_model_name', message ->> 'encrypted_sender_name',
            message ->> 'user_message_id', sent_at, 1
        ) ON CONFLICT (id) DO NOTHING RETURNING * INTO stored;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('code', 'local_agent_message_identity_conflict');
        END IF;
        outcome := 'created';
    ELSIF stored.hashed_user_id IS DISTINCT FROM owner_hash OR stored.role IS DISTINCT FROM message ->> 'role'
       OR stored.created_at IS DISTINCT FROM sent_at
       OR nullif(stored.user_message_id, '') IS DISTINCT FROM message ->> 'user_message_id' THEN
        RETURN jsonb_build_object('code', 'local_agent_message_identity_conflict');
    ELSIF wanted < coalesce(stored.queue_revision, 1) THEN
        outcome := 'stale';
    ELSIF wanted = coalesce(stored.queue_revision, 1) THEN
        IF (stored.encrypted_content, stored.encrypted_category, stored.encrypted_model_name,
            stored.encrypted_sender_name) IS DISTINCT FROM
           (message ->> 'encrypted_content', message ->> 'encrypted_category',
            message ->> 'encrypted_model_name', message ->> 'encrypted_sender_name') THEN
            RETURN jsonb_build_object('code', 'local_agent_message_revision_conflict',
                                      'current_revision', stored.queue_revision);
        END IF;
        outcome := 'replayed';
    ELSIF wanted > coalesce(stored.queue_revision, 1) + 1 THEN
        RETURN jsonb_build_object('code', 'local_agent_message_revision_gap',
                                  'current_revision', stored.queue_revision);
    ELSE
        UPDATE public.messages SET
            encrypted_content = message ->> 'encrypted_content',
            encrypted_category = message ->> 'encrypted_category',
            encrypted_model_name = message ->> 'encrypted_model_name',
            encrypted_sender_name = message ->> 'encrypted_sender_name',
            queue_revision = wanted
        WHERE id = stored.id RETURNING * INTO stored;
        outcome := 'updated';
    END IF;

    chat_version := coalesce(chat.messages_v, 0);
    IF outcome IN ('created', 'updated') THEN
        UPDATE public.chats SET
            messages_v = chat_version + 1,
            last_edited_overall_timestamp = greatest(coalesce(last_edited_overall_timestamp, 0), sent_at),
            last_message_timestamp = greatest(coalesce(last_message_timestamp, 0), sent_at),
            updated_at = floor(extract(epoch FROM statement_timestamp()))::integer
        WHERE id = chat.id RETURNING messages_v INTO chat_version;
    END IF;
    RETURN jsonb_build_object('outcome', outcome, 'revision', coalesce(stored.queue_revision, 1),
        'messages_v', chat_version,
        'row', CASE WHEN outcome IN ('created', 'updated') THEN jsonb_build_object(
            'role', stored.role, 'created_at', stored.created_at, 'user_message_id', stored.user_message_id,
            'encrypted_content', stored.encrypted_content, 'encrypted_category', stored.encrypted_category,
            'encrypted_model_name', stored.encrypted_model_name,
            'encrypted_sender_name', stored.encrypted_sender_name) END);
END;
$store$;
REVOKE ALL ON FUNCTION public.openmates_store_local_agent_message(text, jsonb, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO om_data_local_agent_messages;
GRANT EXECUTE ON FUNCTION public.openmates_store_local_agent_message(text, jsonb, text)
    TO om_data_local_agent_messages;
