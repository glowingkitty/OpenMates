SET LOCAL search_path TO pg_catalog;

-- Ports verify_committed_team_message of the Directus chat recovery transaction:
-- the same protocol lock order (singleton advisory lock, then the row), pause
-- refusal, owner/chat scoping, Team writer check and ciphertext digest compare.
-- The ciphertext never leaves the database; only its SHA-256 is compared.
-- Reuses the Direct participant and Team writer helpers of migration 0052.
CREATE FUNCTION public.openmates_verify_committed_team_message(
    p_preflight uuid, p_owner text, p_team text, p_chat uuid,
    p_message text, p_digest text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $verify$
DECLARE
    paused boolean;
    preflight public.chat_turn_preflights%ROWTYPE;
    chat public.chats%ROWTYPE;
    stored public.messages%ROWTYPE;
    allow_viewer boolean;
BEGIN
    IF p_owner IS NULL OR p_owner !~ '^[0-9a-f]{64}$'
       OR p_team IS NULL OR p_team !~ '^[0-9a-f]{64}$'
       OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
       OR p_message IS NULL OR p_message = '' OR octet_length(p_message) > 255 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('chat-recovery', 0));
    INSERT INTO public.chat_recovery_protocol_state
        (id, protocol_epoch, sends_paused, legacy_in_flight, active_legacy_tasks, legacy_task_lifecycle)
    VALUES ('chat-recovery', 0, false, 0, '[]', '[]')
    ON CONFLICT (id) DO NOTHING;
    SELECT state.sends_paused INTO paused FROM public.chat_recovery_protocol_state AS state
    WHERE state.id = 'chat-recovery' FOR UPDATE;
    IF paused THEN
        RAISE EXCEPTION 'inference_temporarily_paused' USING ERRCODE = 'OM503';
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights AS p
    WHERE p.id = p_preflight AND p.hashed_user_id = p_owner
      AND p.chat_id = p_chat AND p.user_message_id = p_message;
    IF NOT FOUND OR preflight.deletion_invalidated_at IS NOT NULL THEN
        RAISE EXCEPTION 'preflight_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO chat FROM public.chats AS c
    WHERE c.id = p_chat AND c.hashed_team_id = p_team;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    allow_viewer := public.openmates_recovery_direct_participant(chat, p_owner);
    PERFORM public.openmates_lock_recovery_team_writer(p_team, p_owner, allow_viewer);
    SELECT * INTO stored FROM public.messages AS m
    WHERE m.chat_id = p_chat::text
      AND m.client_message_id = p_message
      AND m.hashed_user_id = p_owner AND m.role = 'user' LIMIT 1;
    IF NOT FOUND
       OR encode(sha256(convert_to(stored.encrypted_content::text, 'UTF8')), 'hex') <> p_digest THEN
        RAISE EXCEPTION 'message_identity_mismatch' USING ERRCODE = 'OM409';
    END IF;
    RETURN jsonb_build_object('committed', true);
END;
$verify$;
REVOKE ALL ON FUNCTION public.openmates_verify_committed_team_message(uuid,text,text,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_verify_committed_team_message(uuid,text,text,uuid,text,text)
    TO om_data_chat_inference_lifecycle;
