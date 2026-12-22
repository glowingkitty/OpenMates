SET LOCAL search_path TO pg_catalog;

-- Output producer authority helpers. They reproduce the chat-recovery-transaction
-- producer checks (account fence, chat deletion fences, preflight binding, Team
-- and Direct chat scope, orchestration child identity). Every check raises an
-- OM4xx error whose message is the extension's error code.

CREATE FUNCTION public.openmates_prod_fail(code text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = CASE
        WHEN code IN ('chat_not_found', 'producer_intent_not_found', 'direct_skill_actor_not_found',
                      'legacy_producer_actor_not_found', 'volatile_actor_not_found') THEN 'OM404'
        WHEN code = 'legacy_producer_expired' THEN 'OM410'
        WHEN code = 'cutover_state_corrupt' THEN 'OM500'
        WHEN code LIKE 'invalid\_%' THEN 'OM400'
        ELSE 'OM409' END;
END;
$f$;

CREATE FUNCTION public.openmates_prod_lock(key text) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT pg_advisory_xact_lock(hashtextextended(key, 0)); $f$;

CREATE FUNCTION public.openmates_prod_hash(value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT encode(public.digest(value, 'sha256'), 'hex'); $f$;

-- requireUnfencedRecoveryAccount.
CREATE FUNCTION public.openmates_prod_unfenced(owner_hash text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    PERFORM public.openmates_prod_lock('account-recovery:' || owner_hash);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_account_fences WHERE id::text = owner_hash) THEN
        PERFORM public.openmates_prod_fail('account_recovery_fenced');
    END IF;
END;
$f$;

-- lockRecoveryChats: distinct non-null chat ids in ascending text order.
CREATE FUNCTION public.openmates_prod_lock_chats(first_chat uuid, second_chat uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    chat text;
BEGIN
    FOR chat IN SELECT ids.c FROM (SELECT DISTINCT c FROM unnest(ARRAY[first_chat::text, second_chat::text]) AS t(c)
                WHERE c IS NOT NULL) AS ids ORDER BY ids.c COLLATE "C" LOOP
        PERFORM public.openmates_prod_lock('chat-recovery-delete:' || chat);
    END LOOP;
END;
$f$;

CREATE FUNCTION public.openmates_prod_chats_fenced(first_chat uuid, second_chat uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences
                   WHERE id::text IN (first_chat::text, second_chat::text));
$f$;

-- authorizedOutputChat: locked chat the actor may write to.
CREATE FUNCTION public.openmates_prod_output_chat(chat_key uuid, actor_hash text) RETURNS public.chats
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    chat public.chats%ROWTYPE;
    direct boolean;
BEGIN
    SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
    IF NOT FOUND OR chat.storage_state = 'deleting' THEN
        PERFORM public.openmates_prod_fail('chat_not_found');
    END IF;
    IF nullif(chat.hashed_team_id, '') IS NULL THEN
        IF chat.hashed_user_id IS DISTINCT FROM actor_hash THEN
            PERFORM public.openmates_prod_fail('chat_not_found');
        END IF;
        RETURN chat;
    END IF;
    direct := public.openmates_recovery_direct_participant(chat, actor_hash);
    PERFORM public.openmates_lock_recovery_team_writer(chat.hashed_team_id, actor_hash, direct);
    RETURN chat;
END;
$f$;

-- Chat deletion fence + owner/team scope for one chat against an expected team.
CREATE FUNCTION public.openmates_prod_scoped_chat(chat_key uuid, actor_hash text, expected_team text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    chat public.chats%ROWTYPE;
BEGIN
    IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id::text = chat_key::text) THEN
        PERFORM public.openmates_prod_fail('producer_chat_deleted');
    END IF;
    chat := public.openmates_prod_output_chat(chat_key, actor_hash);
    IF coalesce(nullif(chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(expected_team, '') THEN
        PERFORM public.openmates_prod_fail('producer_team_scope_changed');
    END IF;
END;
$f$;

-- messageDeletionFenced: deterministic v5-style id of the message fence.
CREATE FUNCTION public.openmates_prod_message_fenced(owner_hash text, chat_key uuid, message_hash text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    bytes bytea;
BEGIN
    IF message_hash IS NULL THEN RETURN false; END IF;
    bytes := substring(public.digest(
        decode(repeat('00', 16), 'hex') || convert_to('message-delete:' || owner_hash || ':'
            || public.openmates_prod_hash(chat_key::text) || ':' || message_hash, 'UTF8'), 'sha1') from 1 for 16);
    bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
    bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
    RETURN EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences
                   WHERE id::text = encode(bytes, 'hex')::uuid::text AND scope = 'message'
                     AND hashed_user_id = owner_hash AND chat_id::text = chat_key::text
                     AND hashed_message_id = message_hash);
END;
$f$;

-- checkedProducerAuthority.
CREATE FUNCTION public.openmates_prod_producer_authority(
    intent public.chat_recovery_output_producers, allow_terminal boolean
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    preflight public.chat_turn_preflights%ROWTYPE;
    root_chat public.chats%ROWTYPE;
    target_chat public.chats%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    root public.sub_chat_orchestrations%ROWTYPE;
    root_found boolean := false;
BEGIN
    PERFORM public.openmates_prod_unfenced(intent.hashed_user_id);
    IF public.openmates_prod_chats_fenced(intent.root_chat_id, intent.target_chat_id) THEN
        PERFORM public.openmates_prod_fail('producer_chat_deleted');
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = intent.preflight_id FOR UPDATE;
    IF NOT FOUND OR preflight.deletion_invalidated_at IS NOT NULL
       OR NOT (preflight.state = 'RUNNING' OR (allow_terminal AND preflight.state = 'TERMINAL'))
       OR preflight.hashed_user_id IS DISTINCT FROM intent.hashed_user_id
       OR preflight.chat_id::text IS DISTINCT FROM intent.root_chat_id::text
       OR preflight.turn_id::text IS DISTINCT FROM intent.turn_id::text
       OR preflight.chat_key_version IS DISTINCT FROM intent.chat_key_version
       OR preflight.recovery_public_key IS DISTINCT FROM intent.recovery_public_key THEN
        PERFORM public.openmates_prod_fail('producer_preflight_invalid');
    END IF;
    root_chat := public.openmates_prod_output_chat(intent.root_chat_id, intent.hashed_user_id);
    target_chat := public.openmates_prod_output_chat(intent.target_chat_id, intent.hashed_user_id);
    IF coalesce(nullif(root_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(intent.hashed_team_id, '')
       OR coalesce(nullif(target_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(root_chat.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_prod_fail('producer_team_scope_changed');
    END IF;
    IF intent.target_chat_id <> intent.root_chat_id THEN
        SELECT * INTO child FROM public.sub_chat_orchestration_children
        WHERE child_chat_id::text = intent.target_chat_id::text LIMIT 1;
        IF FOUND THEN
            SELECT * INTO root FROM public.sub_chat_orchestrations WHERE id::text = child.orchestration_id::text;
            root_found := FOUND;
        END IF;
        IF NOT root_found OR root.root_chat_id::text IS DISTINCT FROM intent.root_chat_id::text
           OR root.hashed_user_id IS DISTINCT FROM intent.hashed_user_id
           OR child.inference_task_id::text IS DISTINCT FROM intent.inference_task_id::text
           OR child.user_message_id IS DISTINCT FROM intent.primary_message_id THEN
            PERFORM public.openmates_prod_fail('producer_child_identity_mismatch');
        END IF;
    ELSIF preflight.inference_task_id::text IS DISTINCT FROM intent.inference_task_id::text THEN
        PERFORM public.openmates_prod_fail('producer_inference_task_mismatch');
    ELSIF preflight.user_message_id IS DISTINCT FROM intent.primary_message_id THEN
        PERFORM public.openmates_prod_fail('producer_message_mismatch');
    END IF;
END;
$f$;

-- registeredProducer: snapshot, locks, then the locked row.
CREATE FUNCTION public.openmates_prod_registered(
    intent_key uuid, expected_name text, expected_binding text, allow_completed boolean
) RETURNS public.chat_recovery_output_producers
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    snapshot public.chat_recovery_output_producers%ROWTYPE;
    locked public.chat_recovery_output_producers%ROWTYPE;
BEGIN
    SELECT * INTO snapshot FROM public.chat_recovery_output_producers WHERE id = intent_key;
    IF NOT FOUND OR snapshot.task_name IS DISTINCT FROM expected_name
       OR snapshot.kwargs_binding IS DISTINCT FROM expected_binding THEN
        PERFORM public.openmates_prod_fail('producer_intent_not_found');
    END IF;
    PERFORM public.openmates_prod_unfenced(snapshot.hashed_user_id);
    PERFORM public.openmates_prod_lock_chats(snapshot.root_chat_id, snapshot.target_chat_id);
    SELECT * INTO locked FROM public.chat_recovery_output_producers WHERE id = intent_key FOR UPDATE;
    IF NOT FOUND OR locked.task_name IS DISTINCT FROM expected_name
       OR locked.kwargs_binding IS DISTINCT FROM expected_binding THEN
        PERFORM public.openmates_prod_fail('producer_intent_not_found');
    END IF;
    IF locked.state <> 'PENDING' AND NOT (allow_completed AND locked.state = 'COMPLETED') THEN
        PERFORM public.openmates_prod_fail('producer_intent_invalidated');
    END IF;
    RETURN locked;
END;
$f$;

-- checkedLegacyProducerAuthority.
CREATE FUNCTION public.openmates_prod_legacy_authority(
    intent public.chat_recovery_legacy_output_producers, now_ts timestamptz
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor record;
    root_chat public.chats%ROWTYPE;
    target_chat public.chats%ROWTYPE;
BEGIN
    PERFORM public.openmates_prod_unfenced(intent.hashed_user_id);
    IF intent.expires_at <= now_ts THEN PERFORM public.openmates_prod_fail('legacy_producer_expired'); END IF;
    IF public.openmates_prod_chats_fenced(intent.root_chat_id, intent.target_chat_id) THEN
        PERFORM public.openmates_prod_fail('producer_chat_deleted');
    END IF;
    SELECT * INTO actor FROM public.directus_users WHERE id::text = intent.actor_user_id::text;
    IF NOT FOUND OR actor.status IS DISTINCT FROM 'active'
       OR public.openmates_prod_hash(intent.actor_user_id::text) IS DISTINCT FROM intent.hashed_user_id THEN
        PERFORM public.openmates_prod_fail('legacy_producer_actor_not_found');
    END IF;
    root_chat := public.openmates_prod_output_chat(intent.root_chat_id, intent.hashed_user_id);
    target_chat := public.openmates_prod_output_chat(intent.target_chat_id, intent.hashed_user_id);
    IF coalesce(nullif(root_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(intent.hashed_team_id, '')
       OR coalesce(nullif(target_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(root_chat.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_prod_fail('producer_team_scope_changed');
    END IF;
END;
$f$;

-- checkedDirectSkillAuthority.
CREATE FUNCTION public.openmates_prod_direct_authority(intent public.chat_recovery_authorized_direct_skills) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor record;
BEGIN
    PERFORM public.openmates_prod_unfenced(intent.hashed_user_id);
    SELECT * INTO actor FROM public.directus_users WHERE id::text = intent.actor_user_id::text;
    IF NOT FOUND OR actor.status IS DISTINCT FROM 'active'
       OR public.openmates_prod_hash(intent.actor_user_id::text) IS DISTINCT FROM intent.hashed_user_id THEN
        PERFORM public.openmates_prod_fail('direct_skill_actor_not_found');
    END IF;
    IF intent.target_chat_id IS NULL THEN
        IF nullif(intent.hashed_team_id, '') IS NOT NULL THEN
            PERFORM public.openmates_lock_recovery_team_writer(intent.hashed_team_id, intent.hashed_user_id, false);
        END IF;
        RETURN;
    END IF;
    PERFORM public.openmates_prod_scoped_chat(intent.target_chat_id, intent.hashed_user_id, intent.hashed_team_id);
END;
$f$;

-- checkedRerenderAuthority (expected source head still required).
CREATE FUNCTION public.openmates_prod_rerender_authority(intent public.chat_recovery_authorized_rerenders) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    embed public.embeds%ROWTYPE;
BEGIN
    PERFORM public.openmates_prod_unfenced(intent.hashed_user_id);
    PERFORM public.openmates_prod_scoped_chat(intent.target_chat_id, intent.hashed_user_id, intent.hashed_team_id);
    SELECT * INTO embed FROM public.embeds WHERE embed_id::text = intent.primary_embed_id::text LIMIT 1;
    IF NOT FOUND OR embed.hashed_user_id IS DISTINCT FROM intent.hashed_user_id
       OR embed.hashed_chat_id IS DISTINCT FROM public.openmates_prod_hash(intent.target_chat_id::text)
       OR coalesce(nullif(embed.version_number, 0), 1) <> intent.expected_embed_version
       OR nullif(embed.encrypted_content::text, '') IS NULL
       OR (nullif(intent.primary_message_id, '') IS NOT NULL AND nullif(embed.hashed_message_id, '') IS NOT NULL
           AND embed.hashed_message_id <> public.openmates_prod_hash(intent.primary_message_id)) THEN
        PERFORM public.openmates_prod_fail('producer_embed_head_changed');
    END IF;
END;
$f$;

-- Master/chat/team wrapper proof for one canonical embed.
CREATE FUNCTION public.openmates_prod_wrappers_ok(
    subject_embed text, owner_hash text, chat_key uuid, team_hash text
) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    WITH wrappers AS (
        SELECT key_type, hashed_chat_id, hashed_team_id, encrypted_embed_key
        FROM public.embed_keys
        WHERE hashed_embed_id = public.openmates_prod_hash(subject_embed) AND hashed_user_id = owner_hash
    )
    SELECT EXISTS (SELECT 1 FROM wrappers WHERE key_type = 'master' AND nullif(encrypted_embed_key::text, '') IS NOT NULL)
       AND (chat_key IS NULL OR EXISTS (SELECT 1 FROM wrappers WHERE key_type = 'chat'
            AND hashed_chat_id = public.openmates_prod_hash(chat_key::text)
            AND nullif(encrypted_embed_key::text, '') IS NOT NULL))
       AND (nullif(team_hash, '') IS NULL OR EXISTS (SELECT 1 FROM wrappers WHERE key_type = 'team'
            AND hashed_team_id = team_hash AND nullif(encrypted_embed_key::text, '') IS NOT NULL));
$f$;

REVOKE ALL ON FUNCTION public.openmates_prod_fail(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_lock(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_hash(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_unfenced(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_lock_chats(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_chats_fenced(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_output_chat(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_scoped_chat(uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_message_fenced(text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_producer_authority(public.chat_recovery_output_producers,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_registered(uuid,text,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_legacy_authority(public.chat_recovery_legacy_output_producers,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_direct_authority(public.chat_recovery_authorized_direct_skills) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_rerender_authority(public.chat_recovery_authorized_rerenders) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_wrappers_ok(text,text,uuid,text) FROM PUBLIC;
