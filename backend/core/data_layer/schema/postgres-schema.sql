--
-- PostgreSQL database dump
--

\restrict hUyaB1mjPapqaYZYhdIp8jALoHct8HAk1UbaM4BFL2cuybqYW5yMtB2pJBTi5XE

-- Dumped from database version 13.23
-- Dumped by pg_dump version 13.23

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: bump_personal_privacy_generation(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bump_personal_privacy_generation(owner text) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF owner IS NULL OR owner = '' THEN RETURN; END IF;
  INSERT INTO personal_privacy_generations(owner_hash, generation) VALUES(owner, 1)
  ON CONFLICT(owner_hash) DO UPDATE SET generation = personal_privacy_generations.generation + 1;
END $$;


--
-- Name: chat_sync_chat_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_chat_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE old_scope text; new_scope text; change_kinds integer := 0;
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM chat_sync_record(chat_sync_scope(OLD.hashed_user_id, OLD.hashed_team_id), OLD.id::text, NULL, 32);
        RETURN OLD;
    END IF;
    new_scope := chat_sync_scope(NEW.hashed_user_id, NEW.hashed_team_id);
    IF TG_OP = 'INSERT' THEN
        PERFORM chat_sync_record(new_scope, NEW.id::text, NULL, 1);
        RETURN NEW;
    END IF;
    old_scope := chat_sync_scope(OLD.hashed_user_id, OLD.hashed_team_id);
    IF old_scope IS DISTINCT FROM new_scope THEN
        -- The former scope must learn about the removal even though the chat
        -- is no longer readable there; the new scope receives full metadata.
        PERFORM chat_sync_record(old_scope, OLD.id::text, NULL, 128);
        PERFORM chat_sync_record(new_scope, NEW.id::text, NULL, 1 | 2 | 8 | 128);
        RETURN NEW;
    END IF;
    IF NEW.messages_v IS DISTINCT FROM OLD.messages_v
        OR NEW.archive_mutation_v IS DISTINCT FROM OLD.archive_mutation_v THEN
        change_kinds := change_kinds | 2;
    END IF;
    IF NEW.encrypted_chat_key IS DISTINCT FROM OLD.encrypted_chat_key
        OR NEW.participant_key_envelopes::text IS DISTINCT FROM OLD.participant_key_envelopes::text THEN
        change_kinds := change_kinds | 8;
    END IF;
    IF NEW.title_v IS DISTINCT FROM OLD.title_v
        OR NEW.metadata_v IS DISTINCT FROM OLD.metadata_v
        OR NEW.last_edited_overall_timestamp IS DISTINCT FROM OLD.last_edited_overall_timestamp
        OR NEW.pinned IS DISTINCT FROM OLD.pinned
        OR NEW.unread_count IS DISTINCT FROM OLD.unread_count
        OR NEW.chat_visibility IS DISTINCT FROM OLD.chat_visibility
        OR NEW.participant_user_hashes::text IS DISTINCT FROM OLD.participant_user_hashes::text
        OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
        OR NEW.is_sub_chat IS DISTINCT FROM OLD.is_sub_chat
        OR NEW.is_shared IS DISTINCT FROM OLD.is_shared
        OR NEW.is_private IS DISTINCT FROM OLD.is_private
        OR NEW.storage_state IS DISTINCT FROM OLD.storage_state
        OR NEW.budget_limit IS DISTINCT FROM OLD.budget_limit
        OR NEW.encrypted_title IS DISTINCT FROM OLD.encrypted_title
        OR NEW.encrypted_icon IS DISTINCT FROM OLD.encrypted_icon
        OR NEW.encrypted_category IS DISTINCT FROM OLD.encrypted_category
        OR NEW.encrypted_chat_summary IS DISTINCT FROM OLD.encrypted_chat_summary
        OR NEW.encrypted_chat_tags IS DISTINCT FROM OLD.encrypted_chat_tags
        OR NEW.encrypted_share_cta_text IS DISTINCT FROM OLD.encrypted_share_cta_text
        OR NEW.encrypted_shared_short_url IS DISTINCT FROM OLD.encrypted_shared_short_url
        OR NEW.encrypted_follow_up_request_suggestions IS DISTINCT FROM OLD.encrypted_follow_up_request_suggestions
        OR NEW.encrypted_suggested_followup_message IS DISTINCT FROM OLD.encrypted_suggested_followup_message
        OR NEW.encrypted_top_recommended_apps_for_chat IS DISTINCT FROM OLD.encrypted_top_recommended_apps_for_chat
        OR NEW.encrypted_recommendations IS DISTINCT FROM OLD.encrypted_recommendations
        OR NEW.encrypted_active_focus_id IS DISTINCT FROM OLD.encrypted_active_focus_id
        OR NEW.encrypted_focus_phase_state IS DISTINCT FROM OLD.encrypted_focus_phase_state
        OR NEW.encrypted_wellbeing_scores IS DISTINCT FROM OLD.encrypted_wellbeing_scores
        OR NEW.encrypted_auto_speak_response IS DISTINCT FROM OLD.encrypted_auto_speak_response THEN
        change_kinds := change_kinds | 1;
    END IF;
    PERFORM chat_sync_record(new_scope, NEW.id::text, NULL, change_kinds);
    RETURN NEW;
END;
$$;


--
-- Name: chat_sync_deletion_fence_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_deletion_fence_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM chat_sync_record(chat_sync_scope(NEW.hashed_user_id, NEW.hashed_team_id), NEW.chat_id::text, NULL, 32);
    RETURN NEW;
END;
$$;


--
-- Name: chat_sync_draft_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_draft_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE draft_row drafts;
BEGIN
    draft_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    IF NULLIF(draft_row.hashed_user_id, '') IS NOT NULL AND draft_row.chat_id IS NOT NULL THEN
        PERFORM chat_sync_record('user:' || draft_row.hashed_user_id, draft_row.chat_id, NULL, 16);
    END IF;
    RETURN draft_row;
END;
$$;


--
-- Name: chat_sync_due_soon_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_due_soon_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE source_row jsonb;
BEGIN
    source_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    IF NULLIF(source_row->>'hashed_user_id', '') IS NULL THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    IF TG_TABLE_NAME = 'user_app_settings_and_memories' AND (
        NULLIF(source_row->>'hashed_team_id', '') IS NOT NULL
        OR (source_row->>'app_id', source_row->>'item_type') NOT IN (
            ('events', 'saved_events'), ('travel', 'saved_connections'), ('travel', 'saved_stays'),
            ('home', 'saved_listings'), ('health', 'appointments'))) THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    PERFORM chat_sync_record('user:' || (source_row->>'hashed_user_id'), NULL, NULL, 512);
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: chat_sync_hashed_chat_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_hashed_chat_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE change_kinds integer := TG_ARGV[0]::integer;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        PERFORM chat_sync_record_hashed(OLD.hashed_chat_id, change_kinds);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.hashed_chat_id IS DISTINCT FROM OLD.hashed_chat_id) THEN
        PERFORM chat_sync_record_hashed(NEW.hashed_chat_id, change_kinds);
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: chat_sync_is_uuid(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_is_uuid(value text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
    SELECT value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$_$;


--
-- Name: chat_sync_last_opened_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_last_opened_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE opened text; lookup_scope text; account_scope text; account_revision bigint;
BEGIN
    opened := regexp_replace(COALESCE(NEW.last_opened, ''), '^.*/', '');
    account_scope := 'user:' || encode(digest(NEW.id::text, 'sha256'), 'hex');
    IF NOT COALESCE(chat_sync_is_uuid(opened), false) THEN
        PERFORM chat_sync_record(account_scope, NULL, NULL, 256);
        RETURN NEW;
    END IF;
    opened := lower(opened);
    PERFORM chat_sync_record(account_scope, opened, NULL, 256);
    SELECT chat_sync_scope(hashed_user_id, hashed_team_id) INTO lookup_scope
      FROM chats c WHERE c.id = opened::uuid AND c.storage_state IS DISTINCT FROM 'deleting'
        AND NOT EXISTS (SELECT 1 FROM chat_recovery_chat_deletion_fences f WHERE f.id = c.id)
        AND (
            (NULLIF(c.hashed_team_id, '') IS NULL AND c.hashed_user_id = substring(account_scope FROM 6))
            OR (
                EXISTS (SELECT 1 FROM team_memberships m
                  WHERE m.hashed_team_id = c.hashed_team_id
                    AND m.hashed_user_id = substring(account_scope FROM 6) AND m.status = 'active')
                AND (c.chat_visibility IS DISTINCT FROM 'direct'
                    OR c.participant_user_hashes::jsonb @> jsonb_build_array(substring(account_scope FROM 6)))
            )
        );
    IF lookup_scope IS NULL THEN RETURN NEW; END IF;
    SELECT revision INTO account_revision FROM chat_sync_clocks WHERE scope = account_scope;
    INSERT INTO chat_sync_opened_chats(user_scope, chat_scope, chat_id, revision)
      VALUES (account_scope, lookup_scope, opened, account_revision)
      ON CONFLICT (user_scope, chat_scope, chat_id) DO UPDATE SET revision = EXCLUDED.revision;
    -- Allow recently deleted/revoked entries to be skipped at read time.
    DELETE FROM chat_sync_opened_chats AS retained
      WHERE retained.user_scope = account_scope AND retained.chat_scope = lookup_scope
        AND retained.chat_id IN (
            SELECT chat_id FROM chat_sync_opened_chats
              WHERE user_scope = account_scope AND chat_scope = lookup_scope
              ORDER BY revision DESC, chat_id OFFSET 32
        );
    RETURN NEW;
END;
$$;


--
-- Name: chat_sync_message_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_message_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE changed_chat text; target record;
BEGIN
    changed_chat := CASE WHEN TG_OP = 'DELETE' THEN OLD.chat_id ELSE NEW.chat_id END;
    IF changed_chat IS NOT NULL AND chat_sync_is_uuid(changed_chat) THEN
        SELECT id, hashed_user_id, hashed_team_id INTO target FROM chats WHERE id = changed_chat::uuid;
        IF FOUND THEN
            PERFORM chat_sync_record(chat_sync_scope(target.hashed_user_id, target.hashed_team_id),
                                     target.id::text, NULL, 2);
        END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: chat_sync_record(text, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_record(scope_key text, changed_chat_id text, changed_hash text, change_kinds integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE next_revision bigint; dedupe_key text;
BEGIN
    IF scope_key IS NULL OR change_kinds IS NULL OR change_kinds = 0 THEN RETURN; END IF;
    -- Bulk statements (deleting a long transcript) repeat the same change; the
    -- transaction commits atomically, so one row describes all of them.
    dedupe_key := scope_key || '|' || COALESCE(changed_chat_id, changed_hash, '') || '|' || change_kinds;
    IF current_setting('openmates.chat_sync_last', true) = dedupe_key THEN RETURN; END IF;
    PERFORM set_config('openmates.chat_sync_last', dedupe_key, true);
    INSERT INTO chat_sync_clocks(scope, revision) VALUES (scope_key, 1)
    ON CONFLICT (scope) DO UPDATE SET revision = chat_sync_clocks.revision + 1
    RETURNING revision INTO next_revision;
    INSERT INTO chat_sync_changes(scope, revision, chat_id, hashed_chat_id, kinds)
    VALUES (scope_key, next_revision, changed_chat_id,
            COALESCE(changed_hash, CASE WHEN changed_chat_id IS NULL THEN NULL
                     ELSE encode(digest(changed_chat_id, 'sha256'), 'hex') END),
            change_kinds);
    PERFORM pg_notify('openmates_chat_sync', scope_key || '|' || next_revision);
END;
$$;


--
-- Name: chat_sync_record_hashed(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_record_hashed(chat_hash text, change_kinds integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE target record;
BEGIN
    IF chat_hash IS NULL OR chat_hash = '' THEN RETURN; END IF;
    SELECT id, hashed_user_id, hashed_team_id INTO target FROM chats
    WHERE encode(digest(id::text, 'sha256'), 'hex') = chat_hash LIMIT 1;
    -- A wrapper/embed written before its chat row is covered by the chat insert.
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM chat_sync_record(chat_sync_scope(target.hashed_user_id, target.hashed_team_id),
                             target.id::text, chat_hash, change_kinds);
END;
$$;


--
-- Name: chat_sync_scope(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.chat_sync_scope(owner_hash text, team_hash text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
    SELECT CASE
        WHEN NULLIF(team_hash, '') IS NOT NULL THEN 'team:' || team_hash
        WHEN NULLIF(owner_hash, '') IS NOT NULL THEN 'personal:' || owner_hash
        ELSE NULL END;
$$;


--
-- Name: delete_account_chat_key_backup_with_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_account_chat_key_backup_with_user() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM account_chat_keys
    WHERE hashed_user_id = encode(digest(OLD.id::text, 'sha256'), 'hex');
    RETURN OLD;
END;
$$;


--
-- Name: delete_user_task_activity_with_task(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_user_task_activity_with_task() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM user_task_activity WHERE task_id = OLD.task_id;
    RETURN OLD;
END;
$$;


--
-- Name: enforce_chat_graph_storage_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_chat_graph_storage_state() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  target_chat_id text;
  root_chat_id uuid;
  root_storage_state text;
BEGIN
  target_chat_id := NEW.chat_id::text;
  WITH RECURSIVE lineage AS (
    SELECT id, parent_id, storage_state
    FROM chats
    WHERE id::text = target_chat_id
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.storage_state
    FROM chats parent
    JOIN lineage child ON parent.id = child.parent_id
  )
  SELECT id INTO root_chat_id FROM lineage WHERE parent_id IS NULL LIMIT 1;
  SELECT storage_state INTO root_storage_state
  FROM chats WHERE id = root_chat_id FOR SHARE;
  IF root_storage_state IN ('archiving', 'cold', 'deleting') THEN
    RAISE EXCEPTION 'chat_graph_storage_transition';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: enforce_hashed_chat_graph_storage_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_hashed_chat_graph_storage_state() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  root_chat_id uuid;
  root_storage_state text;
BEGIN
  IF NEW.hashed_chat_id IS NULL THEN
    RETURN NEW;
  END IF;
  WITH RECURSIVE lineage AS (
    SELECT id, parent_id, storage_state
    FROM chats
    WHERE encode(digest(id::text, 'sha256'), 'hex') = NEW.hashed_chat_id
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.storage_state
    FROM chats parent
    JOIN lineage child ON parent.id = child.parent_id
  )
  SELECT id INTO root_chat_id FROM lineage WHERE parent_id IS NULL LIMIT 1;
  SELECT storage_state INTO root_storage_state
  FROM chats WHERE id = root_chat_id FOR SHARE;
  IF root_storage_state IN ('archiving', 'cold', 'deleting') THEN
    RAISE EXCEPTION 'chat_graph_storage_transition';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: enforce_sub_chat_storage_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_sub_chat_storage_state() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  root_chat_id uuid;
  root_storage_state text;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  WITH RECURSIVE lineage AS (
    SELECT id, parent_id, storage_state FROM chats WHERE id = NEW.parent_id
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.storage_state
    FROM chats parent
    JOIN lineage child ON parent.id = child.parent_id
  )
  SELECT id INTO root_chat_id FROM lineage WHERE parent_id IS NULL LIMIT 1;
  SELECT storage_state INTO root_storage_state
  FROM chats WHERE id = root_chat_id FOR SHARE;
  IF root_storage_state IN ('archiving', 'cold', 'deleting') THEN
    RAISE EXCEPTION 'chat_graph_storage_transition';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_account_chat_deletion_project_refs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_account_chat_deletion_project_refs() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.storage_state = 'deleting' AND OLD.storage_state IS DISTINCT FROM 'deleting'
      AND NEW.hashed_team_id IS NULL AND EXISTS (
        SELECT 1 FROM project_items item
        WHERE item.item_type = 'chat'
          AND item.target_id_hash = encode(digest(NEW.id::text, 'sha256'), 'hex')
          AND item.deleted_target_state IS NULL
          AND (item.hashed_team_id IS NOT NULL
               OR item.hashed_user_id IS DISTINCT FROM NEW.hashed_user_id)
      ) THEN
    RAISE EXCEPTION 'account_chat_has_surviving_project_reference' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_account_embed_deletion_project_refs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_account_embed_deletion_project_refs() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM project_items item
    WHERE item.item_type = 'embed'
      AND item.target_id_hash = encode(digest(OLD.embed_id, 'sha256'), 'hex')
      AND item.deleted_target_state IS NULL
      AND (item.hashed_team_id IS NOT NULL
           OR item.hashed_user_id IS DISTINCT FROM OLD.hashed_user_id)
  ) OR EXISTS (
    SELECT 1 FROM project_items item
    WHERE item.item_type = 'embed'
      AND item.target_id_hash = encode(digest(OLD.embed_id, 'sha256'), 'hex')
      AND item.deleted_target_state IS NULL
      AND item.hashed_team_id IS NULL
      AND item.hashed_user_id = OLD.hashed_user_id
      AND NOT EXISTS (
        SELECT 1 FROM chat_recovery_account_fences account_fence
        WHERE account_fence.id = OLD.hashed_user_id
      )
  ) THEN
    RAISE EXCEPTION 'account_embed_has_surviving_project_reference' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM embed_keys wrapper
    WHERE wrapper.hashed_embed_id = encode(digest(OLD.embed_id, 'sha256'), 'hex')
      AND (
        (wrapper.key_type = 'master' AND wrapper.hashed_user_id = OLD.hashed_user_id)
        OR (wrapper.key_type = 'chat' AND wrapper.hashed_team_id IS NULL
            AND wrapper.hashed_project_id IS NULL AND wrapper.hashed_plan_id IS NULL
            AND EXISTS (
              SELECT 1 FROM chats chat
              WHERE encode(digest(chat.id::text, 'sha256'), 'hex') = wrapper.hashed_chat_id
                AND chat.hashed_user_id = OLD.hashed_user_id
                AND chat.hashed_team_id IS NULL
            ))
        OR (wrapper.key_type = 'chat'
            AND wrapper.hashed_project_id IS NULL AND wrapper.hashed_plan_id IS NULL
            AND EXISTS (
              SELECT 1 FROM chats retiring_chat
              WHERE encode(digest(retiring_chat.id::text, 'sha256'), 'hex') = wrapper.hashed_chat_id
                AND retiring_chat.storage_state = 'deleting'
                AND (wrapper.hashed_team_id IS NULL
                     OR wrapper.hashed_team_id = retiring_chat.hashed_team_id)
            ))
      ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'account_embed_has_surviving_key_wrapper' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;


--
-- Name: guard_account_upload_deletion_project_refs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_account_upload_deletion_project_refs() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM project_items item
    WHERE item.item_type = 'upload'
      AND item.target_id_hash IN (
        encode(digest(OLD.id::text, 'sha256'), 'hex'),
        encode(digest(OLD.embed_id, 'sha256'), 'hex'))
      AND item.deleted_target_state IS NULL
      AND (item.hashed_team_id IS NOT NULL
           OR item.hashed_user_id IS DISTINCT FROM encode(digest(OLD.user_id, 'sha256'), 'hex'))
  ) THEN
    RAISE EXCEPTION 'account_upload_has_surviving_project_reference' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;


--
-- Name: guard_embed_key_parent_deletion(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_embed_key_parent_deletion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_ids uuid[];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.hashed_embed_id IS NOT DISTINCT FROM OLD.hashed_embed_id AND
       NEW.key_type IS NOT DISTINCT FROM OLD.key_type AND
       NEW.hashed_user_id IS NOT DISTINCT FROM OLD.hashed_user_id AND
       NEW.hashed_chat_id IS NOT DISTINCT FROM OLD.hashed_chat_id AND
       NEW.hashed_team_id IS NOT DISTINCT FROM OLD.hashed_team_id AND
       NEW.hashed_project_id IS NOT DISTINCT FROM OLD.hashed_project_id AND
       NEW.hashed_plan_id IS NOT DISTINCT FROM OLD.hashed_plan_id THEN
      RETURN NEW;
    END IF;
  END IF;
  SELECT array_agg(id) INTO target_ids FROM (
    SELECT id FROM embeds
    WHERE encode(digest(embed_id, 'sha256'), 'hex') = NEW.hashed_embed_id
    FOR UPDATE
  ) AS matching_embeds;
  IF COALESCE(array_length(target_ids, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'embed_key_parent_unavailable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_project_item_chat_target_deletion(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_project_item_chat_target_deletion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_state text;
BEGIN
  IF NEW.item_type <> 'chat' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.item_type IS NOT DISTINCT FROM OLD.item_type AND
       NEW.target_id_hash IS NOT DISTINCT FROM OLD.target_id_hash AND
       NEW.hashed_user_id IS NOT DISTINCT FROM OLD.hashed_user_id AND
       NEW.hashed_team_id IS NOT DISTINCT FROM OLD.hashed_team_id AND
       NEW.deleted_target_state IS NOT DISTINCT FROM OLD.deleted_target_state THEN
      RETURN NEW;
    END IF;
  END IF;
  SELECT storage_state INTO target_state FROM chats
  WHERE encode(digest(id::text, 'sha256'), 'hex') = NEW.target_id_hash
  FOR UPDATE;
  IF NOT FOUND OR target_state = 'deleting' THEN
    RAISE EXCEPTION 'project_chat_target_unavailable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_project_item_embed_target_deletion(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_project_item_embed_target_deletion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_ids uuid[];
BEGIN
  IF NEW.item_type <> 'embed' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.item_type IS NOT DISTINCT FROM OLD.item_type AND
       NEW.target_id_hash IS NOT DISTINCT FROM OLD.target_id_hash AND
       NEW.hashed_user_id IS NOT DISTINCT FROM OLD.hashed_user_id AND
       NEW.hashed_team_id IS NOT DISTINCT FROM OLD.hashed_team_id AND
       NEW.deleted_target_state IS NOT DISTINCT FROM OLD.deleted_target_state THEN
      RETURN NEW;
    END IF;
  END IF;
  SELECT array_agg(id) INTO target_ids FROM (
    SELECT id FROM embeds
    WHERE encode(digest(embed_id, 'sha256'), 'hex') = NEW.target_id_hash
    FOR UPDATE
  ) AS matching_embeds;
  IF COALESCE(array_length(target_ids, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'project_embed_target_unavailable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_project_item_upload_target_deletion(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_project_item_upload_target_deletion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target_ids uuid[];
BEGIN
  IF NEW.item_type <> 'upload' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.item_type IS NOT DISTINCT FROM OLD.item_type AND
       NEW.target_id_hash IS NOT DISTINCT FROM OLD.target_id_hash AND
       NEW.hashed_user_id IS NOT DISTINCT FROM OLD.hashed_user_id AND
       NEW.hashed_team_id IS NOT DISTINCT FROM OLD.hashed_team_id AND
       NEW.deleted_target_state IS NOT DISTINCT FROM OLD.deleted_target_state THEN
      RETURN NEW;
    END IF;
  END IF;
  SELECT array_agg(id) INTO target_ids FROM (
    SELECT id FROM upload_files
    WHERE encode(digest(id::text, 'sha256'), 'hex') = NEW.target_id_hash
       OR encode(digest(embed_id, 'sha256'), 'hex') = NEW.target_id_hash
    FOR UPDATE
  ) AS matching_uploads;
  IF COALESCE(array_length(target_ids, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'project_upload_target_unavailable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: guard_task_conversation_replacement(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_task_conversation_replacement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE previous_owner text; next_owner text;
BEGIN
    IF NEW.external_chat_provider IS NOT NULL THEN
        -- Fence a new claim against a concurrently committed deletion receipt.
        PERFORM pg_advisory_xact_lock(hashtextextended(
            (CASE WHEN NEW.hashed_team_id IS NOT NULL THEN 'team:' || NEW.hashed_team_id ELSE 'personal:' || NEW.hashed_user_id END)
            || ':' || NEW.external_chat_provider || ':' || NEW.external_chat_lookup_hash, 0));
    END IF;
    IF NEW.external_chat_provider IS NOT NULL AND EXISTS (
        SELECT 1 FROM task_external_chat_deletions d
        WHERE d.scope = CASE WHEN NEW.hashed_team_id IS NOT NULL THEN 'team:' || NEW.hashed_team_id ELSE 'personal:' || NEW.hashed_user_id END
          AND d.provider = NEW.external_chat_provider AND d.lookup_hash = NEW.external_chat_lookup_hash
    ) THEN
        RAISE EXCEPTION 'TASK_CHAT_DELETED' USING ERRCODE = '23514';
    END IF;
    IF NEW.primary_chat_id IS NOT NULL AND NEW.external_chat_provider IS NOT NULL THEN
        RAISE EXCEPTION 'TASK_MULTIPLE_CONVERSATIONS' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'blocked' AND NEW.assignee_identity = 'codex'
        AND NEW.blocked_reason_code = 'external_dependency'
        AND NEW.encrypted_blocked_reason IS NULL AND NEW.plan_id IS NULL
        AND EXISTS (SELECT 1 FROM user_work_dependencies d WHERE d.source_kind = 'task' AND d.source_id = NEW.task_id) THEN
        IF NOT EXISTS (
            SELECT 1 FROM user_work_dependencies d
            LEFT JOIN user_tasks target ON d.target_kind = 'task' AND target.task_id = d.target_id
            WHERE d.source_kind = 'task' AND d.source_id = NEW.task_id
              AND (d.target_kind <> 'task' OR target.task_id IS NULL OR target.status <> 'done'
                OR target.hashed_team_id IS DISTINCT FROM NEW.hashed_team_id
                OR (NEW.hashed_team_id IS NULL AND target.hashed_user_id IS DISTINCT FROM NEW.hashed_user_id))
        ) THEN
            NEW.status := 'todo'; NEW.queue_state := 'none';
            NEW.blocked_reason_code := NULL; NEW.ai_execution_state := NULL;
        END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
    previous_owner := COALESCE('openmates:' || OLD.primary_chat_id::text,
        OLD.external_chat_provider || ':' || OLD.external_chat_lookup_hash);
    next_owner := COALESCE('openmates:' || NEW.primary_chat_id::text,
        NEW.external_chat_provider || ':' || NEW.external_chat_lookup_hash);
    IF previous_owner IS NOT NULL AND next_owner IS NOT NULL AND previous_owner <> next_owner THEN
        RAISE EXCEPTION 'TASK_ALREADY_LINKED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: personal_privacy_generation_reset(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.personal_privacy_generation_reset() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.generation <= OLD.generation THEN NEW.epoch := gen_random_uuid(); END IF;
  RETURN NEW;
END $$;


--
-- Name: personal_privacy_memories_truncated(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.personal_privacy_memories_truncated() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE personal_privacy_generations SET epoch = gen_random_uuid(), generation = 0;
  RETURN NULL;
END $$;


--
-- Name: personal_privacy_memory_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.personal_privacy_memory_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE old_owner text; new_owner text;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.hashed_team_id IS NULL THEN old_owner := OLD.hashed_user_id; END IF;
  IF TG_OP <> 'DELETE' AND NEW.hashed_team_id IS NULL THEN new_owner := NEW.hashed_user_id; END IF;
  -- Deterministic order prevents owner-transfer lock inversion.
  IF old_owner IS NOT NULL AND new_owner IS NOT NULL AND old_owner <> new_owner THEN
    PERFORM bump_personal_privacy_generation(LEAST(old_owner, new_owner));
    PERFORM bump_personal_privacy_generation(GREATEST(old_owner, new_owner));
  ELSE
    PERFORM bump_personal_privacy_generation(COALESCE(new_owner, old_owner));
  END IF;
  RETURN NULL;
END $$;


--
-- Name: personal_privacy_settings_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.personal_privacy_settings_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.encrypted_settings IS DISTINCT FROM OLD.encrypted_settings THEN
    PERFORM bump_personal_privacy_generation(encode(digest(NEW.id::text, 'sha256'), 'hex'));
  END IF;
  RETURN NULL;
END $$;


--
-- Name: project_task_sync_activity_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.project_task_sync_activity_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE task_record jsonb; activity_record jsonb;
BEGIN
    activity_record := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    SELECT to_jsonb(t) INTO task_record FROM user_tasks t
    WHERE t.task_id = activity_record->>'task_id';
    PERFORM record_project_task_sync_change(task_record);
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: project_task_sync_dependency_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.project_task_sync_dependency_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE task_record jsonb; edge jsonb;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.source_kind = 'task' THEN
        SELECT to_jsonb(t) INTO task_record FROM user_tasks t WHERE t.task_id = OLD.source_id;
        PERFORM record_project_task_sync_change(task_record);
    END IF;
    edge := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    IF edge->>'source_kind' = 'task' THEN
        SELECT to_jsonb(t) INTO task_record FROM user_tasks t WHERE t.task_id = edge->>'source_id';
        PERFORM record_project_task_sync_change(task_record);
        PERFORM release_task_dependency_wait(edge->>'source_id');
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: project_task_sync_task_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.project_task_sync_task_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE dependent jsonb; changed_id text;
BEGIN
    changed_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.task_id ELSE NEW.task_id END;
    IF TG_OP = 'UPDATE' AND OLD.primary_chat_id IS NOT NULL AND NEW.primary_chat_id IS NULL THEN
        DELETE FROM user_task_key_wrappers WHERE key_type = 'chat'
            AND hashed_task_id = encode(digest(NEW.task_id, 'sha256'), 'hex')
            AND hashed_chat_id = encode(digest(OLD.primary_chat_id::text, 'sha256'), 'hex');
        DELETE FROM user_task_execution_contexts
            WHERE hashed_task_id = encode(digest(NEW.task_id, 'sha256'), 'hex')
              AND hashed_chat_id = encode(digest(OLD.primary_chat_id::text, 'sha256'), 'hex');
    END IF;
    -- Refresh dependent Task rows as well, so their embedded dependency states
    -- change without a worker fetching each dependency separately.
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
        FOR dependent IN SELECT to_jsonb(t) FROM user_tasks t
            JOIN user_work_dependencies d ON d.source_id = t.task_id AND d.source_kind = 'task'
            WHERE d.target_kind = 'task' AND d.target_id = changed_id
            ORDER BY t.task_id
        LOOP
            PERFORM record_project_task_sync_change(dependent);
            PERFORM release_task_dependency_wait(dependent->>'task_id');
        END LOOP;
    END IF;
    IF TG_OP = 'DELETE' THEN
        PERFORM record_project_task_sync_change(to_jsonb(OLD));
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND (OLD.hashed_user_id IS DISTINCT FROM NEW.hashed_user_id
        OR OLD.hashed_team_id IS DISTINCT FROM NEW.hashed_team_id) THEN
        -- The former workspace must receive a removal even after the record
        -- becomes inaccessible there. Never leave moved content in its cache.
        PERFORM record_project_task_sync_change(to_jsonb(OLD));
    END IF;
    PERFORM record_project_task_sync_change(to_jsonb(NEW),
        CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD)->'linked_project_hashes' ELSE '[]'::jsonb END);
    RETURN NEW;
END;
$$;


--
-- Name: project_task_sync_wrapper_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.project_task_sync_wrapper_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE task_record jsonb; old_hash text; new_hash text;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_hash := OLD.hashed_task_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_hash := NEW.hashed_task_id; END IF;
    FOR task_record IN SELECT to_jsonb(t) FROM user_tasks t
        WHERE encode(digest(t.task_id, 'sha256'), 'hex') IN (old_hash, new_hash)
        ORDER BY t.task_id
    LOOP
        PERFORM record_project_task_sync_change(task_record);
    END LOOP;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;


--
-- Name: record_project_task_sync_change(jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_project_task_sync_change(task_record jsonb, previous_projects jsonb DEFAULT '[]'::jsonb) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    scope_key text;
    next_revision bigint;
    projects jsonb;
BEGIN
    IF task_record IS NULL OR task_record->>'task_id' IS NULL THEN RETURN; END IF;
    scope_key := CASE WHEN task_record->>'hashed_team_id' IS NOT NULL
        THEN 'team:' || (task_record->>'hashed_team_id')
        ELSE 'personal:' || (task_record->>'hashed_user_id') END;
    IF scope_key IS NULL THEN RETURN; END IF;
    SELECT COALESCE(jsonb_agg(DISTINCT value), '[]'::jsonb) INTO projects
    FROM jsonb_array_elements(COALESCE(NULLIF(task_record->'linked_project_hashes', 'null'::jsonb), '[]'::jsonb)
                             || COALESCE(NULLIF(previous_projects, 'null'::jsonb), '[]'::jsonb));
    INSERT INTO project_task_sync_clocks(scope, revision) VALUES(scope_key, 1)
    ON CONFLICT(scope) DO UPDATE SET revision = project_task_sync_clocks.revision + 1
    RETURNING revision INTO next_revision;
    INSERT INTO project_task_sync_changes(scope, revision, task_id, project_hashes)
    VALUES(scope_key, next_revision, task_record->>'task_id', projects);
    -- PostgreSQL delivers this hint only after commit. Replay remains durable
    -- if the receiver is offline, restarts, or loses a hint.
    PERFORM pg_notify('openmates_task_sync', scope_key);
END;
$$;


--
-- Name: record_user_task_lifecycle_activity(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_user_task_lifecycle_activity() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO user_task_activity (
            id, task_id, hashed_task_id, entry_id, hashed_user_id, hashed_team_id,
            kind, actor_type, event_type, source_surface, previous_status,
            next_status, created_at, embed_refs
        ) VALUES (
            gen_random_uuid(), NEW.task_id, encode(digest(NEW.task_id, 'sha256'), 'hex'), gen_random_uuid()::text,
            NEW.hashed_user_id, NEW.hashed_team_id, 'lifecycle_update', 'system',
            'created', 'system', NULL, NEW.status, NEW.created_at, '[]'::json
        );
    ELSIF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO user_task_activity (
            id, task_id, hashed_task_id, entry_id, hashed_user_id, hashed_team_id,
            kind, actor_type, event_type, source_surface, previous_status,
            next_status, created_at, embed_refs
        ) VALUES (
            gen_random_uuid(), NEW.task_id, encode(digest(NEW.task_id, 'sha256'), 'hex'), gen_random_uuid()::text,
            NEW.hashed_user_id, NEW.hashed_team_id, 'lifecycle_update', 'system',
            'status', 'system', OLD.status, NEW.status, NEW.updated_at, '[]'::json
        );
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: release_task_dependency_wait(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_task_dependency_wait(waiting_task_id text) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    UPDATE user_tasks t SET status = 'todo', queue_state = 'none',
        blocked_reason_code = NULL, ai_execution_state = NULL,
        version = version + 1, updated_at = extract(epoch FROM now())::bigint
    WHERE t.task_id = waiting_task_id AND t.status = 'blocked'
      AND t.assignee_type = 'external_ai' AND t.assignee_identity = 'codex'
      AND t.external_chat_provider = 'codex'
      AND t.blocked_reason_code = 'external_dependency'
      AND t.encrypted_blocked_reason IS NULL AND t.plan_id IS NULL
      AND EXISTS (SELECT 1 FROM user_work_dependencies d WHERE d.source_kind = 'task' AND d.source_id = t.task_id)
      AND NOT EXISTS (
        SELECT 1 FROM user_work_dependencies d
        LEFT JOIN user_tasks target ON d.target_kind = 'task' AND target.task_id = d.target_id
        WHERE d.source_kind = 'task' AND d.source_id = t.task_id
          AND (d.target_kind <> 'task' OR target.task_id IS NULL OR target.status <> 'done'
            OR target.hashed_team_id IS DISTINCT FROM t.hashed_team_id
            OR (t.hashed_team_id IS NULL AND target.hashed_user_id IS DISTINCT FROM t.hashed_user_id))
      );
END;
$$;


--
-- Name: sync_project_specification_scope(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_project_specification_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE project_hash text := encode(sha256(convert_to(NEW.project_id, 'UTF8')), 'hex');
BEGIN
    UPDATE public.user_specifications AS s
    SET hashed_user_id = NEW.hashed_user_id, hashed_team_id = NEW.hashed_team_id,
        key_wrappers = CASE WHEN NEW.hashed_team_id IS NOT NULL THEN
            (SELECT COALESCE(jsonb_agg(wrapper), '[]'::jsonb)
             FROM jsonb_array_elements(s.key_wrappers::jsonb) AS wrapper
             WHERE wrapper->>'key_type' = 'project'
               AND wrapper->>'hashed_project_id' = project_hash)
            ELSE s.key_wrappers::jsonb END
    WHERE s.home_project_hash = project_hash;
    UPDATE public.user_specification_revisions
    SET hashed_user_id = NEW.hashed_user_id, hashed_team_id = NEW.hashed_team_id
    WHERE home_project_hash = project_hash;
    RETURN NEW;
END;
$$;


--
-- Name: unlink_work_on_chat_deletion(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unlink_work_on_chat_deletion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    UPDATE user_tasks SET primary_chat_id = NULL, hashed_primary_chat_id = NULL,
        status = CASE WHEN status = 'in_progress' THEN 'todo' ELSE status END,
        queue_state = 'none', ai_execution_state = NULL,
        version = version + 1, updated_at = extract(epoch FROM now())::bigint
    WHERE primary_chat_id = OLD.id;
    UPDATE user_plans SET primary_chat_id = NULL, hashed_primary_chat_id = NULL,
        status = CASE WHEN status IN ('active', 'executing', 'running_checks', 'blocked')
            THEN 'awaiting_confirmation' ELSE status END,
        continuation_state = 'paused', version = version + 1,
        updated_at = extract(epoch FROM now())::bigint
    WHERE primary_chat_id = OLD.id;
    DELETE FROM user_task_execution_contexts WHERE hashed_chat_id = encode(digest(OLD.id::text, 'sha256'), 'hex');
    DELETE FROM user_plan_execution_contexts WHERE hashed_primary_chat_id = encode(digest(OLD.id::text, 'sha256'), 'hex');
    DELETE FROM user_task_key_wrappers WHERE key_type = 'chat' AND hashed_chat_id = encode(digest(OLD.id::text, 'sha256'), 'hex');
    DELETE FROM user_plan_key_wrappers WHERE key_type = 'chat' AND hashed_chat_id = encode(digest(OLD.id::text, 'sha256'), 'hex');
    RETURN OLD;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_chat_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_chat_keys (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    key_id character varying(255) DEFAULT NULL::character varying,
    public_key character varying(255) DEFAULT NULL::character varying,
    encrypted_private_key text,
    algorithm character varying(255) DEFAULT NULL::character varying,
    version integer,
    pq_key_id character varying(255) DEFAULT NULL::character varying,
    pq_public_key text,
    pq_encrypted_seed text,
    pq_algorithm character varying(255) DEFAULT NULL::character varying,
    legacy_reader_seen_at integer
);


--
-- Name: account_contact_emails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_contact_emails (
    id uuid NOT NULL,
    user_id character varying(255) DEFAULT NULL::character varying,
    hashed_email character varying(255) DEFAULT NULL::character varying,
    encrypted_email_address character varying(255) DEFAULT NULL::character varying,
    purpose character varying(255) DEFAULT 'account_lifecycle'::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    verified_at timestamp without time zone,
    backfilled_at timestamp without time zone,
    last_seen_brevo_at timestamp without time zone,
    last_used_at timestamp without time zone,
    metadata json
);


--
-- Name: account_export_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_export_jobs (
    id uuid NOT NULL,
    export_id character varying(255) DEFAULT NULL::character varying,
    schema_version character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    selected_domains json,
    default_domains json,
    advanced_optional_domains json,
    filters json,
    format character varying(255) DEFAULT NULL::character varying,
    progress json,
    chunks json,
    domain_results json,
    failures json,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    expires_at timestamp without time zone,
    accepted_partial_at timestamp without time zone,
    completed_at timestamp without time zone
);


--
-- Name: account_export_parts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_export_parts (
    id uuid NOT NULL,
    export_id character varying(255) DEFAULT NULL::character varying,
    chunk_id character varying(255) DEFAULT NULL::character varying,
    part_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    domain character varying(255) DEFAULT NULL::character varying,
    sequence integer,
    status character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT NULL::character varying,
    payload json,
    payload_bytes integer,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: account_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_imports (
    id uuid NOT NULL,
    user_id uuid,
    import_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    processing_mode character varying(255) DEFAULT NULL::character varying,
    imported_chat_ids json,
    source_fingerprints json,
    encrypted_record_counts json,
    failures json,
    credits_reserved integer,
    credits_charged integer,
    credits_released integer,
    last_scan_sequence integer,
    last_scan_batch_id character varying(255) DEFAULT NULL::character varying,
    last_scan_request_hash character varying(255) DEFAULT NULL::character varying,
    last_sanitized_hash character varying(255) DEFAULT NULL::character varying,
    last_compression_sequence integer,
    last_compression_batch_id character varying(255) DEFAULT NULL::character varying,
    last_compression_request_hash character varying(255) DEFAULT NULL::character varying,
    usage json,
    retryable_failure character varying(255) DEFAULT NULL::character varying,
    billing_finalized boolean,
    completion_result json,
    source character varying(255) DEFAULT NULL::character varying,
    selected_fingerprints json,
    preview_fingerprints json,
    estimated_credits integer,
    reservation_expires_at timestamp without time zone,
    reserved_chat_count integer,
    estimated_tokens_by_fingerprint json,
    chat_scan_state json,
    scan_batch_state json,
    compression_summary_hashes json,
    compression_acknowledged_fingerprints json,
    compression_required json,
    persisted_chat_ids json,
    persisted_fingerprints json,
    server_content_fingerprints json,
    server_duplicate_fingerprints json,
    prior_server_content_fingerprints json,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: account_recovery_resets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_recovery_resets (
    id uuid NOT NULL,
    user_id uuid,
    hashed_email character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 0,
    requested_at timestamp without time zone,
    due_at timestamp without time zone,
    cancelled_at timestamp without time zone,
    completed_at timestamp without time zone
);


--
-- Name: anonymous_free_usage_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.anonymous_free_usage_budget (
    id character varying(255) NOT NULL,
    enabled boolean DEFAULT false,
    monthly_budget_credits integer DEFAULT 0,
    daily_hard_cap_percent integer DEFAULT 5,
    weekly_cap_percent integer DEFAULT 25,
    per_identity_daily_cap_credits integer DEFAULT 400,
    daily_used_credits integer DEFAULT 0,
    weekly_used_credits integer DEFAULT 0,
    monthly_used_credits integer DEFAULT 0,
    daily_window_date character varying(255) DEFAULT NULL::character varying,
    weekly_window_start character varying(255) DEFAULT NULL::character varying,
    monthly_window_month character varying(255) DEFAULT NULL::character varying,
    updated_by_admin_user_id character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: anonymous_free_usage_identity_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.anonymous_free_usage_identity_daily (
    id uuid NOT NULL,
    identity_hash character varying(255) DEFAULT NULL::character varying,
    window_date character varying(255) DEFAULT NULL::character varying,
    used_credits integer DEFAULT 0,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: anonymous_free_usage_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.anonymous_free_usage_reservations (
    id uuid NOT NULL,
    request_id character varying(255) DEFAULT NULL::character varying,
    parent_request_id character varying(255) DEFAULT NULL::character varying,
    charge_id character varying(255) DEFAULT NULL::character varying,
    local_id_hash character varying(255) DEFAULT NULL::character varying,
    ip_hash character varying(255) DEFAULT NULL::character varying,
    reserved_credits integer DEFAULT 0,
    checkpoint_credits integer,
    finalized_credits integer DEFAULT 0,
    status character varying(255) DEFAULT NULL::character varying,
    release_reason character varying(255) DEFAULT NULL::character varying,
    daily_window_date character varying(255) DEFAULT NULL::character varying,
    weekly_window_start character varying(255) DEFAULT NULL::character varying,
    monthly_window_month character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    expires_at timestamp without time zone
);


--
-- Name: api_key_devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_devices (
    id uuid NOT NULL,
    api_key_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    device_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_anonymized_ip character varying(255) DEFAULT NULL::character varying,
    encrypted_country_code character varying(255) DEFAULT NULL::character varying,
    encrypted_region character varying(255) DEFAULT NULL::character varying,
    encrypted_city character varying(255) DEFAULT NULL::character varying,
    encrypted_device_name character varying(255) DEFAULT NULL::character varying,
    approved_at character varying(255) DEFAULT NULL::character varying,
    first_access_at character varying(255) DEFAULT NULL::character varying,
    last_access_at character varying(255) DEFAULT NULL::character varying,
    encrypted_access_type character varying(255) DEFAULT NULL::character varying,
    encrypted_machine_identifier character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_keys (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    key_hash character varying(255) DEFAULT NULL::character varying,
    credential_version integer,
    resource_key_grants json,
    encrypted_key_prefix character varying(255) DEFAULT NULL::character varying,
    encrypted_name character varying(255) DEFAULT NULL::character varying,
    full_access boolean DEFAULT true,
    scopes json,
    credit_limit json,
    expires_at character varying(255) DEFAULT NULL::character varying,
    last_used_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: app_analytics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_analytics (
    id uuid NOT NULL,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    model_used character varying(255) DEFAULT NULL::character varying,
    focus_mode_id character varying(255) DEFAULT NULL::character varying,
    settings_memory_type character varying(255) DEFAULT NULL::character varying,
    "timestamp" integer
);


--
-- Name: app_analytics_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_analytics_daily (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    model_used character varying(255) DEFAULT NULL::character varying,
    focus_mode_id character varying(255) DEFAULT NULL::character varying,
    settings_memory_type character varying(255) DEFAULT NULL::character varying,
    count integer DEFAULT 0,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: apple_iap_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.apple_iap_transactions (
    id uuid NOT NULL,
    transaction_id character varying(255) DEFAULT NULL::character varying,
    original_transaction_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    product_id character varying(255) DEFAULT NULL::character varying,
    credits integer,
    environment character varying(255) DEFAULT NULL::character varying,
    processed_at timestamp without time zone,
    state character varying(255) DEFAULT NULL::character varying,
    completed_at timestamp without time zone
);


--
-- Name: apps_workspace_libraries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.apps_workspace_libraries (
    id uuid NOT NULL,
    scope_hash character varying(255) DEFAULT NULL::character varying,
    owner_user_id uuid,
    app_id character varying(255) DEFAULT NULL::character varying,
    team_id uuid,
    encrypted_config text,
    version integer DEFAULT 1,
    last_attempt_at integer DEFAULT 0,
    attempt_id uuid
);


--
-- Name: assistant_speech_manifests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assistant_speech_manifests (
    id uuid NOT NULL,
    manifest_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    assistant_message_id character varying(255) DEFAULT NULL::character varying,
    source_version integer,
    voice_profile_key character varying(255) DEFAULT NULL::character varying,
    voice_profile_version integer,
    ordered_segment_ids json,
    status character varying(255) DEFAULT NULL::character varying,
    execution_version integer DEFAULT 0,
    model character varying(255) DEFAULT NULL::character varying,
    sealed boolean DEFAULT false,
    billing_status character varying(255) DEFAULT 'pending'::character varying,
    billing_usage_id character varying(255) DEFAULT NULL::character varying,
    billing_settled_segment_ids json,
    billing_settled_characters integer DEFAULT 0,
    billing_claim_segment_id character varying(255) DEFAULT NULL::character varying,
    billing_claim_expires_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: assistant_speech_segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assistant_speech_segments (
    id uuid NOT NULL,
    segment_id character varying(255) DEFAULT NULL::character varying,
    manifest_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    assistant_message_id character varying(255) DEFAULT NULL::character varying,
    source_version integer,
    sequence integer,
    kind character varying(255) DEFAULT NULL::character varying,
    source_hash character varying(255) DEFAULT NULL::character varying,
    voice_profile_key character varying(255) DEFAULT NULL::character varying,
    voice_profile_version integer,
    status character varying(255) DEFAULT NULL::character varying,
    live_mock_mode character varying(255) DEFAULT NULL::character varying,
    live_mock_group character varying(255) DEFAULT NULL::character varying,
    live_mock_required character varying(255) DEFAULT NULL::character varying,
    execution_version integer,
    generated_asset_id character varying(255) DEFAULT NULL::character varying,
    duration_seconds numeric(10,5) DEFAULT NULL::numeric,
    billable_character_count integer,
    live_billing_charge_id character varying(255) DEFAULT NULL::character varying,
    pending_generated_asset_id character varying(255) DEFAULT NULL::character varying,
    pending_duration_seconds numeric(10,5) DEFAULT NULL::numeric,
    billing_usage_id character varying(255) DEFAULT NULL::character varying,
    lease_id character varying(255) DEFAULT NULL::character varying,
    lease_expires_at character varying(255) DEFAULT NULL::character varying,
    error character varying(255) DEFAULT NULL::character varying,
    retryable boolean
);


--
-- Name: billing_charge_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_charge_identities (
    id uuid NOT NULL,
    charge_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    charged_credits integer,
    requested_credits integer,
    encrypted_balance_before text,
    encrypted_balance_after text,
    usage_id uuid,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    committed_at timestamp without time zone
);


--
-- Name: billing_order_contexts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_order_contexts (
    id uuid NOT NULL,
    order_id character varying(255) DEFAULT NULL::character varying,
    owner_kind character varying(255) DEFAULT NULL::character varying,
    owner_hash character varying(255) DEFAULT NULL::character varying,
    owner_id character varying(255) DEFAULT NULL::character varying,
    actor_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_buyer_address text,
    address_vault_key_id character varying(255) DEFAULT NULL::character varying,
    encrypted_email_encryption_key text,
    email_key_vault_key_id character varying(255) DEFAULT NULL::character varying,
    credits_amount integer,
    currency character varying(255) DEFAULT NULL::character varying,
    provider character varying(255) DEFAULT NULL::character varying,
    provider_subscription_id character varying(255) DEFAULT NULL::character varying,
    bonus_credits integer,
    encrypted_payer_email text,
    payer_email_vault_key_id character varying(255) DEFAULT NULL::character varying,
    is_gift_card boolean DEFAULT false,
    invoice_dispatched_at timestamp without time zone,
    invoice_dispatch_requested_at timestamp without time zone,
    created_at timestamp without time zone
);


--
-- Name: billing_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_profiles (
    id uuid NOT NULL,
    owner_kind character varying(255) DEFAULT NULL::character varying,
    owner_hash character varying(255) DEFAULT NULL::character varying,
    owner_id character varying(255) DEFAULT NULL::character varying,
    encrypted_buyer_address text,
    address_vault_key_id character varying(255) DEFAULT NULL::character varying,
    billing_vault_key_id character varying(255) DEFAULT NULL::character varying,
    stripe_customer_id character varying(255) DEFAULT NULL::character varying,
    auto_topup_enabled boolean DEFAULT false,
    auto_topup_amount integer,
    auto_topup_currency character varying(255) DEFAULT NULL::character varying,
    encrypted_auto_topup_payment_method text,
    auto_topup_vault_key_id character varying(255) DEFAULT NULL::character varying,
    encrypted_auto_topup_email text,
    auto_topup_payer_user_id character varying(255) DEFAULT NULL::character varying,
    auto_topup_last_triggered_at timestamp without time zone,
    monthly_subscription_id character varying(255) DEFAULT NULL::character varying,
    monthly_setup_order_id character varying(255) DEFAULT NULL::character varying,
    monthly_subscription_status character varying(255) DEFAULT NULL::character varying,
    monthly_subscription_credits integer,
    monthly_subscription_bonus_credits integer,
    monthly_subscription_currency character varying(255) DEFAULT NULL::character varying,
    monthly_billing_day_preference character varying(255) DEFAULT NULL::character varying,
    monthly_next_billing_date timestamp without time zone,
    monthly_payer_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_monthly_email text,
    monthly_email_vault_key_id character varying(255) DEFAULT NULL::character varying,
    updated_at timestamp without time zone
);


--
-- Name: billing_refund_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_refund_identities (
    id uuid NOT NULL,
    refund_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    refunded_credits integer,
    encrypted_balance_before text,
    encrypted_balance_after text,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    committed_at timestamp without time zone
);


--
-- Name: billing_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_reservations (
    id uuid NOT NULL,
    charge_id character varying(255) DEFAULT NULL::character varying,
    subject_kind character varying(255) DEFAULT NULL::character varying,
    subject_hash character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    quoted_credits integer,
    actual_credits integer,
    state character varying(255) DEFAULT NULL::character varying,
    release_reason character varying(255) DEFAULT NULL::character varying,
    encrypted_intent text,
    intent_vault_key_id character varying(255) DEFAULT NULL::character varying,
    intent_digest character varying(255) DEFAULT NULL::character varying,
    intent_recorded_at timestamp without time zone,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    last_seen_at timestamp without time zone,
    review_after_at timestamp without time zone,
    review_requested_at timestamp without time zone,
    settled_at timestamp without time zone
);


--
-- Name: billing_settlement_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_settlement_outbox (
    id uuid NOT NULL,
    charge_id character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    encrypted_settlement_payload text,
    settlement_payload_hash character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    attempts integer DEFAULT 0,
    retryable_error_code character varying(255) DEFAULT NULL::character varying,
    next_attempt_at timestamp without time zone,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    committed_at timestamp without time zone
);


--
-- Name: browser_pool; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.browser_pool (
    id uuid NOT NULL,
    scope character varying(255) DEFAULT NULL::character varying,
    template_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    sandbox_id character varying(255) DEFAULT NULL::character varying,
    claimed_session_id uuid,
    claimed_at integer,
    encrypted_payload text,
    preparation_cost_usd character varying(255) DEFAULT NULL::character varying,
    expires_at integer,
    version integer
);


--
-- Name: browser_pool_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.browser_pool_claims (
    id uuid NOT NULL,
    scope character varying(255) DEFAULT NULL::character varying,
    session_id uuid,
    created_at integer
);


--
-- Name: browser_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.browser_runs (
    id uuid NOT NULL,
    session_id uuid,
    owner_hash character varying(255) DEFAULT NULL::character varying,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    encrypted_payload text,
    expires_at integer
);


--
-- Name: browser_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.browser_sessions (
    id uuid NOT NULL,
    owner_hash character varying(255) DEFAULT NULL::character varying,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    encrypted_payload text,
    status character varying(255) DEFAULT NULL::character varying,
    last_activity integer,
    expires_at integer,
    version integer,
    needs_reconciliation boolean
);


--
-- Name: chat_call_cleanup_candidates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_call_cleanup_candidates (
    id character varying(255) NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    attempt_id uuid,
    call_id character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    expected_messages_v integer,
    created_at timestamp without time zone
);


--
-- Name: chat_completion_recovery_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_completion_recovery_jobs (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    turn_id uuid,
    preflight_id uuid,
    inference_task_id uuid,
    assistant_message_id character varying(255) DEFAULT NULL::character varying,
    chat_key_version integer,
    sealed_payload text,
    sealed_payload_digest character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    lease_generation integer DEFAULT 0,
    lease_token_digest character varying(255) DEFAULT NULL::character varying,
    lease_holder_hash character varying(255) DEFAULT NULL::character varying,
    lease_expires_at timestamp without time zone,
    tenure_started_at timestamp without time zone,
    terminal_ciphertext_digest character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    expires_at timestamp without time zone,
    completed_at timestamp without time zone,
    tombstone_expires_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_compression_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_compression_checkpoints (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_summary text,
    compressed_up_to_timestamp integer,
    compressed_up_to_message_id character varying(255) DEFAULT NULL::character varying,
    covered_message_ids json,
    compressed_message_count integer,
    summary_token_estimate integer,
    key_version integer,
    created_at integer,
    updated_at integer
);


--
-- Name: chat_diagram_revision_commits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_diagram_revision_commits (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    commit_identity character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    payload_digest character varying(255) DEFAULT NULL::character varying,
    expected_revision integer,
    committed_revision integer,
    content_hash character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: chat_inference_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_inference_outbox (
    id uuid NOT NULL,
    event_key character varying(255) DEFAULT NULL::character varying,
    preflight_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    turn_id uuid,
    inference_task_id uuid,
    billing_identity uuid,
    state character varying(255) DEFAULT NULL::character varying,
    attempts integer DEFAULT 0,
    created_at timestamp without time zone,
    published_at timestamp without time zone,
    last_error_category character varying(255) DEFAULT NULL::character varying
);


--
-- Name: chat_key_wrappers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_key_wrappers (
    id uuid NOT NULL,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    key_type character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer,
    encrypted_chat_key character varying(255) DEFAULT NULL::character varying,
    wrapper_version integer DEFAULT 1,
    expires_at integer,
    created_at integer
);


--
-- Name: chat_message_archive_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_archive_pages (
    id uuid NOT NULL,
    segment_id uuid,
    chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    page_number integer,
    first_timestamp integer,
    first_message_id character varying(255) DEFAULT NULL::character varying,
    last_timestamp integer,
    last_message_id character varying(255) DEFAULT NULL::character varying,
    message_count integer,
    message_ids json,
    message_positions json,
    source_fields json,
    object_key text,
    checksum character varying(255) DEFAULT NULL::character varying,
    source_checksum character varying(255) DEFAULT NULL::character varying,
    size_bytes integer,
    raw_size_bytes integer,
    verified_regions json,
    large_objects json,
    published boolean DEFAULT false,
    reader_verified boolean DEFAULT false,
    read_enabled boolean DEFAULT false,
    pruned boolean DEFAULT false,
    created_at integer,
    pruned_at integer
);


--
-- Name: chat_message_archive_rollout; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_archive_rollout (
    id character varying(255) NOT NULL,
    read_enabled boolean DEFAULT false,
    pruning_enabled boolean DEFAULT false,
    initial_cohort boolean DEFAULT true,
    compatibility_verified boolean DEFAULT false,
    reader_receipt text,
    validation_receipt text,
    failure_code character varying(255) DEFAULT NULL::character varying
);


--
-- Name: chat_message_archive_segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_archive_segments (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    chat_hash character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    checkpoint_id character varying(255) DEFAULT NULL::character varying,
    source_message_ids json,
    start_timestamp integer,
    start_message_id character varying(255) DEFAULT NULL::character varying,
    end_timestamp integer,
    end_message_id character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT 'copying'::character varying,
    version integer DEFAULT 1,
    page_count integer DEFAULT 0,
    lease_until integer,
    created_at integer,
    verified_at integer,
    reader_activated_at integer,
    source_copy_until integer
);


--
-- Name: chat_metadata_recovery_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_metadata_recovery_jobs (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    task_id uuid,
    inference_task_id uuid,
    preflight_id uuid,
    chat_key_version integer,
    sequence integer,
    stage character varying(255) DEFAULT NULL::character varying,
    encrypted_fields json,
    sealed_payload text,
    sealed_payload_digest character varying(255) DEFAULT NULL::character varying,
    baseline_fields json,
    baseline_metadata_v integer,
    source_metadata_v integer,
    committed_fields json,
    committed_metadata_v integer,
    committed_title_v integer,
    state character varying(255) DEFAULT NULL::character varying,
    generated_at timestamp without time zone,
    created_at timestamp without time zone,
    expires_at timestamp without time zone,
    completed_at timestamp without time zone,
    tombstone_expires_at timestamp without time zone
);


--
-- Name: chat_recovery_account_fences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_account_fences (
    id character varying(255) NOT NULL,
    fenced_at timestamp without time zone
);


--
-- Name: chat_recovery_authorized_direct_skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_authorized_direct_skills (
    id uuid NOT NULL,
    task_name character varying(255) DEFAULT NULL::character varying,
    kwargs_binding character varying(255) DEFAULT NULL::character varying,
    actor_user_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    target_chat_id uuid,
    primary_message_id character varying(255) DEFAULT NULL::character varying,
    primary_embed_id uuid,
    state character varying(255) DEFAULT NULL::character varying,
    registered_at timestamp without time zone,
    started_at timestamp without time zone,
    completed_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_recovery_authorized_rerenders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_authorized_rerenders (
    id uuid NOT NULL,
    task_name character varying(255) DEFAULT NULL::character varying,
    kwargs_binding character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    target_chat_id uuid,
    primary_embed_id uuid,
    primary_message_id character varying(255) DEFAULT NULL::character varying,
    source_version integer,
    expected_embed_version integer,
    state character varying(255) DEFAULT NULL::character varying,
    registered_at timestamp without time zone,
    started_at timestamp without time zone,
    completed_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_recovery_chat_deletion_fences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_chat_deletion_fences (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    scope character varying(255) DEFAULT NULL::character varying,
    hashed_message_id character varying(255) DEFAULT NULL::character varying,
    fenced_at timestamp without time zone
);


--
-- Name: chat_recovery_legacy_batch_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_legacy_batch_claims (
    id uuid NOT NULL,
    task_identity character varying(255) DEFAULT NULL::character varying,
    broker_task_id character varying(255) DEFAULT NULL::character varying,
    dispatch_binding character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    actor_user_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    first_message_id character varying(255) DEFAULT NULL::character varying,
    batch_message_ids json,
    batch_member_commitments json,
    batch_commitment character varying(255) DEFAULT NULL::character varying,
    output_asset_references json,
    state character varying(255) DEFAULT NULL::character varying,
    worker_completed boolean,
    persistence_observed boolean,
    created_at timestamp without time zone,
    claimed_at timestamp without time zone,
    completed_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_recovery_legacy_output_producers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_legacy_output_producers (
    id uuid NOT NULL,
    task_name character varying(255) DEFAULT NULL::character varying,
    kwargs_binding character varying(255) DEFAULT NULL::character varying,
    actor_user_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    legacy_task_identity character varying(255) DEFAULT NULL::character varying,
    root_chat_id uuid,
    target_chat_id uuid,
    root_turn_id uuid,
    root_user_message_id character varying(255) DEFAULT NULL::character varying,
    primary_message_id character varying(255) DEFAULT NULL::character varying,
    primary_embed_id uuid,
    state character varying(255) DEFAULT NULL::character varying,
    registered_at timestamp without time zone,
    expires_at timestamp without time zone,
    started_at timestamp without time zone,
    completed_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_recovery_output_producer_children; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_output_producer_children (
    id uuid NOT NULL,
    producer_intent_id uuid,
    ordinal integer,
    subject_id uuid,
    output_kind character varying(255) DEFAULT NULL::character varying,
    output_version integer,
    registered_at timestamp without time zone
);


--
-- Name: chat_recovery_output_producers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_output_producers (
    id uuid NOT NULL,
    task_name character varying(255) DEFAULT NULL::character varying,
    kwargs_binding character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    root_chat_id uuid,
    target_chat_id uuid,
    turn_id uuid,
    preflight_id uuid,
    inference_task_id uuid,
    chat_key_version integer,
    recovery_public_key character varying(255) DEFAULT NULL::character varying,
    primary_embed_id uuid,
    primary_message_id character varying(255) DEFAULT NULL::character varying,
    primary_output_kind character varying(255) DEFAULT NULL::character varying,
    primary_output_version integer,
    max_children integer,
    state character varying(255) DEFAULT NULL::character varying,
    registered_at timestamp without time zone,
    registration_closed_at timestamp without time zone,
    expected_children_manifest text,
    completed_at timestamp without time zone,
    invalidated_at timestamp without time zone
);


--
-- Name: chat_recovery_outputs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_outputs (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    root_chat_id uuid,
    root_hashed_team_id character varying(255) DEFAULT NULL::character varying,
    target_chat_id uuid,
    turn_id uuid,
    preflight_id uuid,
    producer_intent_id uuid,
    producer_ordinal integer,
    content_commitment character varying(255) DEFAULT NULL::character varying,
    s3_file_keys json,
    hashed_message_id character varying(255) DEFAULT NULL::character varying,
    inference_task_id uuid,
    subject_id character varying(255) DEFAULT NULL::character varying,
    output_kind character varying(255) DEFAULT NULL::character varying,
    message_role character varying(255) DEFAULT NULL::character varying,
    output_version integer,
    chat_key_version integer,
    sealed_payload text,
    sealed_payload_digest character varying(255) DEFAULT NULL::character varying,
    payload_storage character varying(255) DEFAULT NULL::character varying,
    payload_s3_key character varying(255) DEFAULT NULL::character varying,
    payload_size_bytes integer,
    payload_verified_regions json,
    state character varying(255) DEFAULT NULL::character varying,
    writer_lease_until timestamp without time zone,
    created_at timestamp without time zone,
    acknowledged_at timestamp without time zone,
    canonical_digest character varying(255) DEFAULT NULL::character varying,
    deleted_at timestamp without time zone
);


--
-- Name: chat_recovery_protocol_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_recovery_protocol_state (
    id character varying(255) NOT NULL,
    protocol_epoch integer DEFAULT 0,
    sends_paused boolean DEFAULT false,
    legacy_in_flight integer DEFAULT 0,
    active_legacy_tasks json,
    legacy_task_lifecycle json
);


--
-- Name: chat_routing_proofs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_routing_proofs (
    chat_id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    preflight_id uuid,
    inference_task_id uuid,
    messages_v integer,
    message_digest character varying(255) DEFAULT NULL::character varying
);


--
-- Name: chat_sync_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_sync_changes (
    scope text NOT NULL,
    revision bigint NOT NULL,
    chat_id text,
    hashed_chat_id text,
    kinds smallint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_sync_clocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_sync_clocks (
    scope text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    epoch uuid DEFAULT gen_random_uuid() NOT NULL
);


--
-- Name: chat_sync_opened_chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_sync_opened_chats (
    user_scope text NOT NULL,
    chat_scope text NOT NULL,
    chat_id text NOT NULL,
    revision bigint NOT NULL
);


--
-- Name: chat_turn_preflights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_turn_preflights (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    turn_id uuid,
    user_message_id character varying(255) DEFAULT NULL::character varying,
    device_hash character varying(255) DEFAULT NULL::character varying,
    chat_key_version integer,
    wrapped_chat_key text,
    recovery_public_key character varying(255) DEFAULT NULL::character varying,
    encrypted_user_digest character varying(255) DEFAULT NULL::character varying,
    routing_message_digest character varying(255) DEFAULT NULL::character varying,
    inference_commitment character varying(255) DEFAULT NULL::character varying,
    commitment_version integer,
    expected_messages_v integer,
    committed_messages_v integer,
    state character varying(255) DEFAULT NULL::character varying,
    inference_task_id uuid,
    async_pause_step_id character varying(255) DEFAULT NULL::character varying,
    async_pause_deadline_at timestamp without time zone,
    async_current_delivery_task_id uuid,
    billing_identity uuid,
    outbox_id uuid,
    prepared_at timestamp without time zone,
    enqueued_at timestamp without time zone,
    running_at timestamp without time zone,
    failed_at timestamp without time zone,
    failure_category character varying(255) DEFAULT NULL::character varying,
    failure_alert_pending_at timestamp without time zone,
    failure_alert_queued_at timestamp without time zone,
    terminal_at timestamp without time zone,
    expires_at timestamp without time zone,
    deletion_invalidated_at timestamp without time zone
);


--
-- Name: chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chats (
    id uuid NOT NULL,
    archived_message_count integer DEFAULT 0,
    archive_mutation_v integer DEFAULT 0,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    chat_visibility character varying(255) DEFAULT NULL::character varying,
    participant_user_hashes json,
    participant_key_envelopes json,
    encrypted_title text,
    title_is_manual boolean DEFAULT false,
    encrypted_slug text,
    slug_lookup_hash character varying(255) DEFAULT NULL::character varying,
    messages_v integer,
    title_v integer,
    metadata_v integer DEFAULT 0,
    last_edited_overall_timestamp integer,
    unread_count integer,
    created_at integer,
    updated_at integer,
    last_message_timestamp integer,
    encrypted_focus_phase_state text,
    encrypted_wellbeing_scores text,
    encrypted_active_focus_id character varying(255) DEFAULT NULL::character varying,
    encrypted_auto_speak_response character varying(255) DEFAULT NULL::character varying,
    encrypted_chat_summary text,
    encrypted_share_cta_text text,
    encrypted_chat_tags text,
    encrypted_follow_up_request_suggestions text,
    encrypted_suggested_followup_message text,
    encrypted_top_recommended_apps_for_chat text,
    encrypted_recommendations text,
    encrypted_chat_key character varying(255) DEFAULT NULL::character varying,
    encrypted_icon character varying(255) DEFAULT NULL::character varying,
    encrypted_category character varying(255) DEFAULT NULL::character varying,
    pinned boolean DEFAULT false,
    shared_with_user_hashes json,
    shared_public boolean,
    shared_timestamp integer,
    is_private boolean DEFAULT false,
    is_shared boolean DEFAULT false,
    share_with_community boolean DEFAULT false,
    share_pii boolean DEFAULT false,
    share_highlights boolean DEFAULT true,
    last_disclaimer_type character varying(255) DEFAULT NULL::character varying,
    last_disclaimer_timestamp integer,
    shared_encrypted_title text,
    shared_encrypted_summary text,
    shared_encrypted_share_cta_text text,
    shared_encrypted_category text,
    shared_encrypted_icon text,
    shared_encrypted_follow_up_suggestions text,
    shared_encrypted_image_bubbles text,
    shared_encrypted_chat_key text,
    encrypted_shared_short_url text,
    encrypted_settings_memories_suggestions text,
    rejected_suggestion_hashes json,
    parent_id uuid,
    creator_chat_id uuid,
    is_sub_chat boolean DEFAULT false,
    child_result_delivered_at timestamp without time zone,
    child_parent_consumed_at timestamp without time zone,
    child_canonical_acknowledged_at timestamp without time zone,
    sub_chat_settings json,
    budget_limit integer,
    budget_spent integer DEFAULT 0,
    storage_state character varying(255) DEFAULT 'hot'::character varying,
    cold_archive_id character varying(255) DEFAULT NULL::character varying,
    cold_generation integer,
    archive_version integer DEFAULT 1,
    archive_started_at integer
);


--
-- Name: code_run_outputs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.code_run_outputs (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    author_user_id character varying(255) DEFAULT NULL::character varying,
    key_version integer,
    encrypted_payload text,
    created_at integer,
    updated_at integer
);


--
-- Name: cold_archive_manifests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cold_archive_manifests (
    id uuid NOT NULL,
    archive_id character varying(255) DEFAULT NULL::character varying,
    resource_type character varying(255) DEFAULT NULL::character varying,
    resource_id character varying(255) DEFAULT NULL::character varying,
    hashed_resource_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    encrypted_listing_metadata json,
    active_generation integer,
    graph_checksum character varying(255) DEFAULT NULL::character varying,
    part_count integer,
    file_references json,
    state character varying(255) DEFAULT NULL::character varying,
    promotion_intent character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    archived_at integer,
    promoted_at integer,
    updated_at integer
);


--
-- Name: cold_archive_parts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cold_archive_parts (
    id uuid NOT NULL,
    archive_id character varying(255) DEFAULT NULL::character varying,
    part_id character varying(255) DEFAULT NULL::character varying,
    part_number integer,
    generation integer,
    logical_bucket character varying(255) DEFAULT NULL::character varying,
    object_key text,
    checksum character varying(255) DEFAULT NULL::character varying,
    size_bytes integer,
    regional_states json,
    created_at integer
);


--
-- Name: connected_account_operation_journal; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connected_account_operation_journal (
    id uuid NOT NULL,
    action_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    connected_account_id_hash character varying(255) DEFAULT NULL::character varying,
    chat_id_hash character varying(255) DEFAULT NULL::character varying,
    message_id_hash character varying(255) DEFAULT NULL::character varying,
    app_id_hash character varying(255) DEFAULT NULL::character varying,
    action character varying(255) DEFAULT NULL::character varying,
    decision character varying(255) DEFAULT NULL::character varying,
    encrypted_action_scope text,
    encrypted_receipt text,
    encrypted_undo_payload text,
    created_at integer,
    expires_at integer,
    undone_at integer
);


--
-- Name: connected_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connected_accounts (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    provider_type_hash character varying(255) DEFAULT NULL::character varying,
    provider_account_id_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_provider_type text,
    encrypted_provider_account_display text,
    encrypted_account_label text,
    encrypted_account_directory_hint text,
    encrypted_refresh_token_bundle text,
    encrypted_capabilities text,
    encrypted_app_permissions text,
    server_access_enabled boolean,
    encrypted_server_access_ref text,
    execution_mode character varying(255) DEFAULT NULL::character varying,
    connector_provider_id character varying(255) DEFAULT NULL::character varying,
    connector_instance_id character varying(255) DEFAULT NULL::character varying,
    connector_status character varying(255) DEFAULT NULL::character varying,
    connector_public_metadata json,
    local_connector_session_id character varying(255) DEFAULT NULL::character varying,
    local_connector_last_heartbeat_at integer,
    local_connector_deadline_at integer,
    created_at integer,
    updated_at integer,
    encrypted_last_used_at text,
    revoked_at integer
);


--
-- Name: content_views_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.content_views_daily (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT NULL::character varying,
    content_id character varying(255) DEFAULT NULL::character varying,
    view_count integer DEFAULT 0,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: creator_income; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.creator_income (
    id uuid NOT NULL,
    hashed_owner_id character varying(255) DEFAULT NULL::character varying,
    hashed_content_id character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT NULL::character varying,
    income_source character varying(255) DEFAULT 'skill_usage'::character varying,
    hashed_app_id character varying(255) DEFAULT NULL::character varying,
    hashed_skill_id character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_reserved character varying(255) DEFAULT NULL::character varying,
    processed_at integer,
    hashed_creator_user_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT 'reserved'::character varying,
    created_at integer,
    updated_at integer,
    claimed_at integer
);


--
-- Name: credit_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credit_notes (
    id uuid NOT NULL,
    invoice_id uuid,
    order_id character varying(255) DEFAULT NULL::character varying,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    date timestamp without time zone,
    credit_note_number character varying(255) DEFAULT NULL::character varying,
    referenced_invoice_number character varying(255) DEFAULT NULL::character varying,
    encrypted_refund_amount character varying(255) DEFAULT NULL::character varying,
    encrypted_unused_credits character varying(255) DEFAULT NULL::character varying,
    encrypted_s3_object_key character varying(255) DEFAULT NULL::character varying,
    encrypted_aes_key character varying(255) DEFAULT NULL::character varying,
    aes_nonce character varying(255) DEFAULT NULL::character varying,
    encrypted_filename character varying(255) DEFAULT NULL::character varying,
    currency character varying(255) DEFAULT NULL::character varying
);


--
-- Name: credit_purchase_settlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credit_purchase_settlements (
    id uuid NOT NULL,
    settlement_key_hash character varying(255) DEFAULT NULL::character varying,
    record_type character varying(255) DEFAULT NULL::character varying,
    provider character varying(255) DEFAULT NULL::character varying,
    purchase_type character varying(255) DEFAULT NULL::character varying,
    credits_sold integer,
    state character varying(255) DEFAULT NULL::character varying,
    started_at timestamp without time zone,
    completed_at timestamp without time zone
);


--
-- Name: daily_inspiration_defaults; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daily_inspiration_defaults (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    language character varying(255) DEFAULT NULL::character varying,
    "position" integer,
    pool_entry_id uuid,
    phrase text,
    title character varying(255) DEFAULT NULL::character varying,
    assistant_response text,
    category character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT 'video'::character varying,
    youtube_id character varying(255) DEFAULT NULL::character varying,
    video_title text,
    video_description text,
    editorial_review character varying(255) DEFAULT NULL::character varying,
    video_thumbnail_url text,
    video_channel_name text,
    video_view_count integer,
    video_duration_seconds integer,
    video_published_at text,
    wiki_metadata text,
    feature_metadata text,
    follow_up_suggestions text,
    generated_at integer,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: daily_inspiration_pool; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daily_inspiration_pool (
    id uuid NOT NULL,
    youtube_id character varying(255) DEFAULT NULL::character varying,
    language character varying(255) DEFAULT NULL::character varying,
    phrase text,
    title character varying(255) DEFAULT NULL::character varying,
    assistant_response text,
    category character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT 'video'::character varying,
    video_title text,
    video_description text,
    video_thumbnail_url text,
    video_channel_name text,
    video_view_count integer,
    video_duration_seconds integer,
    video_published_at text,
    wiki_metadata text,
    feature_metadata text,
    follow_up_suggestions text,
    interaction_count integer DEFAULT 0,
    generated_at integer,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: demo_chat_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_chat_translations (
    id uuid NOT NULL,
    demo_chat_id uuid,
    language character varying(255) DEFAULT NULL::character varying,
    title text,
    summary text,
    follow_up_suggestions text,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: demo_chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_chats (
    id uuid NOT NULL,
    original_chat_id character varying(255) DEFAULT NULL::character varying,
    slug character varying(255) DEFAULT NULL::character varying,
    category text,
    demo_chat_category character varying(255) DEFAULT 'for_everyone'::character varying,
    title text,
    summary text,
    icon text,
    follow_up_suggestions text,
    status character varying(255) DEFAULT 'pending_approval'::character varying,
    approved_by_admin uuid,
    approved_at character varying(255) DEFAULT NULL::character varying,
    content_hash character varying(255) DEFAULT NULL::character varying,
    is_active boolean DEFAULT true,
    deactivated_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: demo_embeds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_embeds (
    id uuid NOT NULL,
    demo_chat_id uuid,
    language character varying(255) DEFAULT NULL::character varying,
    original_embed_id character varying(255) DEFAULT NULL::character varying,
    content text,
    type character varying(255) DEFAULT NULL::character varying,
    original_created_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: demo_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_messages (
    id uuid NOT NULL,
    demo_chat_id uuid,
    language character varying(255) DEFAULT NULL::character varying,
    role character varying(255) DEFAULT NULL::character varying,
    content text,
    category character varying(255) DEFAULT NULL::character varying,
    model_name character varying(255) DEFAULT NULL::character varying,
    original_created_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: directus_access; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_access (
    id uuid NOT NULL,
    role uuid,
    "user" uuid,
    policy uuid NOT NULL,
    sort integer
);


--
-- Name: directus_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_activity (
    id integer NOT NULL,
    action character varying(45) NOT NULL,
    "user" uuid,
    "timestamp" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    ip character varying(50),
    user_agent text,
    collection character varying(64) NOT NULL,
    item character varying(255) NOT NULL,
    origin character varying(255)
);


--
-- Name: directus_activity_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_activity_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_activity_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_activity_id_seq OWNED BY public.directus_activity.id;


--
-- Name: directus_collections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_collections (
    collection character varying(64) NOT NULL,
    icon character varying(64),
    note text,
    display_template character varying(255),
    hidden boolean DEFAULT false NOT NULL,
    singleton boolean DEFAULT false NOT NULL,
    translations json,
    archive_field character varying(64),
    archive_app_filter boolean DEFAULT true NOT NULL,
    archive_value character varying(255),
    unarchive_value character varying(255),
    sort_field character varying(64),
    accountability character varying(255) DEFAULT 'all'::character varying,
    color character varying(255),
    item_duplication_fields json,
    sort integer,
    "group" character varying(64),
    collapse character varying(255) DEFAULT 'open'::character varying NOT NULL,
    preview_url character varying(255),
    versioning boolean DEFAULT false NOT NULL
);


--
-- Name: directus_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_comments (
    id uuid NOT NULL,
    collection character varying(64) NOT NULL,
    item character varying(255) NOT NULL,
    comment text NOT NULL,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    date_updated timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid,
    user_updated uuid
);


--
-- Name: directus_dashboards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_dashboards (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    icon character varying(64) DEFAULT 'dashboard'::character varying NOT NULL,
    note text,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid,
    color character varying(255)
);


--
-- Name: directus_extensions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_extensions (
    enabled boolean DEFAULT true NOT NULL,
    id uuid NOT NULL,
    folder character varying(255) NOT NULL,
    source character varying(255) NOT NULL,
    bundle uuid
);


--
-- Name: directus_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_fields (
    id integer NOT NULL,
    collection character varying(64) NOT NULL,
    field character varying(64) NOT NULL,
    special character varying(64),
    interface character varying(64),
    options json,
    display character varying(64),
    display_options json,
    readonly boolean DEFAULT false NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    sort integer,
    width character varying(30) DEFAULT 'full'::character varying,
    translations json,
    note text,
    conditions json,
    required boolean DEFAULT false,
    "group" character varying(64),
    validation json,
    validation_message text
);


--
-- Name: directus_fields_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_fields_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_fields_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_fields_id_seq OWNED BY public.directus_fields.id;


--
-- Name: directus_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_files (
    id uuid NOT NULL,
    storage character varying(255) NOT NULL,
    filename_disk character varying(255),
    filename_download character varying(255) NOT NULL,
    title character varying(255),
    type character varying(255),
    folder uuid,
    uploaded_by uuid,
    created_on timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    modified_by uuid,
    modified_on timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    charset character varying(50),
    filesize bigint,
    width integer,
    height integer,
    duration integer,
    embed character varying(200),
    description text,
    location text,
    tags text,
    metadata json,
    focal_point_x integer,
    focal_point_y integer,
    tus_id character varying(64),
    tus_data json,
    uploaded_on timestamp with time zone
);


--
-- Name: directus_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_flows (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    icon character varying(64),
    color character varying(255),
    description text,
    status character varying(255) DEFAULT 'active'::character varying NOT NULL,
    trigger character varying(255),
    accountability character varying(255) DEFAULT 'all'::character varying,
    options json,
    operation uuid,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid
);


--
-- Name: directus_folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_folders (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    parent uuid
);


--
-- Name: directus_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_migrations (
    version character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    "timestamp" timestamp with time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: directus_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_notifications (
    id integer NOT NULL,
    "timestamp" timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    status character varying(255) DEFAULT 'inbox'::character varying,
    recipient uuid NOT NULL,
    sender uuid,
    subject character varying(255) NOT NULL,
    message text,
    collection character varying(64),
    item character varying(255)
);


--
-- Name: directus_notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_notifications_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_notifications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_notifications_id_seq OWNED BY public.directus_notifications.id;


--
-- Name: directus_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_operations (
    id uuid NOT NULL,
    name character varying(255),
    key character varying(255) NOT NULL,
    type character varying(255) NOT NULL,
    position_x integer NOT NULL,
    position_y integer NOT NULL,
    options json,
    resolve uuid,
    reject uuid,
    flow uuid NOT NULL,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid
);


--
-- Name: directus_panels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_panels (
    id uuid NOT NULL,
    dashboard uuid NOT NULL,
    name character varying(255),
    icon character varying(64) DEFAULT NULL::character varying,
    color character varying(10),
    show_header boolean DEFAULT false NOT NULL,
    note text,
    type character varying(255) NOT NULL,
    position_x integer NOT NULL,
    position_y integer NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    options json,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid
);


--
-- Name: directus_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_permissions (
    id integer NOT NULL,
    collection character varying(64) NOT NULL,
    action character varying(10) NOT NULL,
    permissions json,
    validation json,
    presets json,
    fields text,
    policy uuid NOT NULL
);


--
-- Name: directus_permissions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_permissions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_permissions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_permissions_id_seq OWNED BY public.directus_permissions.id;


--
-- Name: directus_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_policies (
    id uuid NOT NULL,
    name character varying(100) NOT NULL,
    icon character varying(64) DEFAULT 'badge'::character varying NOT NULL,
    description text,
    ip_access text,
    enforce_tfa boolean DEFAULT false NOT NULL,
    admin_access boolean DEFAULT false NOT NULL,
    app_access boolean DEFAULT false NOT NULL
);


--
-- Name: directus_presets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_presets (
    id integer NOT NULL,
    bookmark character varying(255),
    "user" uuid,
    role uuid,
    collection character varying(64),
    search character varying(100),
    layout character varying(100) DEFAULT 'tabular'::character varying,
    layout_query json,
    layout_options json,
    refresh_interval integer,
    filter json,
    icon character varying(64) DEFAULT 'bookmark'::character varying,
    color character varying(255)
);


--
-- Name: directus_presets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_presets_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_presets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_presets_id_seq OWNED BY public.directus_presets.id;


--
-- Name: directus_relations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_relations (
    id integer NOT NULL,
    many_collection character varying(64) NOT NULL,
    many_field character varying(64) NOT NULL,
    one_collection character varying(64),
    one_field character varying(64),
    one_collection_field character varying(64),
    one_allowed_collections text,
    junction_field character varying(64),
    sort_field character varying(64),
    one_deselect_action character varying(255) DEFAULT 'nullify'::character varying NOT NULL
);


--
-- Name: directus_relations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_relations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_relations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_relations_id_seq OWNED BY public.directus_relations.id;


--
-- Name: directus_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_revisions (
    id integer NOT NULL,
    activity integer NOT NULL,
    collection character varying(64) NOT NULL,
    item character varying(255) NOT NULL,
    data json,
    delta json,
    parent integer,
    version uuid
);


--
-- Name: directus_revisions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_revisions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_revisions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_revisions_id_seq OWNED BY public.directus_revisions.id;


--
-- Name: directus_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_roles (
    id uuid NOT NULL,
    name character varying(100) NOT NULL,
    icon character varying(64) DEFAULT 'supervised_user_circle'::character varying NOT NULL,
    description text,
    parent uuid
);


--
-- Name: directus_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_sessions (
    token character varying(64) NOT NULL,
    "user" uuid,
    expires timestamp with time zone NOT NULL,
    ip character varying(255),
    user_agent text,
    share uuid,
    origin character varying(255),
    next_token character varying(64)
);


--
-- Name: directus_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_settings (
    id integer NOT NULL,
    project_name character varying(100) DEFAULT 'Directus'::character varying NOT NULL,
    project_url character varying(255),
    project_color character varying(255) DEFAULT '#6644FF'::character varying NOT NULL,
    project_logo uuid,
    public_foreground uuid,
    public_background uuid,
    public_note text,
    auth_login_attempts integer DEFAULT 25,
    auth_password_policy character varying(100),
    storage_asset_transform character varying(7) DEFAULT 'all'::character varying,
    storage_asset_presets json,
    custom_css text,
    storage_default_folder uuid,
    basemaps json,
    mapbox_key character varying(255),
    module_bar json,
    project_descriptor character varying(100),
    default_language character varying(255) DEFAULT 'en-US'::character varying NOT NULL,
    custom_aspect_ratios json,
    public_favicon uuid,
    default_appearance character varying(255) DEFAULT 'auto'::character varying NOT NULL,
    default_theme_light character varying(255),
    theme_light_overrides json,
    default_theme_dark character varying(255),
    theme_dark_overrides json,
    report_error_url character varying(255),
    report_bug_url character varying(255),
    report_feature_url character varying(255),
    public_registration boolean DEFAULT false NOT NULL,
    public_registration_verify_email boolean DEFAULT true NOT NULL,
    public_registration_role uuid,
    public_registration_email_filter json
);


--
-- Name: directus_settings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_settings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_settings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_settings_id_seq OWNED BY public.directus_settings.id;


--
-- Name: directus_shares; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_shares (
    id uuid NOT NULL,
    name character varying(255),
    collection character varying(64) NOT NULL,
    item character varying(255) NOT NULL,
    role uuid,
    password character varying(255),
    user_created uuid,
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    date_start timestamp with time zone,
    date_end timestamp with time zone,
    times_used integer DEFAULT 0,
    max_uses integer
);


--
-- Name: directus_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_translations (
    id uuid NOT NULL,
    language character varying(255) NOT NULL,
    key character varying(255) NOT NULL,
    value text NOT NULL
);


--
-- Name: directus_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_users (
    id uuid NOT NULL,
    first_name character varying(50),
    last_name character varying(50),
    email character varying(128),
    password character varying(255),
    location character varying(255),
    title character varying(50),
    description text,
    tags json,
    avatar uuid,
    language character varying(255) DEFAULT NULL::character varying,
    tfa_secret character varying(255),
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    role uuid,
    token character varying(255),
    last_access timestamp with time zone,
    last_page character varying(255),
    provider character varying(128) DEFAULT 'default'::character varying NOT NULL,
    external_identifier character varying(255),
    auth_data json,
    email_notifications boolean DEFAULT true,
    appearance character varying(255),
    theme_dark character varying(255),
    theme_light character varying(255),
    theme_light_overrides json,
    theme_dark_overrides json,
    is_admin boolean,
    is_test_account boolean DEFAULT false,
    last_opened character varying(255) DEFAULT NULL::character varying,
    signup_completed boolean DEFAULT false,
    signup_started_at character varying(255) DEFAULT NULL::character varying,
    last_online_timestamp character varying(255) DEFAULT NULL::character varying,
    darkmode boolean,
    timezone character varying(255) DEFAULT NULL::character varying,
    encrypted_email_address character varying(255) DEFAULT NULL::character varying,
    encrypted_email_with_master_key character varying(255) DEFAULT NULL::character varying,
    encrypted_username character varying(255) DEFAULT NULL::character varying,
    encrypted_profileimage_url character varying(255) DEFAULT NULL::character varying,
    profile_image_s3_key character varying(255) DEFAULT NULL::character varying,
    encrypted_profile_image_aes_key character varying(255) DEFAULT NULL::character varying,
    profile_image_aes_nonce character varying(255) DEFAULT NULL::character varying,
    encrypted_credit_balance character varying(255) DEFAULT NULL::character varying,
    encrypted_gifted_credits_for_signup character varying(255) DEFAULT NULL::character varying,
    encrypted_invoice_counter character varying(255) DEFAULT NULL::character varying,
    encrypted_settings text,
    connected_devices json,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    vault_key_version character varying(255) DEFAULT NULL::character varying,
    api_key_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_tfa_secret character varying(255) DEFAULT NULL::character varying,
    tfa_backup_codes_hashes text,
    encrypted_tfa_app_name character varying(255) DEFAULT NULL::character varying,
    tfa_last_used character varying(255) DEFAULT NULL::character varying,
    consent_tfa_safely_stored_timestamp character varying(255) DEFAULT NULL::character varying,
    hashed_email character varying(255) DEFAULT NULL::character varying,
    hashed_username character varying(255) DEFAULT NULL::character varying,
    user_email_salt character varying(255) DEFAULT NULL::character varying,
    lookup_hashes json,
    credential_lookup_hashes json,
    consent_privacy_and_apps_default_settings character varying(255) DEFAULT NULL::character varying,
    voice_google_processing_ack_v1_at integer,
    voice_processing_ack_v2_at integer,
    voice_processing_ack_v3_at integer,
    e2b_upload_consent_v1 character varying(255) DEFAULT NULL::character varying,
    e2b_upload_consent_v1_at integer,
    e2b_upload_consent_v2 character varying(255) DEFAULT NULL::character varying,
    e2b_upload_consent_v2_at integer,
    consent_mates_default_settings character varying(255) DEFAULT NULL::character varying,
    account_id character varying(255) DEFAULT NULL::character varying,
    consent_recovery_key_stored_timestamp character varying(255) DEFAULT NULL::character varying,
    encrypted_payment_method_id character varying(255) DEFAULT NULL::character varying,
    stripe_customer_id character varying(255) DEFAULT NULL::character varying,
    stripe_subscription_id character varying(255) DEFAULT NULL::character varying,
    subscription_status character varying(255) DEFAULT NULL::character varying,
    subscription_credits integer,
    subscription_currency character varying(255) DEFAULT NULL::character varying,
    next_billing_date character varying(255) DEFAULT NULL::character varying,
    auto_topup_low_balance_enabled boolean,
    auto_topup_low_balance_threshold integer,
    auto_topup_low_balance_amount integer,
    auto_topup_low_balance_currency character varying(255) DEFAULT NULL::character varying,
    encrypted_auto_topup_last_triggered character varying(255) DEFAULT NULL::character varying,
    encrypted_email_auto_topup character varying(255) DEFAULT NULL::character varying,
    encrypted_hidden_demo_chats text,
    encrypted_top_recommended_apps text,
    push_notification_enabled boolean DEFAULT false,
    push_notification_subscription text,
    push_notification_preferences json DEFAULT '{"newMessages": true, "serverEvents": true, "softwareUpdates": false}'::json,
    push_notification_banner_shown boolean DEFAULT false,
    payment_tier integer DEFAULT 1,
    chargeback_count integer DEFAULT 0,
    consecutive_months_without_chargeback integer DEFAULT 0,
    last_chargeback_date character varying(255) DEFAULT NULL::character varying,
    encrypted_current_month_spending_eur character varying(255) DEFAULT NULL::character varying,
    current_month_start_timestamp integer DEFAULT 0,
    last_successful_payment_date character varying(255) DEFAULT NULL::character varying,
    consent_withdrawal_waiver_timestamp character varying(255) DEFAULT NULL::character varying,
    storage_used_bytes character varying(255) DEFAULT '0'::character varying,
    storage_last_billed_at integer,
    auto_delete_chats_after_days integer,
    learning_mode_enabled boolean DEFAULT false NOT NULL,
    learning_mode_age_group character varying(255) DEFAULT NULL::character varying,
    learning_mode_collaborative_build boolean DEFAULT false NOT NULL,
    learning_mode_passcode_hash character varying(255) DEFAULT NULL::character varying,
    learning_mode_failed_attempts integer DEFAULT 0 NOT NULL,
    learning_mode_deactivation_blocked_until integer,
    learning_mode_activated_at integer,
    storage_billing_failures integer DEFAULT 0 NOT NULL,
    last_export_at character varying(255) DEFAULT NULL::character varying,
    backup_reminder_dismissed_at character varying(255) DEFAULT NULL::character varying,
    backup_reminder_interval_days integer DEFAULT 30 NOT NULL,
    email_notifications_enabled boolean DEFAULT true,
    encrypted_notification_email character varying(255) DEFAULT NULL::character varying,
    email_notification_preferences json DEFAULT '{"aiResponses": true, "webhookChats": false, "workflowRuns": true, "backupReminder": false, "includeContent": false}'::jsonb,
    email_notification_preference_choices json DEFAULT '{}'::json NOT NULL,
    default_ai_model_simple character varying(255) DEFAULT NULL::character varying,
    default_ai_model_complex character varying(255) DEFAULT NULL::character varying,
    default_ai_model_most_demanding character varying(255) DEFAULT NULL::character varying,
    follow_up_suggestions_enabled boolean DEFAULT true NOT NULL,
    recommendations_enabled boolean DEFAULT true NOT NULL,
    default_app_skill_models json DEFAULT '{}'::json,
    debug_logging_opted_in boolean DEFAULT false,
    safety_suspension_state character varying(255) DEFAULT 'none'::character varying,
    safety_suspended_until character varying(255) DEFAULT NULL::character varying,
    safety_suspension_category character varying(255) DEFAULT NULL::character varying,
    safety_suspension_started_at character varying(255) DEFAULT NULL::character varying,
    safety_flagged_message_ids json,
    safety_decision json,
    safety_review_reminded_at character varying(255) DEFAULT NULL::character varying,
    safety_suspension_closed_at character varying(255) DEFAULT NULL::character varying,
    console_log_forwarding_opted_out boolean DEFAULT false
);


--
-- Name: directus_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_versions (
    id uuid NOT NULL,
    key character varying(64) NOT NULL,
    name character varying(255),
    collection character varying(64) NOT NULL,
    item character varying(255) NOT NULL,
    hash character varying(255),
    date_created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    date_updated timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    user_created uuid,
    user_updated uuid,
    delta json
);


--
-- Name: directus_webhooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.directus_webhooks (
    id integer NOT NULL,
    name character varying(255) NOT NULL,
    method character varying(10) DEFAULT 'POST'::character varying NOT NULL,
    url character varying(255) NOT NULL,
    status character varying(10) DEFAULT 'active'::character varying NOT NULL,
    data boolean DEFAULT true NOT NULL,
    actions character varying(100) NOT NULL,
    collections character varying(255) NOT NULL,
    headers json,
    was_active_before_deprecation boolean DEFAULT false NOT NULL,
    migrated_flow uuid
);


--
-- Name: directus_webhooks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.directus_webhooks_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: directus_webhooks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.directus_webhooks_id_seq OWNED BY public.directus_webhooks.id;


--
-- Name: drafts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.drafts (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_content text,
    version integer,
    created_at integer,
    updated_at integer
);


--
-- Name: email_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_deliveries (
    id uuid NOT NULL,
    delivery_key character varying(255) DEFAULT NULL::character varying,
    email_type character varying(255) DEFAULT NULL::character varying,
    campaign_key character varying(255) DEFAULT NULL::character varying,
    recipient_kind character varying(255) DEFAULT NULL::character varying,
    recipient_id character varying(255) DEFAULT NULL::character varying,
    recipient_hash character varying(255) DEFAULT NULL::character varying,
    stage character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    lang character varying(255) DEFAULT NULL::character varying,
    provider character varying(255) DEFAULT 'brevo'::character varying,
    scheduled_for timestamp without time zone,
    processing_started_at timestamp without time zone,
    sent_at timestamp without time zone,
    storage_warning_acknowledged_at timestamp without time zone,
    provider_message_id character varying(255) DEFAULT NULL::character varying,
    provider_delivery_state character varying(255) DEFAULT NULL::character varying,
    provider_delivered_at timestamp without time zone,
    provider_receipt_checked_at timestamp without time zone,
    failed_at timestamp without time zone,
    archived_at timestamp without time zone,
    archive_key character varying(255) DEFAULT NULL::character varying,
    error text,
    metadata json
);


--
-- Name: email_delivery_suppressions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_delivery_suppressions (
    id uuid NOT NULL,
    recipient_hash character varying(255) DEFAULT NULL::character varying,
    environment character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    reason_code character varying(255) DEFAULT NULL::character varying,
    last_event_at timestamp without time zone,
    last_event_hash character varying(255) DEFAULT NULL::character varying,
    suppressed_until timestamp without time zone,
    recent_failures json,
    version integer DEFAULT 1
);


--
-- Name: embed_diffs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embed_diffs (
    id uuid NOT NULL,
    embed_id character varying(255) DEFAULT NULL::character varying,
    version_number integer,
    encrypted_snapshot text,
    encrypted_patch text,
    has_snapshot boolean,
    has_patch boolean,
    snapshot_operation_id character varying(255) DEFAULT NULL::character varying,
    snapshot_digest character varying(255) DEFAULT NULL::character varying,
    archive_state character varying(255) DEFAULT NULL::character varying,
    archive_object_key character varying(255) DEFAULT NULL::character varying,
    archive_pending_object_key character varying(255) DEFAULT NULL::character varying,
    archive_pending_checksum character varying(255) DEFAULT NULL::character varying,
    archive_copy_lease_until integer,
    archive_superseded_object_key character varying(255) DEFAULT NULL::character varying,
    archive_checksum character varying(255) DEFAULT NULL::character varying,
    archive_size_bytes integer,
    archive_owner_kind character varying(255) DEFAULT NULL::character varying,
    archive_owner_hash character varying(255) DEFAULT NULL::character varying,
    archive_hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    archive_regions json,
    archive_copied_at integer,
    archive_reader_activated_at integer,
    archive_source_copy_until integer,
    archive_pruned_at integer,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    revision_origin character varying(255) DEFAULT NULL::character varying,
    revision_action character varying(255) DEFAULT NULL::character varying,
    version_kind character varying(255) DEFAULT NULL::character varying,
    encrypted_version_name text,
    contributors json,
    compacted_at integer
);


--
-- Name: embed_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embed_keys (
    id uuid NOT NULL,
    hashed_embed_id character varying(255) DEFAULT NULL::character varying,
    key_type character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer,
    encrypted_embed_key character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: embed_user_revision_commits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embed_user_revision_commits (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    commit_identity character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    scope_kind character varying(255) DEFAULT NULL::character varying,
    hashed_scope_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    revision_origin character varying(255) DEFAULT NULL::character varying,
    revision_action character varying(255) DEFAULT NULL::character varying,
    payload_digest character varying(255) DEFAULT NULL::character varying,
    expected_revision integer,
    committed_revision integer,
    content_hash character varying(255) DEFAULT NULL::character varying,
    restored_from integer,
    is_image boolean,
    owner_is_actor boolean,
    head_file_keys json,
    pending_notice boolean,
    created_at integer
);


--
-- Name: embed_version_archive_rollout; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embed_version_archive_rollout (
    id character varying(255) NOT NULL,
    read_enabled boolean DEFAULT false,
    pruning_enabled boolean DEFAULT false,
    initial_cohort boolean DEFAULT true,
    compatibility_verified boolean DEFAULT false,
    reader_receipt text,
    validation_receipt text,
    failure_code character varying(255) DEFAULT NULL::character varying
);


--
-- Name: embed_version_commits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embed_version_commits (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    commit_identity character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    proposal_digest character varying(255) DEFAULT NULL::character varying,
    payload_digest character varying(255) DEFAULT NULL::character varying,
    expected_revision integer,
    committed_revision integer,
    created_at integer
);


--
-- Name: embeds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embeds (
    id uuid NOT NULL,
    embed_id character varying(255) DEFAULT NULL::character varying,
    hashed_embed_id character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_message_id character varying(255) DEFAULT NULL::character varying,
    hashed_task_id character varying(255) DEFAULT NULL::character varying,
    encrypted_type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    workspace_origin character varying(255) DEFAULT NULL::character varying,
    root_embed_id character varying(255) DEFAULT NULL::character varying,
    is_private boolean DEFAULT false,
    is_shared boolean DEFAULT false,
    shared_with_users json,
    embed_ids json,
    encrypted_content text,
    encrypted_text_preview text,
    parent_embed_id character varying(255) DEFAULT NULL::character varying,
    version_number integer,
    encrypted_diff text,
    file_path character varying(255) DEFAULT NULL::character varying,
    content_hash character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer,
    encryption_mode character varying(255) DEFAULT 'client'::character varying,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    s3_file_keys json
);


--
-- Name: encryption_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.encryption_keys (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    login_method character varying(255) DEFAULT NULL::character varying,
    encrypted_key text,
    key_iv character varying(255) DEFAULT NULL::character varying,
    salt character varying(255) DEFAULT NULL::character varying
);


--
-- Name: free_testing_credit_grants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.free_testing_credit_grants (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    credits_granted integer,
    created_at timestamp without time zone
);


--
-- Name: free_testing_credits_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.free_testing_credits_budget (
    id character varying(255) NOT NULL,
    enabled boolean DEFAULT false,
    total_budget_credits integer DEFAULT 0,
    used_budget_credits integer DEFAULT 0,
    per_user_grant_credits integer DEFAULT 1000,
    exhausted_email_sent_at timestamp without time zone,
    updated_by_admin_user_id character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: gift_cards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gift_cards (
    id uuid NOT NULL,
    code character varying(255) DEFAULT NULL::character varying,
    credits_value integer,
    created_at timestamp without time zone,
    notes text,
    purchaser_user_id_hash character varying(255) DEFAULT NULL::character varying,
    purchased_at timestamp without time zone,
    is_reusable boolean DEFAULT false,
    marks_test_account boolean DEFAULT false,
    allowed_email_identity_hash character varying(255) DEFAULT NULL::character varying,
    allowed_email_domain character varying(255) DEFAULT NULL::character varying
);


--
-- Name: health_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.health_events (
    id uuid NOT NULL,
    service_type character varying(255) DEFAULT NULL::character varying,
    service_id character varying(255) DEFAULT NULL::character varying,
    previous_status character varying(255) DEFAULT NULL::character varying,
    new_status character varying(255) DEFAULT NULL::character varying,
    error_message character varying(255) DEFAULT NULL::character varying,
    response_time_ms real,
    duration_seconds integer,
    created_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: ignored_emails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ignored_emails (
    id uuid NOT NULL,
    hashed_email character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    reason character varying(255) DEFAULT NULL::character varying
);


--
-- Name: image_enhance_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.image_enhance_jobs (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    scope_kind character varying(255) DEFAULT NULL::character varying,
    scope_id_hash character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    base_version integer,
    target_version integer,
    version integer DEFAULT 1 NOT NULL,
    credits integer,
    billing_event_id character varying(255) DEFAULT NULL::character varying,
    billing_state character varying(255) DEFAULT NULL::character varying,
    charged_credits integer,
    result_file_keys json,
    encrypted_result text,
    error_code character varying(255) DEFAULT NULL::character varying,
    worker_claim character varying(255) DEFAULT NULL::character varying,
    result_delivered_at integer,
    created_at integer,
    updated_at integer,
    expires_at integer
);


--
-- Name: invite_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invite_codes (
    id uuid NOT NULL,
    code character varying(255) DEFAULT NULL::character varying,
    valid_from timestamp without time zone,
    expire_date timestamp without time zone,
    remaining_uses integer DEFAULT 1,
    gifted_credits integer,
    is_admin boolean DEFAULT false
);


--
-- Name: invoice_ciphertext_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_ciphertext_versions (
    id uuid NOT NULL,
    version_id character varying(255) DEFAULT NULL::character varying NOT NULL,
    invoice_id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    version_number integer NOT NULL,
    encrypted_s3_object_key character varying(255) DEFAULT NULL::character varying NOT NULL,
    encrypted_aes_key character varying(255) DEFAULT NULL::character varying NOT NULL,
    aes_nonce character varying(255) DEFAULT NULL::character varying NOT NULL,
    encrypted_filename character varying(255) DEFAULT NULL::character varying NOT NULL,
    created_at timestamp without time zone NOT NULL,
    verified_at timestamp without time zone NOT NULL
);


--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoices (
    id uuid NOT NULL,
    order_id character varying(255) DEFAULT NULL::character varying,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_order_key character varying(255) DEFAULT NULL::character varying,
    invoice_vault_key_id character varying(255) DEFAULT NULL::character varying,
    date timestamp without time zone,
    encrypted_amount character varying(255) DEFAULT NULL::character varying,
    encrypted_s3_object_key character varying(255) DEFAULT NULL::character varying,
    encrypted_aes_key character varying(255) DEFAULT NULL::character varying,
    aes_nonce character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_purchased character varying(255) DEFAULT NULL::character varying,
    encrypted_filename character varying(255) DEFAULT NULL::character varying,
    has_chargeback boolean DEFAULT false,
    chargeback_date character varying(255) DEFAULT NULL::character varying,
    is_gift_card boolean DEFAULT false,
    refunded_at character varying(255) DEFAULT NULL::character varying,
    encrypted_refunded_credits character varying(255) DEFAULT NULL::character varying,
    encrypted_refund_amount character varying(255) DEFAULT NULL::character varying,
    refund_status character varying(255) DEFAULT 'none'::character varying,
    provider character varying(255) DEFAULT NULL::character varying,
    provider_order_id character varying(255) DEFAULT NULL::character varying,
    encrypted_currency character varying(255) DEFAULT NULL::character varying
);


--
-- Name: issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.issues (
    id uuid NOT NULL,
    title text,
    short_issue_id character varying(255) DEFAULT NULL::character varying,
    description text,
    issue_type character varying(255) DEFAULT NULL::character varying,
    encrypted_chat_or_embed_url text,
    encrypted_contact_email text,
    "timestamp" character varying(255) DEFAULT NULL::character varying,
    encrypted_estimated_location text,
    encrypted_device_info text,
    encrypted_issue_report_yaml_s3_key text,
    encrypted_screenshot_s3_key text,
    encrypted_screenshot_s3_keys text,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying,
    processed boolean,
    is_from_admin boolean,
    reported_by_user_id uuid,
    trace_ids json,
    linear_issue_identifier character varying(255) DEFAULT NULL::character varying,
    agent_action character varying(255) DEFAULT NULL::character varying,
    agent_status character varying(255) DEFAULT NULL::character varying,
    agent_session_title character varying(255) DEFAULT NULL::character varying,
    agent_error text,
    agent_started_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: live_item_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.live_item_snapshots (
    id uuid NOT NULL,
    hashed_item_id character varying(255) DEFAULT NULL::character varying,
    covers_seq integer,
    epoch integer,
    sender_hash character varying(255) DEFAULT NULL::character varying,
    payload text,
    confirmed boolean DEFAULT false,
    created_at integer
);


--
-- Name: live_item_updates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.live_item_updates (
    id uuid NOT NULL,
    hashed_item_id character varying(255) DEFAULT NULL::character varying,
    seq integer,
    sender_hash character varying(255) DEFAULT NULL::character varying,
    epoch integer,
    payload text,
    created_at integer
);


--
-- Name: message_highlights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.message_highlights (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    message_id character varying(255) DEFAULT NULL::character varying,
    author_user_id character varying(255) DEFAULT NULL::character varying,
    key_version integer,
    encrypted_payload text,
    created_at integer,
    updated_at integer
);


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id uuid NOT NULL,
    client_message_id character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_content text,
    assistant_source_revision integer DEFAULT 1,
    queue_revision integer DEFAULT 1,
    queue_dispatch_status character varying(255) DEFAULT NULL::character varying,
    queue_dispatch_task_id character varying(255) DEFAULT NULL::character varying,
    queue_dispatch_mode character varying(255) DEFAULT NULL::character varying,
    queue_pause_reason character varying(255) DEFAULT NULL::character varying,
    queue_recovery_preflight_id uuid,
    queue_recovery_task_id uuid,
    queue_pending_revision integer,
    queue_pending_token character varying(255) DEFAULT NULL::character varying,
    queue_last_committed_stage_token character varying(255) DEFAULT NULL::character varying,
    queue_last_aborted_stage_token character varying(255) DEFAULT NULL::character varying,
    queue_aborted_stage_tokens json,
    queue_pending_mode character varying(255) DEFAULT NULL::character varying,
    queue_pending_inference_commitment character varying(255) DEFAULT NULL::character varying,
    queue_pending_expected_inference_commitment character varying(255) DEFAULT NULL::character varying,
    queue_pending_encrypted_content text,
    queue_pending_encrypted_pii_mappings text,
    role character varying(255) DEFAULT NULL::character varying,
    encrypted_sender_name character varying(255) DEFAULT NULL::character varying,
    encrypted_category character varying(255) DEFAULT NULL::character varying,
    encrypted_model_name character varying(255) DEFAULT NULL::character varying,
    encrypted_thinking_content text,
    encrypted_thinking_signature character varying(255) DEFAULT NULL::character varying,
    has_thinking boolean DEFAULT false,
    thinking_token_count integer,
    created_at integer,
    updated_at integer,
    encrypted_pii_mappings text,
    user_message_id character varying(255) DEFAULT NULL::character varying
);


--
-- Name: new_chat_suggestions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.new_chat_suggestions (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    encrypted_suggestion text,
    created_at integer
);


--
-- Name: newsletter_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.newsletter_campaigns (
    id uuid NOT NULL,
    slug character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT 'draft'::character varying,
    mode character varying(255) DEFAULT 'email_only'::character varying,
    category character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    demo_chat_category character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    public_page_url character varying(255) DEFAULT NULL::character varying,
    scheduled_for timestamp without time zone,
    timezone character varying(255) DEFAULT 'UTC'::character varying,
    subject json,
    title json,
    subtitle json,
    cta_text json,
    cta_url character varying(255) DEFAULT NULL::character varying,
    body_markdown json,
    video json,
    hero_image json,
    header_icon json,
    metadata json,
    payload_hash character varying(255) DEFAULT NULL::character varying,
    created_by character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    preview_sent_at timestamp without time zone,
    preview_recipient character varying(255) DEFAULT NULL::character varying,
    approved_at timestamp without time zone,
    approved_by character varying(255) DEFAULT NULL::character varying,
    locked_at timestamp without time zone,
    sent_at timestamp without time zone,
    failed_at timestamp without time zone,
    cancelled_at timestamp without time zone,
    last_error text,
    stats json
);


--
-- Name: newsletter_subscribers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.newsletter_subscribers (
    id uuid NOT NULL,
    encrypted_email_address character varying(255) DEFAULT NULL::character varying,
    hashed_email character varying(255) DEFAULT NULL::character varying,
    confirmed_at character varying(255) DEFAULT NULL::character varying,
    subscribed_at character varying(255) DEFAULT NULL::character varying,
    language character varying(255) DEFAULT 'en'::character varying,
    darkmode boolean DEFAULT false,
    unsubscribe_token character varying(255) DEFAULT NULL::character varying,
    user_registration_status character varying(255) DEFAULT NULL::character varying,
    categories json
);


--
-- Name: notebook_run_outputs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notebook_run_outputs (
    id uuid NOT NULL,
    chat_id character varying(255) DEFAULT NULL::character varying,
    notebook_embed_id character varying(255) DEFAULT NULL::character varying,
    author_user_id character varying(255) DEFAULT NULL::character varying,
    source_version character varying(255) DEFAULT NULL::character varying,
    key_version integer,
    encrypted_payload text,
    created_at integer,
    updated_at integer
);


--
-- Name: onboarding_usecases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.onboarding_usecases (
    id uuid NOT NULL,
    summary text,
    language character varying(255) DEFAULT NULL::character varying,
    "timestamp" integer
);


--
-- Name: operational_monitoring_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.operational_monitoring_events (
    id uuid NOT NULL,
    event_type character varying(255) DEFAULT NULL::character varying,
    count integer,
    occurred_at timestamp without time zone
);


--
-- Name: pair_session_deadlines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pair_session_deadlines (
    id uuid NOT NULL,
    token_hash character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    expires_at integer,
    pending_ack boolean DEFAULT true,
    relay_acknowledged boolean DEFAULT false,
    retired boolean DEFAULT false
);


--
-- Name: pending_bank_transfers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pending_bank_transfers (
    id uuid NOT NULL,
    order_id character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    team_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    credits_amount integer,
    amount_expected_cents integer,
    currency character varying(255) DEFAULT 'eur'::character varying,
    reference character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT 'pending'::character varying,
    order_type character varying(255) DEFAULT 'credit_purchase'::character varying,
    created_at timestamp without time zone,
    expires_at timestamp without time zone,
    completed_at timestamp without time zone,
    received_amount_cents integer,
    remaining_amount_cents integer,
    overpaid_amount_cents integer,
    revolut_transaction_id character varying(255) DEFAULT NULL::character varying,
    revolut_transactions json,
    email_encryption_key character varying(255) DEFAULT NULL::character varying,
    support_email character varying(255) DEFAULT NULL::character varying,
    admin_note text
);


--
-- Name: pending_embed_notices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pending_embed_notices (
    id uuid NOT NULL,
    notice_identity character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    version integer,
    action character varying(255) DEFAULT NULL::character varying,
    surface character varying(255) DEFAULT NULL::character varying,
    restored_from integer,
    created_at integer
);


--
-- Name: personal_privacy_generations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.personal_privacy_generations (
    owner_hash character varying(64) NOT NULL,
    epoch uuid DEFAULT gen_random_uuid() NOT NULL,
    generation bigint DEFAULT 0 NOT NULL,
    CONSTRAINT personal_privacy_generations_generation_check CHECK ((generation >= 0))
);


--
-- Name: project_commits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_commits (
    id uuid NOT NULL,
    commit_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    created_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    author_kind character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    encrypted_message text,
    encrypted_paths text,
    entries json,
    entry_count integer,
    restored_from_commit_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    CONSTRAINT project_commits_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_folders (
    id uuid NOT NULL,
    folder_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_parent_folder_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    created_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    encrypted_name text,
    encrypted_sort_key text,
    created_at integer,
    updated_at integer,
    "position" integer,
    CONSTRAINT project_folders_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_item_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_item_operations (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    operation_identity character varying(255) DEFAULT NULL::character varying,
    operation_kind character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    target_id_hash character varying(255) DEFAULT NULL::character varying,
    project_item_id character varying(255) DEFAULT NULL::character varying,
    previous_project_item_id character varying(255) DEFAULT NULL::character varying,
    link_kind character varying(255) DEFAULT NULL::character varying,
    payload_digest character varying(255) DEFAULT NULL::character varying,
    result text,
    created_at integer
);


--
-- Name: project_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_items (
    id uuid NOT NULL,
    project_item_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_folder_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    attached_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    item_type character varying(255) DEFAULT NULL::character varying,
    link_kind character varying(255) DEFAULT NULL::character varying,
    target_id_hash character varying(255) DEFAULT NULL::character varying,
    target_id_encrypted text,
    encrypted_display_name text,
    encrypted_note text,
    encrypted_metadata text,
    deleted_target_state character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer,
    "position" integer,
    CONSTRAINT project_items_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_key_wrappers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_key_wrappers (
    id uuid NOT NULL,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    key_type character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer,
    encrypted_project_key text,
    wrapper_version integer DEFAULT 1,
    created_at integer,
    expires_at integer,
    CONSTRAINT project_key_wrappers_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_settings (
    id uuid NOT NULL,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    updated_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    write_mode character varying(255) DEFAULT NULL::character varying,
    default_focus_id_hash character varying(255) DEFAULT NULL::character varying,
    auto_selection boolean DEFAULT true,
    focus_activation_policy character varying(255) DEFAULT NULL::character varying,
    encrypted_settings text,
    updated_at integer,
    CONSTRAINT project_settings_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_shares; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_shares (
    id uuid NOT NULL,
    share_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_share_metadata text,
    expires_at integer,
    password_protected boolean DEFAULT false,
    created_at integer,
    revoked_at integer
);


--
-- Name: project_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_sources (
    id uuid NOT NULL,
    source_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    attached_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    source_type character varying(255) DEFAULT NULL::character varying,
    encrypted_display_name text,
    encrypted_metadata text,
    capabilities json,
    status character varying(255) DEFAULT NULL::character varying,
    host_device_hash character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer,
    last_indexed_at integer,
    CONSTRAINT project_sources_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: project_task_sync_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_task_sync_changes (
    scope text NOT NULL,
    revision bigint NOT NULL,
    task_id text NOT NULL,
    project_hashes jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: project_task_sync_clocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.project_task_sync_clocks (
    scope text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    epoch uuid DEFAULT gen_random_uuid() NOT NULL
);


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid NOT NULL,
    project_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    created_by_user_hash character varying(255) DEFAULT NULL::character varying NOT NULL,
    encrypted_project_key text,
    encrypted_name text,
    encrypted_slug text,
    slug_lookup_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_description text,
    encrypted_icon text,
    encrypted_color text,
    encrypted_category text,
    encrypted_presentation_state text,
    pinned boolean DEFAULT false,
    archived boolean DEFAULT false,
    is_private boolean DEFAULT true,
    is_shared boolean DEFAULT false,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    last_opened_at integer,
    item_count integer DEFAULT 0,
    CONSTRAINT project_owner_context_check CHECK ((num_nonnulls(hashed_user_id, hashed_team_id) = 1))
);


--
-- Name: provider_credit_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_credit_attempts (
    id uuid NOT NULL,
    key_id character varying(255) DEFAULT NULL::character varying,
    pool_id character varying(255) DEFAULT NULL::character varying,
    period_end timestamp without time zone,
    reserved_microusd character varying(255) DEFAULT NULL::character varying,
    settled_microusd character varying(255) DEFAULT NULL::character varying,
    finish_by timestamp without time zone,
    created_at timestamp without time zone
);


--
-- Name: provider_credit_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_credit_keys (
    id character varying(255) NOT NULL,
    pool_id character varying(255) DEFAULT NULL::character varying,
    expires_at timestamp without time zone
);


--
-- Name: provider_credit_pools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_credit_pools (
    id character varying(255) NOT NULL,
    budget_microusd character varying(255) DEFAULT NULL::character varying,
    tracked_commitment_microusd character varying(255) DEFAULT '0'::character varying,
    balance_source character varying(255) DEFAULT NULL::character varying,
    grant_microusd character varying(255) DEFAULT NULL::character varying,
    remaining_microusd character varying(255) DEFAULT NULL::character varying,
    expires_at timestamp without time zone,
    renewal_day integer,
    monthly_grant_microusd character varying(255) DEFAULT NULL::character varying,
    allow_paid boolean DEFAULT false
);


--
-- Name: recipe_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_cache (
    id uuid NOT NULL,
    slug character varying(255) DEFAULT NULL::character varying,
    provider character varying(255) DEFAULT NULL::character varying,
    title character varying(255) DEFAULT NULL::character varying,
    recipe_data text,
    fetched_at integer
);


--
-- Name: redeemed_gift_cards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.redeemed_gift_cards (
    id uuid NOT NULL,
    encrypted_gift_card_code character varying(255) DEFAULT NULL::character varying,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    credits_value integer,
    redeemed_at timestamp without time zone,
    gift_card_id uuid
);


--
-- Name: referral_attributions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.referral_attributions (
    id uuid NOT NULL,
    campaign_id uuid,
    referral_profile_id uuid,
    referral_code character varying(255) DEFAULT NULL::character varying,
    referrer_user_id_hash character varying(255) DEFAULT NULL::character varying,
    referred_user_id_hash character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT 'pending'::character varying,
    captured_at timestamp without time zone,
    expires_at timestamp without time zone,
    rewarded_at timestamp without time zone,
    rewarded_order_id character varying(255) DEFAULT NULL::character varying,
    referred_stripe_customer_id_hash character varying(255) DEFAULT NULL::character varying,
    payment_method_fingerprint_hash character varying(255) DEFAULT NULL::character varying,
    rejection_reason character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: referral_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.referral_campaigns (
    id uuid NOT NULL,
    name character varying(255) DEFAULT NULL::character varying,
    is_active boolean DEFAULT true,
    cloud_only boolean DEFAULT true,
    credits_per_referrer integer DEFAULT 2000,
    credits_per_referred_user integer DEFAULT 2000,
    max_total_credits integer,
    credits_awarded integer DEFAULT 0,
    max_successful_referrals_per_user integer DEFAULT 10,
    min_purchase_amount_cents integer DEFAULT 1000,
    attribution_expires_days integer DEFAULT 7,
    starts_at timestamp without time zone,
    ends_at timestamp without time zone,
    created_at timestamp without time zone,
    notes text
);


--
-- Name: referral_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.referral_profiles (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    referral_code character varying(255) DEFAULT NULL::character varying,
    successful_referrals_count integer DEFAULT 0,
    disabled_at timestamp without time zone,
    created_at timestamp without time zone,
    updated_at timestamp without time zone
);


--
-- Name: referral_rewards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.referral_rewards (
    id uuid NOT NULL,
    attribution_id uuid,
    campaign_id uuid,
    recipient_user_id_hash character varying(255) DEFAULT NULL::character varying,
    role character varying(255) DEFAULT NULL::character varying,
    credits_awarded integer,
    order_id character varying(255) DEFAULT NULL::character varying,
    idempotency_key character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone
);


--
-- Name: reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reminders (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_prompt text,
    encrypted_chat_history text,
    encrypted_new_chat_title text,
    encrypted_notification_context text,
    notification_preview_token_hash character varying(255) DEFAULT NULL::character varying,
    notification_preview_expires_at integer,
    encrypted_target_chat_id character varying(255) DEFAULT NULL::character varying,
    encrypted_created_in_chat_id character varying(255) DEFAULT NULL::character varying,
    vault_key_id character varying(255) DEFAULT NULL::character varying,
    trigger_at integer,
    trigger_type character varying(255) DEFAULT NULL::character varying,
    timezone character varying(255) DEFAULT NULL::character varying,
    target_type character varying(255) DEFAULT NULL::character varying,
    repeat_config json,
    random_config json,
    status character varying(255) DEFAULT NULL::character varying,
    response_type character varying(255) DEFAULT NULL::character varying,
    occurrence_count integer,
    created_at integer
);


--
-- Name: safety_appeals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.safety_appeals (
    id uuid NOT NULL,
    user_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    explanation text,
    consent_share_requests boolean,
    flagged_requests json,
    attachment_data_url text,
    admin_question text,
    user_reply text,
    decision character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    decision_due_at timestamp without time zone,
    decided_at timestamp without time zone,
    purge_after timestamp without time zone
);


--
-- Name: safety_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.safety_audit_log (
    id uuid NOT NULL,
    "timestamp" integer,
    user_id character varying(255) DEFAULT NULL::character varying,
    stage character varying(255) DEFAULT NULL::character varying,
    decision character varying(255) DEFAULT NULL::character varying,
    category character varying(255) DEFAULT NULL::character varying,
    severity character varying(255) DEFAULT NULL::character varying,
    strike_weight integer,
    sightengine_json json,
    vlm_json json,
    safeguard_reasoning text,
    provider character varying(255) DEFAULT NULL::character varying,
    model character varying(255) DEFAULT NULL::character varying,
    source_embed_id uuid,
    output_embed_id uuid,
    prompt_hash character varying(255) DEFAULT NULL::character varying,
    prompt_language character varying(255) DEFAULT NULL::character varying,
    assistant_response_id character varying(255) DEFAULT NULL::character varying
);


--
-- Name: server_admins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_admins (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    granted_at character varying(255) DEFAULT NULL::character varying,
    is_active boolean DEFAULT true,
    revoked_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: server_stats_global_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_stats_global_daily (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    new_users_registered integer DEFAULT 0,
    new_users_finished_signup integer DEFAULT 0,
    income_eur_cents character varying(255) DEFAULT '0'::character varying,
    credits_sold integer DEFAULT 0,
    credits_used integer DEFAULT 0,
    messages_sent integer DEFAULT 0,
    chats_created integer DEFAULT 0,
    embeds_created integer DEFAULT 0,
    usage_entries_created integer DEFAULT 0,
    usage_entries_by_app json,
    purchase_count integer DEFAULT 0,
    purchases_by_provider json,
    gift_cards_created integer DEFAULT 0,
    gift_cards_redeemed integer DEFAULT 0,
    free_testing_credits_granted integer DEFAULT 0,
    free_testing_grants_created integer DEFAULT 0,
    subscription_creations integer DEFAULT 0,
    subscription_cancellations integer DEFAULT 0,
    deleted_accounts integer DEFAULT 0,
    total_input_tokens character varying(255) DEFAULT '0'::character varying,
    total_output_tokens character varying(255) DEFAULT '0'::character varying,
    liability_total character varying(255) DEFAULT '0'::character varying,
    active_subscriptions integer DEFAULT 0,
    total_regular_users integer DEFAULT 0,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: server_stats_global_monthly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_stats_global_monthly (
    id uuid NOT NULL,
    year_month character varying(255) DEFAULT NULL::character varying,
    new_users_registered integer DEFAULT 0,
    new_users_finished_signup integer DEFAULT 0,
    income_eur_cents character varying(255) DEFAULT '0'::character varying,
    credits_sold integer DEFAULT 0,
    credits_used integer DEFAULT 0,
    messages_sent integer DEFAULT 0,
    chats_created integer DEFAULT 0,
    embeds_created integer DEFAULT 0,
    usage_entries_created integer DEFAULT 0,
    usage_entries_by_app json,
    purchase_count integer DEFAULT 0,
    purchases_by_provider json,
    gift_cards_created integer DEFAULT 0,
    gift_cards_redeemed integer DEFAULT 0,
    free_testing_credits_granted integer DEFAULT 0,
    free_testing_grants_created integer DEFAULT 0,
    subscription_creations integer DEFAULT 0,
    subscription_cancellations integer DEFAULT 0,
    deleted_accounts integer DEFAULT 0,
    total_input_tokens character varying(255) DEFAULT '0'::character varying,
    total_output_tokens character varying(255) DEFAULT '0'::character varying,
    liability_total character varying(255) DEFAULT '0'::character varying,
    active_subscriptions integer DEFAULT 0,
    total_regular_users integer DEFAULT 0,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: session_security_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_security_states (
    id uuid NOT NULL,
    token_hash character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    logical_session_id uuid,
    expires_at integer,
    revoked boolean DEFAULT false,
    retired boolean DEFAULT false,
    strong_verified_at integer,
    proof_method character varying(255) DEFAULT NULL::character varying,
    verified_login_method character varying(255) DEFAULT NULL::character varying,
    verified_credential_version integer,
    verified_lookup_digest character varying(255) DEFAULT NULL::character varying,
    login_verified_at integer,
    risk_pending boolean DEFAULT false
);


--
-- Name: share_short_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.share_short_links (
    id uuid NOT NULL,
    token character varying(255) DEFAULT NULL::character varying,
    encrypted_url text,
    content_type character varying(255) DEFAULT NULL::character varying,
    content_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    password_protected boolean DEFAULT false,
    expires_at integer,
    revoked_at integer,
    created_at integer,
    updated_at integer
);


--
-- Name: signup_funnel_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.signup_funnel_daily (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    started_basics integer DEFAULT 0,
    email_confirmed integer DEFAULT 0,
    auth_password_setup integer DEFAULT 0,
    auth_passkey_setup integer DEFAULT 0,
    recovery_key_saved integer DEFAULT 0,
    reached_payment integer DEFAULT 0,
    payment_completed integer DEFAULT 0,
    payment_completed_eu integer DEFAULT 0,
    payment_completed_non_eu integer DEFAULT 0,
    auto_topup_setup integer DEFAULT 0,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: storage_billing_owner_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_billing_owner_state (
    id character varying(255) NOT NULL,
    user_id uuid,
    episode_id uuid,
    warning_count integer DEFAULT 0,
    first_warning_at integer,
    last_warning_at integer,
    deadline_at integer,
    advertised_not_before_at integer,
    warning_manual_review_at timestamp without time zone,
    warning_manual_review_reason character varying(255) DEFAULT NULL::character varying,
    closed_at timestamp without time zone,
    selection_hash character varying(255) DEFAULT NULL::character varying,
    selection_at integer,
    selection_source_version character varying(255) DEFAULT NULL::character varying,
    selection_policy_version character varying(255) DEFAULT NULL::character varying,
    selected_bytes character varying(255) DEFAULT NULL::character varying,
    warned_period_ids json,
    expiry_audit json,
    updated_at timestamp without time zone
);


--
-- Name: storage_billing_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_billing_periods (
    id character varying(255) NOT NULL,
    user_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    period_start_at integer,
    measured_bytes character varying(255) DEFAULT NULL::character varying,
    credits_due integer,
    free_bytes character varying(255) DEFAULT NULL::character varying,
    credits_per_gib integer,
    policy_version character varying(255) DEFAULT NULL::character varying,
    source_version character varying(255) DEFAULT NULL::character varying,
    category_bytes json,
    charge_id character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    paid_at timestamp without time zone,
    waived_at timestamp without time zone,
    waived_episode_id uuid,
    waiver_audit json
);


--
-- Name: storage_billing_warning_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_billing_warning_units (
    id character varying(255) NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    episode_id uuid,
    unit_id character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    resource_id character varying(255) DEFAULT NULL::character varying,
    oldest_at integer,
    bytes character varying(255) DEFAULT NULL::character varying,
    fingerprint character varying(255) DEFAULT NULL::character varying,
    membership json,
    object_references json,
    created_at timestamp without time zone
);


--
-- Name: storage_deletion_tombstones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_deletion_tombstones (
    id uuid NOT NULL,
    idempotency_key character varying(255) DEFAULT NULL::character varying,
    logical_bucket character varying(255) DEFAULT NULL::character varying,
    object_key text,
    generations json,
    generation_keys json,
    purge_states json,
    state character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    attempts integer DEFAULT 0,
    last_error_code character varying(255) DEFAULT NULL::character varying,
    next_attempt_at timestamp without time zone,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    completed_at timestamp without time zone
);


--
-- Name: storage_region_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_region_health (
    id uuid NOT NULL,
    region character varying(255) DEFAULT NULL::character varying,
    failure_count integer DEFAULT 0,
    open_until timestamp without time zone,
    probe_succeeded boolean DEFAULT false,
    reconciled boolean DEFAULT false,
    last_error_code character varying(255) DEFAULT NULL::character varying,
    updated_at timestamp without time zone
);


--
-- Name: storage_replication_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.storage_replication_jobs (
    id uuid NOT NULL,
    idempotency_key character varying(255) DEFAULT NULL::character varying,
    logical_bucket character varying(255) DEFAULT NULL::character varying,
    object_key text,
    generation integer,
    checksum character varying(255) DEFAULT NULL::character varying,
    active_region character varying(255) DEFAULT NULL::character varying,
    desired_regions json,
    region_states json,
    state character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    attempts integer DEFAULT 0,
    last_error_code character varying(255) DEFAULT NULL::character varying,
    next_attempt_at timestamp without time zone,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    completed_at timestamp without time zone
);


--
-- Name: sub_chat_orchestration_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sub_chat_orchestration_batches (
    id uuid NOT NULL,
    orchestration_id uuid,
    parent_chat_id uuid,
    parent_depth integer,
    child_count integer,
    terminal_count integer DEFAULT 0,
    continuation_claimed boolean DEFAULT false,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    continuation_claimed_at timestamp without time zone,
    continuation_task_id uuid,
    continuation_dispatched_at timestamp without time zone
);


--
-- Name: sub_chat_orchestration_children; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sub_chat_orchestration_children (
    id uuid NOT NULL,
    orchestration_id uuid,
    batch_id uuid,
    child_chat_id uuid,
    parent_chat_id uuid,
    user_message_id character varying(255) DEFAULT NULL::character varying,
    depth integer,
    dispatch_token_hash character varying(255) DEFAULT NULL::character varying,
    inference_task_id uuid,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    spawn_kind character varying(255) DEFAULT 'sub_chat'::character varying,
    dispatched_at timestamp without time zone,
    terminal_at timestamp without time zone
);


--
-- Name: sub_chat_orchestration_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sub_chat_orchestration_operations (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    charge_id character varying(255) DEFAULT NULL::character varying,
    orchestration_id uuid,
    root_chat_id uuid,
    actual_chat_id uuid,
    depth integer,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    phase character varying(255) DEFAULT NULL::character varying,
    quoted_credits integer,
    actual_credits integer,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    settled_at timestamp without time zone
);


--
-- Name: sub_chat_orchestrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sub_chat_orchestrations (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    root_chat_id uuid,
    root_turn_id uuid,
    max_depth integer,
    descendant_limit integer,
    descendant_count integer DEFAULT 0,
    credit_limit integer,
    reserved_credits integer DEFAULT 0,
    spent_credits integer DEFAULT 0,
    approved boolean DEFAULT false,
    status character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    created_at timestamp without time zone,
    updated_at timestamp without time zone,
    expires_at timestamp without time zone,
    terminal_at timestamp without time zone,
    research_stage character varying(255) DEFAULT NULL::character varying,
    research_batch_id uuid,
    verifier_batch_id uuid
);


--
-- Name: task_external_chat_deletions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.task_external_chat_deletions (
    scope text NOT NULL,
    provider text NOT NULL,
    lookup_hash text NOT NULL,
    event_id text NOT NULL,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: team_access_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_access_requests (
    id uuid NOT NULL,
    access_request_id character varying(255) DEFAULT NULL::character varying,
    invite_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    verified_email_domain character varying(255) DEFAULT NULL::character varying,
    encrypted_member_profile text,
    role character varying(255) DEFAULT NULL::character varying,
    encrypted_team_key text,
    status character varying(255) DEFAULT 'pending_access_approval'::character varying,
    requested_at integer,
    approved_at integer,
    rejected_at integer,
    resolved_by_user_hash character varying(255) DEFAULT NULL::character varying
);


--
-- Name: team_connected_account_grants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_connected_account_grants (
    id uuid NOT NULL,
    connected_account_id_hash character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    role_snapshot character varying(255) DEFAULT NULL::character varying,
    encrypted_account_secret_key text,
    allowed_actions_hash character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    revoked_at integer
);


--
-- Name: team_credit_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_credit_accounts (
    id uuid NOT NULL,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    encrypted_balance text,
    balance_credits integer DEFAULT 0,
    version integer DEFAULT 1,
    updated_at integer
);


--
-- Name: team_credit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_credit_events (
    id uuid NOT NULL,
    event_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    event_type character varying(255) DEFAULT NULL::character varying,
    amount integer,
    encrypted_metadata text,
    created_at integer
);


--
-- Name: team_data_exports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_data_exports (
    id uuid NOT NULL,
    export_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    artifact_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_manifest text,
    status character varying(255) DEFAULT 'ready'::character varying,
    created_at integer,
    expires_at integer
);


--
-- Name: team_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_invites (
    id uuid NOT NULL,
    invite_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    hashed_recipient_email character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    encrypted_recipient_hint text,
    encrypted_invite_team_key text,
    invite_key_kdf_context json,
    role character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    created_by_hash character varying(255) DEFAULT NULL::character varying,
    one_time_token_hash character varying(255) DEFAULT NULL::character varying,
    sent_at integer,
    expires_at integer,
    created_at integer,
    accepted_at integer,
    declined_at integer,
    revoked_at integer
);


--
-- Name: team_key_wrappers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_key_wrappers (
    id uuid NOT NULL,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer DEFAULT 1,
    encrypted_team_key text,
    encrypted_team_key_v2 text,
    status character varying(255) DEFAULT 'active'::character varying,
    created_at integer,
    revoked_at integer
);


--
-- Name: team_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_memberships (
    id uuid NOT NULL,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    encrypted_member_profile text,
    role character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    invited_by_hash character varying(255) DEFAULT NULL::character varying,
    joined_at integer,
    removed_at integer,
    created_at integer,
    updated_at integer
);


--
-- Name: team_storage_billing_owner_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_storage_billing_owner_state (
    id character varying(255) NOT NULL,
    owner_kind character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    episode_id uuid,
    warning_count integer DEFAULT 0,
    first_warning_at integer,
    last_warning_at integer,
    deadline_at integer,
    advertised_not_before_at integer,
    warning_manual_review_at timestamp without time zone,
    warning_manual_review_reason character varying(255) DEFAULT NULL::character varying,
    selection_hash character varying(255) DEFAULT NULL::character varying,
    selection_at integer,
    selection_source_version character varying(255) DEFAULT NULL::character varying,
    selection_policy_version character varying(255) DEFAULT NULL::character varying,
    selected_bytes character varying(255) DEFAULT NULL::character varying,
    warned_period_ids json,
    warned_recipient_hashes json,
    expiry_audit json,
    updated_at timestamp without time zone
);


--
-- Name: team_storage_billing_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_storage_billing_periods (
    id character varying(255) NOT NULL,
    owner_kind character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    period_start_at integer,
    measured_bytes character varying(255) DEFAULT NULL::character varying,
    credits_due integer,
    free_bytes character varying(255) DEFAULT NULL::character varying,
    credits_per_gib integer,
    policy_version character varying(255) DEFAULT NULL::character varying,
    source_version character varying(255) DEFAULT NULL::character varying,
    category_bytes json,
    charge_id character varying(255) DEFAULT NULL::character varying,
    state character varying(255) DEFAULT NULL::character varying,
    created_at timestamp without time zone,
    paid_at timestamp without time zone,
    waived_at timestamp without time zone,
    waived_episode_id uuid,
    waiver_audit json
);


--
-- Name: team_storage_billing_warning_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_storage_billing_warning_units (
    id character varying(255) NOT NULL,
    owner_kind character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    episode_id uuid,
    unit_id character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    resource_id character varying(255) DEFAULT NULL::character varying,
    oldest_at integer,
    bytes character varying(255) DEFAULT NULL::character varying,
    fingerprint character varying(255) DEFAULT NULL::character varying,
    membership json,
    object_references json,
    created_at timestamp without time zone
);


--
-- Name: team_usage_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_usage_events (
    id uuid NOT NULL,
    event_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    actor_user_hash character varying(255) DEFAULT NULL::character varying,
    workspace_type character varying(255) DEFAULT NULL::character varying,
    object_id_hash character varying(255) DEFAULT NULL::character varying,
    credit_amount integer,
    encrypted_llm_usage_breakdown text,
    llm_usage_vault_key_id character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.teams (
    id uuid NOT NULL,
    team_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    slug character varying(255) DEFAULT NULL::character varying,
    encrypted_name text,
    encrypted_description text,
    encrypted_profile_image_metadata text,
    profile_image_s3_key character varying(255) DEFAULT NULL::character varying,
    encrypted_profile_image_aes_key text,
    profile_image_aes_nonce character varying(255) DEFAULT NULL::character varying,
    profile_image_vault_key_id character varying(255) DEFAULT NULL::character varying,
    profile_image_updated_at integer,
    encrypted_billing_profile text,
    security_policy json,
    created_by_user_hash character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT 'active'::character varying,
    team_key_epoch integer DEFAULT 1,
    rotation_pending boolean DEFAULT false,
    encrypted_previous_team_keys text,
    created_at integer,
    updated_at integer
);


--
-- Name: test_catalog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_catalog (
    id uuid NOT NULL,
    test_key character varying(255) DEFAULT NULL::character varying,
    suite character varying(255) DEFAULT NULL::character varying,
    test_name character varying(255) DEFAULT NULL::character varying,
    file_path character varying(255) DEFAULT NULL::character varying,
    verification_command character varying(255) DEFAULT NULL::character varying,
    metadata json
);


--
-- Name: test_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_claims (
    id uuid NOT NULL,
    claim_key character varying(255) DEFAULT NULL::character varying,
    lease_id character varying(255) DEFAULT NULL::character varying,
    group_id character varying(255) DEFAULT NULL::character varying,
    campaign_key character varying(255) DEFAULT NULL::character varying,
    debug_group_key character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    session_id character varying(255) DEFAULT NULL::character varying,
    worker_id character varying(255) DEFAULT NULL::character varying,
    leased_at character varying(255) DEFAULT NULL::character varying,
    expires_at character varying(255) DEFAULT NULL::character varying,
    expires_at_unix integer,
    updated_at character varying(255) DEFAULT NULL::character varying,
    completed_at character varying(255) DEFAULT NULL::character varying,
    completed_commit character varying(255) DEFAULT NULL::character varying,
    commit character varying(255) DEFAULT NULL::character varying,
    released_at character varying(255) DEFAULT NULL::character varying,
    release_reason text,
    entry_json json
);


--
-- Name: test_current_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_current_state (
    id uuid NOT NULL,
    test_key character varying(255) DEFAULT NULL::character varying,
    suite character varying(255) DEFAULT NULL::character varying,
    test_name character varying(255) DEFAULT NULL::character varying,
    stable_status character varying(255) DEFAULT NULL::character varying,
    stable_result_key character varying(255) DEFAULT NULL::character varying,
    stable_run_key character varying(255) DEFAULT NULL::character varying,
    active_status character varying(255) DEFAULT NULL::character varying,
    active_run_key character varying(255) DEFAULT NULL::character varying,
    triage_group_id character varying(255) DEFAULT NULL::character varying,
    error_summary text,
    metadata json,
    updated_at character varying(255) DEFAULT NULL::character varying,
    updated_at_unix integer
);


--
-- Name: test_debug_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_debug_campaigns (
    id uuid NOT NULL,
    campaign_key character varying(255) DEFAULT NULL::character varying,
    title character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    session_id character varying(255) DEFAULT NULL::character varying,
    source_run_keys json,
    selected_test_keys json,
    selected_group_keys json,
    current_group_key character varying(255) DEFAULT NULL::character varying,
    completion_policy json,
    blocker json,
    metadata json,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying,
    completed_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: test_debug_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_debug_groups (
    id uuid NOT NULL,
    group_key character varying(255) DEFAULT NULL::character varying,
    campaign_key character varying(255) DEFAULT NULL::character varying,
    triage_group_id character varying(255) DEFAULT NULL::character varying,
    parent_group_key character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    member_test_keys json,
    observed_failure text,
    expected_behavior text,
    acceptance_criteria json,
    root_cause json,
    attempts json,
    red_evidence json,
    green_evidence json,
    blocker json,
    metadata json,
    verification_command text,
    fixing_commit character varying(255) DEFAULT NULL::character varying,
    selected_at character varying(255) DEFAULT NULL::character varying,
    selected_at_unix integer,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: test_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_results (
    id uuid NOT NULL,
    result_key character varying(255) DEFAULT NULL::character varying,
    run_key character varying(255) DEFAULT NULL::character varying,
    test_key character varying(255) DEFAULT NULL::character varying,
    suite character varying(255) DEFAULT NULL::character varying,
    test_name character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    error_summary text,
    metadata json,
    created_at character varying(255) DEFAULT NULL::character varying,
    created_at_unix integer
);


--
-- Name: test_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.test_runs (
    id uuid NOT NULL,
    run_key character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    external_run_id character varying(255) DEFAULT NULL::character varying,
    workflow character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    git_sha character varying(255) DEFAULT NULL::character varying,
    git_branch character varying(255) DEFAULT NULL::character varying,
    environment character varying(255) DEFAULT NULL::character varying,
    requested_tests json,
    campaign_key character varying(255) DEFAULT NULL::character varying,
    debug_group_key character varying(255) DEFAULT NULL::character varying,
    summary json,
    record_json json,
    updated_at character varying(255) DEFAULT NULL::character varying,
    updated_at_unix integer
);


--
-- Name: upload_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.upload_files (
    id uuid NOT NULL,
    embed_id character varying(255) DEFAULT NULL::character varying,
    user_id character varying(255) DEFAULT NULL::character varying,
    content_hash character varying(255) DEFAULT NULL::character varying,
    original_filename character varying(255) DEFAULT NULL::character varying,
    content_type character varying(255) DEFAULT NULL::character varying,
    file_size_bytes integer,
    s3_base_url character varying(255) DEFAULT NULL::character varying,
    files_metadata json,
    aes_key character varying(255) DEFAULT NULL::character varying,
    aes_nonce character varying(255) DEFAULT NULL::character varying,
    vault_wrapped_aes_key character varying(255) DEFAULT NULL::character varying,
    malware_scan character varying(255) DEFAULT NULL::character varying,
    ai_detection json,
    created_at integer,
    page_count integer
);


--
-- Name: usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    skill_id character varying(255) DEFAULT NULL::character varying,
    type character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    root_chat_id character varying(255) DEFAULT NULL::character varying,
    actual_chat_id character varying(255) DEFAULT NULL::character varying,
    root_turn_id uuid,
    orchestration_id uuid,
    depth integer,
    charge_id character varying(255) DEFAULT NULL::character varying,
    operation_id character varying(255) DEFAULT NULL::character varying,
    message_id character varying(255) DEFAULT NULL::character varying,
    api_key_hash character varying(255) DEFAULT NULL::character varying,
    device_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_model_used character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_costs_total character varying(255) DEFAULT NULL::character varying,
    encrypted_llm_usage_breakdown text,
    encrypted_input_tokens character varying(255) DEFAULT NULL::character varying,
    encrypted_user_input_tokens character varying(255) DEFAULT NULL::character varying,
    encrypted_system_prompt_tokens character varying(255) DEFAULT NULL::character varying,
    encrypted_output_tokens character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_costs_system_prompt character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_costs_history character varying(255) DEFAULT NULL::character varying,
    encrypted_credits_costs_response character varying(255) DEFAULT NULL::character varying,
    encrypted_server_provider character varying(255) DEFAULT NULL::character varying,
    encrypted_server_region character varying(255) DEFAULT NULL::character varying,
    encrypted_code_run_filenames text,
    encrypted_code_run_duration_seconds character varying(255) DEFAULT NULL::character varying,
    tool_inference_iterations integer,
    created_at integer,
    updated_at integer
);


--
-- Name: usage_daily_api_key_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_daily_api_key_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    api_key_hash character varying(255) DEFAULT NULL::character varying,
    date character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_daily_app_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_daily_app_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    date character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_daily_chat_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_daily_chat_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    date character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_monthly_api_key_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_monthly_api_key_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    api_key_hash character varying(255) DEFAULT NULL::character varying,
    year_month character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    is_archived boolean DEFAULT false,
    archive_s3_key character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_monthly_app_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_monthly_app_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    year_month character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    is_archived boolean DEFAULT false,
    archive_s3_key character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_monthly_chat_summaries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_monthly_chat_summaries (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    year_month character varying(255) DEFAULT NULL::character varying,
    total_credits integer,
    entry_count integer,
    is_archived boolean DEFAULT false,
    archive_s3_key character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: usage_period_rollups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_period_rollups (
    id uuid NOT NULL,
    user_id_hash character varying(255) DEFAULT NULL::character varying,
    granularity character varying(255) DEFAULT NULL::character varying,
    period_key character varying(255) DEFAULT NULL::character varying,
    period_start integer,
    period_end integer,
    rollup_version integer,
    encrypted_rollup_json text,
    entry_count integer,
    source_min_created_at integer,
    source_max_created_at integer,
    computed_at integer,
    stale_reason character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: user_app_settings_and_memories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_app_settings_and_memories (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    app_id character varying(255) DEFAULT NULL::character varying,
    item_key character varying(255) DEFAULT NULL::character varying,
    item_type character varying(255) DEFAULT NULL::character varying,
    encrypted_app_key character varying(255) DEFAULT NULL::character varying,
    encrypted_item_json text,
    created_at integer,
    updated_at integer,
    sequence_number integer,
    item_version integer DEFAULT 1
);


--
-- Name: user_chat_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_chat_preferences (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id character varying(255) DEFAULT NULL::character varying,
    encrypted_selected_ai_model text,
    preference_v integer DEFAULT 1,
    updated_at integer
);


--
-- Name: user_check_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_check_revisions (
    id uuid NOT NULL,
    revision_id character varying(255) DEFAULT NULL::character varying,
    check_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    revision_number integer,
    base_revision_id character varying(255) DEFAULT NULL::character varying,
    definition_hash character varying(255) DEFAULT NULL::character varying,
    requires_deterministic boolean DEFAULT false,
    sources json,
    encrypted_definition text,
    created_at integer
);


--
-- Name: user_check_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_check_runs (
    id uuid NOT NULL,
    run_id character varying(255) DEFAULT NULL::character varying,
    check_id character varying(255) DEFAULT NULL::character varying,
    check_revision_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    subject_revision character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    finished_at integer,
    encrypted_summary text
);


--
-- Name: user_check_source_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_check_source_results (
    id uuid NOT NULL,
    run_id character varying(255) DEFAULT NULL::character varying,
    check_id character varying(255) DEFAULT NULL::character varying,
    source_binding_id character varying(255) DEFAULT NULL::character varying,
    source_kind character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    test_result_embed_id character varying(255) DEFAULT NULL::character varying,
    ai_score real,
    ai_threshold real,
    human_decision character varying(255) DEFAULT NULL::character varying,
    confirmer_hash character varying(255) DEFAULT NULL::character varying,
    confirmed_at integer,
    encrypted_result text,
    updated_at integer
);


--
-- Name: user_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_checks (
    id uuid NOT NULL,
    check_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    home_project_hash character varying(255) DEFAULT NULL::character varying,
    linked_project_hashes json,
    status character varying(255) DEFAULT NULL::character varying,
    current_revision_id character varying(255) DEFAULT NULL::character varying,
    current_revision_number integer,
    encrypted_title text,
    encrypted_description text,
    key_wrappers json,
    created_at integer,
    updated_at integer
);


--
-- Name: user_daily_inspirations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_daily_inspirations (
    id uuid NOT NULL,
    daily_inspiration_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    embed_id character varying(255) DEFAULT NULL::character varying,
    encrypted_phrase text,
    encrypted_assistant_response text,
    encrypted_title text,
    encrypted_category text,
    encrypted_icon text,
    encrypted_video_metadata text,
    encrypted_wiki_metadata text,
    encrypted_feature_metadata text,
    encrypted_follow_up_suggestions text,
    is_opened boolean DEFAULT false,
    opened_chat_id character varying(255) DEFAULT NULL::character varying,
    generated_at integer,
    content_type character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer
);


--
-- Name: user_passkeys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_passkeys (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    credential_id character varying(255) DEFAULT NULL::character varying,
    public_key_jwk json,
    public_key_cose text,
    aaguid uuid,
    sign_count integer DEFAULT 0,
    usage_count integer DEFAULT 0,
    encrypted_device_name character varying(255) DEFAULT NULL::character varying,
    registered_at character varying(255) DEFAULT NULL::character varying,
    last_used_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: user_plan_acceptance_criteria; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_acceptance_criteria (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    criterion_id character varying(255) DEFAULT NULL::character varying,
    type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    required boolean DEFAULT true,
    linked_task_ids json,
    verification_ids json,
    coverage_status character varying(255) DEFAULT 'uncovered'::character varying,
    verification_scope character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    encrypted_text text,
    encrypted_evidence text,
    encrypted_coverage_note text,
    encrypted_waiver_reason text
);


--
-- Name: user_plan_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_activity (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    actor_type character varying(255) DEFAULT NULL::character varying,
    actor_hash character varying(255) DEFAULT NULL::character varying,
    event_type character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    encrypted_message text,
    encrypted_snapshot text
);


--
-- Name: user_plan_artifacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_artifacts (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    artifact_id character varying(255) DEFAULT NULL::character varying,
    artifact_type character varying(255) DEFAULT NULL::character varying,
    linked_task_id character varying(255) DEFAULT NULL::character varying,
    linked_step_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    encrypted_label text,
    encrypted_private_metadata text
);


--
-- Name: user_plan_assumptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_assumptions (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    assumption_id character varying(255) DEFAULT NULL::character varying,
    category character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    required_before character varying(255) DEFAULT NULL::character varying,
    linked_sub_chat_id character varying(255) DEFAULT NULL::character varying,
    linked_task_id character varying(255) DEFAULT NULL::character varying,
    linked_criterion_ids json,
    source_count integer DEFAULT 0,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    encrypted_text text,
    encrypted_corrected_text text,
    encrypted_evidence_summary text,
    encrypted_blocker_reason text,
    encrypted_waiver_reason text,
    encrypted_sources text
);


--
-- Name: user_plan_check_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_check_links (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    check_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    required boolean DEFAULT true,
    criterion_id character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: user_plan_execution_contexts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_execution_contexts (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_primary_chat_id character varying(255) DEFAULT NULL::character varying,
    context_version integer DEFAULT 1,
    created_at integer,
    expires_at integer,
    consumed_at integer,
    vault_encrypted_context text
);


--
-- Name: user_plan_key_wrappers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_key_wrappers (
    id uuid NOT NULL,
    hashed_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    key_type character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_context_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer,
    encrypted_plan_key text,
    created_at integer,
    expires_at integer,
    wrapper_version integer DEFAULT 1
);


--
-- Name: user_plan_learnings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_learnings (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    learning_id character varying(255) DEFAULT NULL::character varying,
    type character varying(255) DEFAULT NULL::character varying,
    target_kind character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    severity character varying(255) DEFAULT NULL::character varying,
    confidence character varying(255) DEFAULT NULL::character varying,
    linked_task_ids json,
    linked_check_ids json,
    applied_task_id character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    encrypted_title text,
    encrypted_observation text,
    encrypted_root_cause text,
    encrypted_suggested_change text,
    encrypted_evidence_summary text,
    encrypted_task_draft text,
    encrypted_rejection_reason text
);


--
-- Name: user_plan_reference_patterns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_reference_patterns (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    pattern_id character varying(255) DEFAULT NULL::character varying,
    category character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    required_before character varying(255) DEFAULT NULL::character varying,
    source_count integer DEFAULT 0,
    linked_task_ids json,
    linked_check_ids json,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    encrypted_title text,
    encrypted_description text,
    encrypted_sources text,
    encrypted_match_rules text,
    encrypted_anti_patterns text,
    encrypted_evidence_summary text,
    encrypted_waiver_reason text
);


--
-- Name: user_plan_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_revisions (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    revision_id character varying(255) DEFAULT NULL::character varying,
    revision_number integer,
    fingerprint character varying(255) DEFAULT NULL::character varying,
    approval_state character varying(255) DEFAULT NULL::character varying,
    approved_at integer,
    approved_by_hash character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    linked_project_hashes json,
    created_at integer,
    encrypted_snapshot text
);


--
-- Name: user_plan_verification_artifacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_verification_artifacts (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    verification_id character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    artifact_id character varying(255) DEFAULT NULL::character varying,
    artifact_kind character varying(255) DEFAULT NULL::character varying,
    mime_type character varying(255) DEFAULT NULL::character varying,
    byte_size integer,
    created_at integer,
    encrypted_label text,
    encrypted_url_or_embed_ref text,
    encrypted_private_metadata text
);


--
-- Name: user_plan_verification_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_verification_runs (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    verification_id character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    runner_kind character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    exit_code integer,
    source_embed_id character varying(255) DEFAULT NULL::character varying,
    started_at integer,
    finished_at integer,
    duration_ms integer,
    artifact_count integer DEFAULT 0,
    created_at integer,
    encrypted_command text,
    encrypted_summary text,
    encrypted_step_timeline text,
    encrypted_stdout text,
    encrypted_stderr text,
    encrypted_environment text
);


--
-- Name: user_plan_verifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plan_verifications (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    verification_id character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    phase character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    lifecycle_status character varying(255) DEFAULT NULL::character varying,
    required_for_done boolean DEFAULT true,
    covers json,
    source_hash character varying(255) DEFAULT NULL::character varying,
    threshold integer,
    score integer,
    confidence character varying(255) DEFAULT NULL::character varying,
    linked_task_id character varying(255) DEFAULT NULL::character varying,
    linked_sub_chat_id character varying(255) DEFAULT NULL::character varying,
    source_embed_id character varying(255) DEFAULT NULL::character varying,
    runner_kind character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer,
    encrypted_description text,
    encrypted_command text,
    encrypted_evaluation_prompt text,
    encrypted_evaluator_instructions text,
    encrypted_expected_result text,
    encrypted_result_summary text,
    encrypted_required_fixes text,
    encrypted_source_path text,
    encrypted_red_phase_reason text
);


--
-- Name: user_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_plans (
    id uuid NOT NULL,
    plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    primary_chat_id uuid,
    hashed_primary_chat_id character varying(255) DEFAULT NULL::character varying,
    linked_project_hashes json,
    continuation_state character varying(255) DEFAULT NULL::character varying,
    approval_state character varying(255) DEFAULT NULL::character varying,
    submitted_revision_id character varying(255) DEFAULT NULL::character varying,
    approved_revision_id character varying(255) DEFAULT NULL::character varying,
    approved_at integer,
    approved_by_hash character varying(255) DEFAULT NULL::character varying,
    planner_focus_id character varying(255) DEFAULT NULL::character varying,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    completed_at integer,
    encrypted_title text,
    encrypted_slug text,
    slug_lookup_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_goal text,
    encrypted_scope_in text,
    encrypted_scope_out text,
    encrypted_user_flows text,
    encrypted_linked_project_ids text,
    encrypted_assumptions text,
    encrypted_open_questions text,
    encrypted_constraints text,
    encrypted_decisions text,
    encrypted_risks text,
    encrypted_reference_patterns text,
    encrypted_context text,
    encrypted_continuation_policy text
);


--
-- Name: user_specification_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_specification_revisions (
    id uuid NOT NULL,
    revision_id character varying(255) DEFAULT NULL::character varying,
    specification_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    home_project_hash character varying(255) DEFAULT NULL::character varying,
    revision_number integer,
    supersedes_revision_id character varying(255) DEFAULT NULL::character varying,
    content_hash character varying(255) DEFAULT NULL::character varying,
    project_surface_catalog_revision_id character varying(255) DEFAULT NULL::character varying,
    encrypted_title text,
    encrypted_summary text,
    encrypted_specification_document text,
    approval_state character varying(255) DEFAULT NULL::character varying,
    approved_by_hash character varying(255) DEFAULT NULL::character varying,
    approved_at integer,
    created_at integer
);


--
-- Name: user_specifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_specifications (
    id uuid NOT NULL,
    specification_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    home_project_hash character varying(255) DEFAULT NULL::character varying,
    linked_project_hashes json,
    current_revision_id character varying(255) DEFAULT NULL::character varying,
    current_revision_number integer,
    version integer DEFAULT 1,
    status character varying(255) DEFAULT NULL::character varying,
    encrypted_title text,
    encrypted_summary text,
    key_wrappers json,
    created_at integer,
    updated_at integer
);


--
-- Name: user_task_activity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_task_activity (
    id uuid NOT NULL,
    task_id character varying(255) DEFAULT NULL::character varying,
    hashed_task_id character varying(255) DEFAULT NULL::character varying,
    entry_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    actor_type character varying(255) DEFAULT NULL::character varying,
    actor_hash character varying(255) DEFAULT NULL::character varying,
    actor_display_name character varying(255) DEFAULT NULL::character varying,
    actor_profile_image_url character varying(255) DEFAULT NULL::character varying,
    actor_identity character varying(255) DEFAULT NULL::character varying,
    event_type character varying(255) DEFAULT NULL::character varying,
    source_surface character varying(255) DEFAULT NULL::character varying,
    previous_status character varying(255) DEFAULT NULL::character varying,
    next_status character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    encrypted_message text,
    encrypted_embed_key_material text,
    embed_refs json,
    encrypted_snapshot text,
    deleted_at integer,
    deleted_by_hash character varying(255) DEFAULT NULL::character varying,
    deleted_by_display_name character varying(255) DEFAULT NULL::character varying
);


--
-- Name: user_task_archives; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_task_archives (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    archive_s3_key character varying(255) DEFAULT NULL::character varying,
    task_count integer DEFAULT 0,
    archived_at integer,
    completed_before integer,
    retention_days integer DEFAULT 30,
    content_checksum character varying(255) DEFAULT NULL::character varying,
    encrypted_manifest text
);


--
-- Name: user_task_execution_contexts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_task_execution_contexts (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_task_id character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    encrypted_context text,
    created_at integer,
    expires_at integer
);


--
-- Name: user_task_key_wrappers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_task_key_wrappers (
    id uuid NOT NULL,
    hashed_task_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    key_type character varying(255) DEFAULT NULL::character varying,
    hashed_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    hashed_plan_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    team_key_epoch integer,
    encrypted_task_key text,
    created_at integer,
    expires_at integer,
    wrapper_version integer DEFAULT 1
);


--
-- Name: user_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_tasks (
    id uuid NOT NULL,
    task_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    assignee_type character varying(255) DEFAULT NULL::character varying,
    assignee_identity character varying(255) DEFAULT NULL::character varying,
    assignee_hash character varying(255) DEFAULT NULL::character varying,
    primary_chat_id uuid,
    linked_sub_chat_id character varying(255) DEFAULT NULL::character varying,
    hashed_primary_chat_id character varying(255) DEFAULT NULL::character varying,
    external_chat_provider character varying(255) DEFAULT NULL::character varying,
    external_chat_lookup_hash character varying(255) DEFAULT NULL::character varying,
    linked_project_hashes json,
    label_hashes json,
    parent_task_id character varying(255) DEFAULT NULL::character varying,
    plan_id character varying(255) DEFAULT NULL::character varying,
    task_type character varying(255) DEFAULT NULL::character varying,
    verification_id character varying(255) DEFAULT NULL::character varying,
    source_plan_id character varying(255) DEFAULT NULL::character varying,
    source_learning_id character varying(255) DEFAULT NULL::character varying,
    due_at integer,
    priority integer DEFAULT 0,
    "position" integer DEFAULT 0,
    version integer DEFAULT 1,
    created_at integer,
    updated_at integer,
    started_at integer,
    completed_at integer,
    blocked_reason_code character varying(255) DEFAULT NULL::character varying,
    queue_state character varying(255) DEFAULT NULL::character varying,
    ai_execution_state character varying(255) DEFAULT NULL::character varying,
    encrypted_title text,
    encrypted_slug text,
    slug_lookup_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_task_key text,
    encrypted_description text,
    encrypted_labels text,
    encrypted_tags text,
    encrypted_linked_project_ids text,
    encrypted_activity_summary text,
    encrypted_latest_instruction text,
    encrypted_external_chat_id text,
    encrypted_external_chat_title text,
    encrypted_blocked_reason text
);


--
-- Name: user_work_dependencies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_work_dependencies (
    id uuid NOT NULL,
    edge_id character varying(255) DEFAULT NULL::character varying,
    source_ref character varying(255) DEFAULT NULL::character varying,
    source_kind character varying(255) DEFAULT NULL::character varying,
    source_id character varying(255) DEFAULT NULL::character varying,
    target_ref character varying(255) DEFAULT NULL::character varying,
    target_kind character varying(255) DEFAULT NULL::character varying,
    target_id character varying(255) DEFAULT NULL::character varying,
    dependency_project_hash character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying
);


--
-- Name: web_analytics_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_analytics_daily (
    id uuid NOT NULL,
    date character varying(255) DEFAULT NULL::character varying,
    page_loads integer DEFAULT 0,
    unique_visits_approx integer DEFAULT 0,
    countries json,
    devices json,
    browsers json,
    os_families json,
    referrer_domains json,
    screen_classes json,
    session_duration_buckets json,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: webhooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhooks (
    id uuid NOT NULL,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    user_id uuid,
    key_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_name character varying(255) DEFAULT NULL::character varying,
    encrypted_key_prefix character varying(255) DEFAULT NULL::character varying,
    direction character varying(255) DEFAULT NULL::character varying,
    permissions json,
    require_confirmation boolean,
    message_template text,
    rate_limit_count integer,
    rate_limit_period character varying(255) DEFAULT NULL::character varying,
    is_active boolean,
    last_used_at character varying(255) DEFAULT NULL::character varying,
    created_at character varying(255) DEFAULT NULL::character varying,
    updated_at character varying(255) DEFAULT NULL::character varying,
    expires_at character varying(255) DEFAULT NULL::character varying
);


--
-- Name: workflow_assistant_proposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_assistant_proposals (
    id uuid NOT NULL,
    proposal_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    action character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    risk_level character varying(255) DEFAULT NULL::character varying,
    auto_execute_at integer,
    expires_at integer,
    resolved_at integer,
    result_id character varying(255) DEFAULT NULL::character varying,
    encrypted_payload_ref character varying(255) DEFAULT NULL::character varying,
    record_json json,
    created_at integer,
    updated_at integer
);


--
-- Name: workflow_authoring_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_authoring_operations (
    id uuid NOT NULL,
    operation_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    request_hash character varying(255) DEFAULT NULL::character varying,
    session_id character varying(255) DEFAULT NULL::character varying,
    undo_of_operation_id character varying(255) DEFAULT NULL::character varying,
    outcomes_json json,
    created_at integer
);


--
-- Name: workflow_chat_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_chat_deliveries (
    id uuid NOT NULL,
    delivery_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    message_id uuid,
    encrypted_payload text,
    status character varying(255) DEFAULT NULL::character varying,
    claim_generation integer,
    claim_token_hash character varying(255) DEFAULT NULL::character varying,
    claim_issued_at integer,
    claim_expires_at integer,
    claim_device_id character varying(255) DEFAULT NULL::character varying,
    encrypted_chat_metadata text,
    encrypted_message text,
    client_persisted_at integer,
    acknowledged_at integer,
    cancelled_at integer,
    expired_at integer,
    created_at integer,
    expires_at integer,
    workflow_id uuid,
    run_id uuid,
    node_id character varying(255) DEFAULT NULL::character varying,
    revision integer
);


--
-- Name: workflow_chat_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_chat_notifications (
    id uuid NOT NULL,
    owner_user_id uuid,
    workflow_id uuid,
    run_id uuid,
    delivery_id uuid,
    chat_id uuid,
    message_id uuid,
    notification_id character varying(255) DEFAULT NULL::character varying,
    event_state character varying(255) DEFAULT 'pending'::character varying,
    push_state character varying(255) DEFAULT 'pending'::character varying,
    push_target_states json,
    email_state character varying(255) DEFAULT 'pending'::character varying,
    created_at integer,
    updated_at integer
);


--
-- Name: workflow_completion_notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_completion_notifications (
    id uuid NOT NULL,
    run_id uuid,
    workflow_id uuid,
    owner_user_id uuid,
    notification_id character varying(255) DEFAULT NULL::character varying,
    chat_id uuid,
    message_id uuid,
    delivery_id uuid,
    event_state character varying(255) DEFAULT 'pending'::character varying,
    push_state character varying(255) DEFAULT 'pending'::character varying,
    push_target_states json,
    email_state character varying(255) DEFAULT 'pending'::character varying,
    created_at integer,
    updated_at integer
);


--
-- Name: workflow_delivery_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_delivery_history (
    id uuid NOT NULL,
    workflow_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    run_id uuid,
    node_id character varying(255) DEFAULT NULL::character varying,
    delivery_id uuid,
    destination_hash character varying(255) DEFAULT NULL::character varying,
    fingerprint character varying(255) DEFAULT NULL::character varying,
    candidate_index integer,
    membership_kind character varying(255) DEFAULT NULL::character varying,
    change_id uuid,
    status character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    expires_at integer,
    delivered_at integer
);


--
-- Name: workflow_encrypted_blobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_encrypted_blobs (
    id uuid NOT NULL,
    ref character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    ciphertext text,
    checksum character varying(255) DEFAULT NULL::character varying,
    vault_key_ref character varying(255) DEFAULT NULL::character varying,
    key_version character varying(255) DEFAULT NULL::character varying,
    expires_at integer,
    created_at integer
);


--
-- Name: workflow_event_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_event_receipts (
    id uuid NOT NULL,
    trigger_id character varying(255) DEFAULT NULL::character varying,
    event_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    event_type character varying(255) DEFAULT NULL::character varying,
    dispatch_status character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    expires_at integer
);


--
-- Name: workflow_input_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_input_events (
    id uuid NOT NULL,
    session_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    event_id integer,
    type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    redacted_summary character varying(255) DEFAULT NULL::character varying,
    encrypted_payload_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_payload_checksum character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: workflow_input_mutations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_input_mutations (
    id uuid NOT NULL,
    session_id character varying(255) DEFAULT NULL::character varying,
    operation_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    type character varying(255) DEFAULT NULL::character varying,
    target_type character varying(255) DEFAULT NULL::character varying,
    target_id character varying(255) DEFAULT NULL::character varying,
    encrypted_before_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_before_checksum character varying(255) DEFAULT NULL::character varying,
    encrypted_after_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_after_checksum character varying(255) DEFAULT NULL::character varying,
    undone_at integer,
    created_at integer
);


--
-- Name: workflow_input_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_input_sessions (
    id uuid NOT NULL,
    session_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    event_cursor integer,
    encrypted_state_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_state_checksum character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    updated_at integer,
    expires_at integer
);


--
-- Name: workflow_node_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_node_runs (
    id uuid NOT NULL,
    node_run_id character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    node_id character varying(255) DEFAULT NULL::character varying,
    node_type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    started_at integer,
    finished_at integer,
    attempt integer DEFAULT 1,
    skipped_reason character varying(255) DEFAULT NULL::character varying,
    error_code character varying(255) DEFAULT NULL::character varying,
    error_summary character varying(255) DEFAULT NULL::character varying,
    credit_cost integer DEFAULT 0,
    encrypted_input_summary text,
    encrypted_output_summary text
);


--
-- Name: workflow_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_runs (
    id uuid NOT NULL,
    run_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    version_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    trigger_id character varying(255) DEFAULT NULL::character varying,
    trigger_type character varying(255) DEFAULT NULL::character varying,
    acceptance_idempotency_key character varying(255) DEFAULT NULL::character varying,
    claim_token_hash character varying(255) DEFAULT NULL::character varying,
    accepted_at integer,
    status character varying(255) DEFAULT NULL::character varying,
    cancellation_requested_at integer,
    cancelled_at integer,
    cancelled_by_hash character varying(255) DEFAULT NULL::character varying,
    started_at integer,
    manual_recovery_generation integer DEFAULT 0,
    reclaim_after_seconds integer,
    last_recovered_at integer,
    finished_at integer,
    cost_summary json,
    error_summary character varying(255) DEFAULT NULL::character varying,
    encrypted_input text,
    encrypted_invocation_ref character varying(255) DEFAULT NULL::character varying,
    invocation_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_output_summary text,
    content_retention_mode character varying(255) DEFAULT NULL::character varying,
    content_available boolean DEFAULT false,
    content_storage character varying(255) DEFAULT NULL::character varying,
    content_expires_at integer,
    record_json json
);


--
-- Name: workflow_template_projections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_template_projections (
    id uuid NOT NULL,
    template_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    source_version integer,
    projection_schema_version integer,
    ciphertext text,
    ciphertext_checksum character varying(255) DEFAULT NULL::character varying,
    owner_wrapped_key text,
    revoked_at integer,
    created_at integer,
    updated_at integer
);


--
-- Name: workflow_triggers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_triggers (
    id uuid NOT NULL,
    trigger_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    version_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    owner_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_project_id character varying(255) DEFAULT NULL::character varying,
    trigger_type character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    event_type character varying(255) DEFAULT NULL::character varying,
    encrypted_schedule_config_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_event_predicate_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_webhook_config_ref character varying(255) DEFAULT NULL::character varying,
    encrypted_required_start_input_schema_ref character varying(255) DEFAULT NULL::character varying,
    enabled boolean DEFAULT false,
    next_run_at integer,
    claim_status character varying(255) DEFAULT NULL::character varying,
    claim_token_hash character varying(255) DEFAULT NULL::character varying,
    claim_generation integer DEFAULT 0,
    claimed_at integer,
    claim_expires_at integer,
    created_at integer,
    updated_at integer
);


--
-- Name: workflow_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_versions (
    id uuid NOT NULL,
    version_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    version_number integer,
    graph_json json,
    graph_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_graph_secrets text,
    created_by_client character varying(255) DEFAULT NULL::character varying,
    restored_from_version_id character varying(255) DEFAULT NULL::character varying,
    pruned_at integer,
    created_at integer
);


--
-- Name: workflow_waits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_waits (
    id uuid NOT NULL,
    wait_id character varying(255) DEFAULT NULL::character varying,
    run_id character varying(255) DEFAULT NULL::character varying,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    node_id character varying(255) DEFAULT NULL::character varying,
    wait_type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    expires_at integer,
    resume_token_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_prompt text,
    encrypted_response text,
    created_at integer,
    resolved_at integer
);


--
-- Name: workflow_website_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_website_state (
    id uuid NOT NULL,
    workflow_id uuid,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    source_id uuid,
    origin_run_id uuid,
    generation character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    observed_at character varying(255) DEFAULT NULL::character varying,
    kind character varying(255) DEFAULT NULL::character varying,
    consumer_key character varying(255) DEFAULT NULL::character varying,
    source_revision integer,
    revision integer,
    processing_run_id uuid,
    processing_expires_at integer,
    encrypted_ref character varying(255) DEFAULT NULL::character varying
);


--
-- Name: workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflows (
    id uuid NOT NULL,
    workflow_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    hashed_team_id character varying(255) DEFAULT NULL::character varying,
    encrypted_user_id text,
    encrypted_title text,
    encrypted_slug text,
    slug_lookup_hash character varying(255) DEFAULT NULL::character varying,
    encrypted_description text,
    encrypted_category text,
    encrypted_icon text,
    status character varying(255) DEFAULT NULL::character varying,
    enabled boolean DEFAULT false,
    lifecycle character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    source_chat_id character varying(255) DEFAULT NULL::character varying,
    created_by_assistant boolean DEFAULT false,
    auto_delete_at integer,
    kept_at integer,
    version integer DEFAULT 1,
    current_version_id character varying(255) DEFAULT NULL::character varying,
    trigger_type character varying(255) DEFAULT NULL::character varying,
    trigger_summary character varying(255) DEFAULT NULL::character varying,
    next_run_at integer,
    last_run_id character varying(255) DEFAULT NULL::character varying,
    last_run_status character varying(255) DEFAULT NULL::character varying,
    run_content_retention character varying(255) DEFAULT NULL::character varying,
    record_json json,
    deleted_at integer,
    created_at integer,
    updated_at integer,
    encrypted_delivery_key_ref character varying(255) DEFAULT NULL::character varying
);


--
-- Name: workspace_change_archives; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_change_archives (
    id uuid NOT NULL,
    archive_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    object_type character varying(255) DEFAULT NULL::character varying,
    object_id character varying(255) DEFAULT NULL::character varying,
    first_entry_created_at integer,
    last_entry_created_at integer,
    entry_count integer,
    s3_bucket_key character varying(255) DEFAULT NULL::character varying,
    s3_object_key character varying(255) DEFAULT NULL::character varying,
    checksum character varying(255) DEFAULT NULL::character varying,
    encryption_mode character varying(255) DEFAULT NULL::character varying,
    created_at integer
);


--
-- Name: workspace_change_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_change_entries (
    id uuid NOT NULL,
    entry_id character varying(255) DEFAULT NULL::character varying,
    change_set_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    object_type character varying(255) DEFAULT NULL::character varying,
    object_id character varying(255) DEFAULT NULL::character varying,
    operation character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    namespace character varying(255) DEFAULT NULL::character varying,
    version_before integer,
    version_after integer,
    encrypted_before_ref text,
    encrypted_after_ref text,
    encrypted_patch_ref text,
    workflow_version_before_id character varying(255) DEFAULT NULL::character varying,
    workflow_version_after_id character varying(255) DEFAULT NULL::character varying,
    restored_from_entry_id character varying(255) DEFAULT NULL::character varying,
    restore_state character varying(255) DEFAULT NULL::character varying,
    archived_manifest_id character varying(255) DEFAULT NULL::character varying,
    created_at integer,
    archived_at integer,
    undone_at integer
);


--
-- Name: workspace_change_sets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_change_sets (
    id uuid NOT NULL,
    change_set_id character varying(255) DEFAULT NULL::character varying,
    hashed_user_id character varying(255) DEFAULT NULL::character varying,
    source character varying(255) DEFAULT NULL::character varying,
    namespace character varying(255) DEFAULT NULL::character varying,
    action_type character varying(255) DEFAULT NULL::character varying,
    status character varying(255) DEFAULT NULL::character varying,
    redacted_summary text,
    created_at integer,
    updated_at integer,
    undo_expires_at integer
);


--
-- Name: directus_activity id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_activity ALTER COLUMN id SET DEFAULT nextval('public.directus_activity_id_seq'::regclass);


--
-- Name: directus_fields id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_fields ALTER COLUMN id SET DEFAULT nextval('public.directus_fields_id_seq'::regclass);


--
-- Name: directus_notifications id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_notifications ALTER COLUMN id SET DEFAULT nextval('public.directus_notifications_id_seq'::regclass);


--
-- Name: directus_permissions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_permissions ALTER COLUMN id SET DEFAULT nextval('public.directus_permissions_id_seq'::regclass);


--
-- Name: directus_presets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_presets ALTER COLUMN id SET DEFAULT nextval('public.directus_presets_id_seq'::regclass);


--
-- Name: directus_relations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_relations ALTER COLUMN id SET DEFAULT nextval('public.directus_relations_id_seq'::regclass);


--
-- Name: directus_revisions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_revisions ALTER COLUMN id SET DEFAULT nextval('public.directus_revisions_id_seq'::regclass);


--
-- Name: directus_settings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings ALTER COLUMN id SET DEFAULT nextval('public.directus_settings_id_seq'::regclass);


--
-- Name: directus_webhooks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_webhooks ALTER COLUMN id SET DEFAULT nextval('public.directus_webhooks_id_seq'::regclass);


--
-- Name: account_chat_keys account_chat_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_chat_keys
    ADD CONSTRAINT account_chat_keys_pkey PRIMARY KEY (id);


--
-- Name: account_contact_emails account_contact_emails_hashed_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_contact_emails
    ADD CONSTRAINT account_contact_emails_hashed_email_unique UNIQUE (hashed_email);


--
-- Name: account_contact_emails account_contact_emails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_contact_emails
    ADD CONSTRAINT account_contact_emails_pkey PRIMARY KEY (id);


--
-- Name: account_contact_emails account_contact_emails_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_contact_emails
    ADD CONSTRAINT account_contact_emails_user_id_unique UNIQUE (user_id);


--
-- Name: account_export_jobs account_export_jobs_export_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_export_jobs
    ADD CONSTRAINT account_export_jobs_export_id_unique UNIQUE (export_id);


--
-- Name: account_export_jobs account_export_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_export_jobs
    ADD CONSTRAINT account_export_jobs_pkey PRIMARY KEY (id);


--
-- Name: account_export_parts account_export_parts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_export_parts
    ADD CONSTRAINT account_export_parts_pkey PRIMARY KEY (id);


--
-- Name: account_imports account_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_imports
    ADD CONSTRAINT account_imports_pkey PRIMARY KEY (id);


--
-- Name: account_recovery_resets account_recovery_resets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_recovery_resets
    ADD CONSTRAINT account_recovery_resets_pkey PRIMARY KEY (id);


--
-- Name: anonymous_free_usage_budget anonymous_free_usage_budget_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anonymous_free_usage_budget
    ADD CONSTRAINT anonymous_free_usage_budget_pkey PRIMARY KEY (id);


--
-- Name: anonymous_free_usage_identity_daily anonymous_free_usage_identity_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anonymous_free_usage_identity_daily
    ADD CONSTRAINT anonymous_free_usage_identity_daily_pkey PRIMARY KEY (id);


--
-- Name: anonymous_free_usage_reservations anonymous_free_usage_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anonymous_free_usage_reservations
    ADD CONSTRAINT anonymous_free_usage_reservations_pkey PRIMARY KEY (id);


--
-- Name: anonymous_free_usage_reservations anonymous_free_usage_reservations_request_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.anonymous_free_usage_reservations
    ADD CONSTRAINT anonymous_free_usage_reservations_request_id_unique UNIQUE (request_id);


--
-- Name: api_key_devices api_key_devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_devices
    ADD CONSTRAINT api_key_devices_pkey PRIMARY KEY (id);


--
-- Name: api_keys api_keys_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_hash_unique UNIQUE (key_hash);


--
-- Name: api_keys api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);


--
-- Name: app_analytics_daily app_analytics_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_analytics_daily
    ADD CONSTRAINT app_analytics_daily_pkey PRIMARY KEY (id);


--
-- Name: app_analytics app_analytics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_analytics
    ADD CONSTRAINT app_analytics_pkey PRIMARY KEY (id);


--
-- Name: apple_iap_transactions apple_iap_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apple_iap_transactions
    ADD CONSTRAINT apple_iap_transactions_pkey PRIMARY KEY (id);


--
-- Name: apple_iap_transactions apple_iap_transactions_transaction_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apple_iap_transactions
    ADD CONSTRAINT apple_iap_transactions_transaction_id_unique UNIQUE (transaction_id);


--
-- Name: apps_workspace_libraries apps_workspace_libraries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apps_workspace_libraries
    ADD CONSTRAINT apps_workspace_libraries_pkey PRIMARY KEY (id);


--
-- Name: apps_workspace_libraries apps_workspace_libraries_scope_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.apps_workspace_libraries
    ADD CONSTRAINT apps_workspace_libraries_scope_hash_unique UNIQUE (scope_hash);


--
-- Name: assistant_speech_manifests assistant_speech_manifests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_speech_manifests
    ADD CONSTRAINT assistant_speech_manifests_pkey PRIMARY KEY (id);


--
-- Name: assistant_speech_segments assistant_speech_segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_speech_segments
    ADD CONSTRAINT assistant_speech_segments_pkey PRIMARY KEY (id);


--
-- Name: billing_charge_identities billing_charge_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_charge_identities
    ADD CONSTRAINT billing_charge_identities_pkey PRIMARY KEY (id);


--
-- Name: billing_order_contexts billing_order_contexts_order_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_order_contexts
    ADD CONSTRAINT billing_order_contexts_order_id_unique UNIQUE (order_id);


--
-- Name: billing_order_contexts billing_order_contexts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_order_contexts
    ADD CONSTRAINT billing_order_contexts_pkey PRIMARY KEY (id);


--
-- Name: billing_order_contexts billing_order_contexts_provider_subscription_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_order_contexts
    ADD CONSTRAINT billing_order_contexts_provider_subscription_id_unique UNIQUE (provider_subscription_id);


--
-- Name: billing_profiles billing_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_profiles
    ADD CONSTRAINT billing_profiles_pkey PRIMARY KEY (id);


--
-- Name: billing_refund_identities billing_refund_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_refund_identities
    ADD CONSTRAINT billing_refund_identities_pkey PRIMARY KEY (id);


--
-- Name: billing_reservations billing_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_reservations
    ADD CONSTRAINT billing_reservations_pkey PRIMARY KEY (id);


--
-- Name: billing_settlement_outbox billing_settlement_outbox_charge_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settlement_outbox
    ADD CONSTRAINT billing_settlement_outbox_charge_id_unique UNIQUE (charge_id);


--
-- Name: billing_settlement_outbox billing_settlement_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_settlement_outbox
    ADD CONSTRAINT billing_settlement_outbox_pkey PRIMARY KEY (id);


--
-- Name: browser_pool browser_pool_claimed_session_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_pool
    ADD CONSTRAINT browser_pool_claimed_session_id_unique UNIQUE (claimed_session_id);


--
-- Name: browser_pool_claims browser_pool_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_pool_claims
    ADD CONSTRAINT browser_pool_claims_pkey PRIMARY KEY (id);


--
-- Name: browser_pool_claims browser_pool_claims_session_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_pool_claims
    ADD CONSTRAINT browser_pool_claims_session_id_unique UNIQUE (session_id);


--
-- Name: browser_pool browser_pool_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_pool
    ADD CONSTRAINT browser_pool_pkey PRIMARY KEY (id);


--
-- Name: browser_pool browser_pool_sandbox_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_pool
    ADD CONSTRAINT browser_pool_sandbox_id_unique UNIQUE (sandbox_id);


--
-- Name: browser_runs browser_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_runs
    ADD CONSTRAINT browser_runs_pkey PRIMARY KEY (id);


--
-- Name: browser_sessions browser_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.browser_sessions
    ADD CONSTRAINT browser_sessions_pkey PRIMARY KEY (id);


--
-- Name: chat_call_cleanup_candidates chat_call_cleanup_candidates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_call_cleanup_candidates
    ADD CONSTRAINT chat_call_cleanup_candidates_pkey PRIMARY KEY (id);


--
-- Name: chat_completion_recovery_jobs chat_completion_recovery_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_completion_recovery_jobs
    ADD CONSTRAINT chat_completion_recovery_jobs_pkey PRIMARY KEY (id);


--
-- Name: chat_compression_checkpoints chat_compression_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_compression_checkpoints
    ADD CONSTRAINT chat_compression_checkpoints_pkey PRIMARY KEY (id);


--
-- Name: chat_diagram_revision_commits chat_diagram_revision_commits_commit_identity_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_diagram_revision_commits
    ADD CONSTRAINT chat_diagram_revision_commits_commit_identity_unique UNIQUE (commit_identity);


--
-- Name: chat_diagram_revision_commits chat_diagram_revision_commits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_diagram_revision_commits
    ADD CONSTRAINT chat_diagram_revision_commits_pkey PRIMARY KEY (id);


--
-- Name: chat_inference_outbox chat_inference_outbox_event_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_inference_outbox
    ADD CONSTRAINT chat_inference_outbox_event_key_unique UNIQUE (event_key);


--
-- Name: chat_inference_outbox chat_inference_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_inference_outbox
    ADD CONSTRAINT chat_inference_outbox_pkey PRIMARY KEY (id);


--
-- Name: chat_key_wrappers chat_key_wrappers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_key_wrappers
    ADD CONSTRAINT chat_key_wrappers_pkey PRIMARY KEY (id);


--
-- Name: chat_message_archive_pages chat_message_archive_pages_owner_ck; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.chat_message_archive_pages
    ADD CONSTRAINT chat_message_archive_pages_owner_ck CHECK (((hashed_user_id IS NOT NULL) OR (hashed_team_id IS NOT NULL))) NOT VALID;


--
-- Name: chat_message_archive_pages chat_message_archive_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_archive_pages
    ADD CONSTRAINT chat_message_archive_pages_pkey PRIMARY KEY (id);


--
-- Name: chat_message_archive_rollout chat_message_archive_rollout_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_archive_rollout
    ADD CONSTRAINT chat_message_archive_rollout_pkey PRIMARY KEY (id);


--
-- Name: chat_message_archive_segments chat_message_archive_segments_owner_ck; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.chat_message_archive_segments
    ADD CONSTRAINT chat_message_archive_segments_owner_ck CHECK (((hashed_user_id IS NOT NULL) OR (hashed_team_id IS NOT NULL))) NOT VALID;


--
-- Name: chat_message_archive_segments chat_message_archive_segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_archive_segments
    ADD CONSTRAINT chat_message_archive_segments_pkey PRIMARY KEY (id);


--
-- Name: chat_metadata_recovery_jobs chat_metadata_recovery_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_metadata_recovery_jobs
    ADD CONSTRAINT chat_metadata_recovery_jobs_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_account_fences chat_recovery_account_fences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_account_fences
    ADD CONSTRAINT chat_recovery_account_fences_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_authorized_direct_skills chat_recovery_authorized_direct_skills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_authorized_direct_skills
    ADD CONSTRAINT chat_recovery_authorized_direct_skills_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_authorized_rerenders chat_recovery_authorized_rerenders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_authorized_rerenders
    ADD CONSTRAINT chat_recovery_authorized_rerenders_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_chat_deletion_fences chat_recovery_chat_deletion_fences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_chat_deletion_fences
    ADD CONSTRAINT chat_recovery_chat_deletion_fences_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_legacy_batch_claims chat_recovery_legacy_batch_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_legacy_batch_claims
    ADD CONSTRAINT chat_recovery_legacy_batch_claims_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_legacy_output_producers chat_recovery_legacy_output_producers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_legacy_output_producers
    ADD CONSTRAINT chat_recovery_legacy_output_producers_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_output_producer_children chat_recovery_output_producer_children_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_output_producer_children
    ADD CONSTRAINT chat_recovery_output_producer_children_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_output_producers chat_recovery_output_producers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_output_producers
    ADD CONSTRAINT chat_recovery_output_producers_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_outputs chat_recovery_outputs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_outputs
    ADD CONSTRAINT chat_recovery_outputs_pkey PRIMARY KEY (id);


--
-- Name: chat_recovery_protocol_state chat_recovery_protocol_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_recovery_protocol_state
    ADD CONSTRAINT chat_recovery_protocol_state_pkey PRIMARY KEY (id);


--
-- Name: chat_routing_proofs chat_routing_proofs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_routing_proofs
    ADD CONSTRAINT chat_routing_proofs_pkey PRIMARY KEY (chat_id);


--
-- Name: chat_sync_changes chat_sync_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_changes
    ADD CONSTRAINT chat_sync_changes_pkey PRIMARY KEY (scope, revision);


--
-- Name: chat_sync_clocks chat_sync_clocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_clocks
    ADD CONSTRAINT chat_sync_clocks_pkey PRIMARY KEY (scope);


--
-- Name: chat_sync_opened_chats chat_sync_opened_chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_opened_chats
    ADD CONSTRAINT chat_sync_opened_chats_pkey PRIMARY KEY (user_scope, chat_scope, chat_id);


--
-- Name: chat_turn_preflights chat_turn_preflights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_turn_preflights
    ADD CONSTRAINT chat_turn_preflights_pkey PRIMARY KEY (id);


--
-- Name: chats chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chats
    ADD CONSTRAINT chats_pkey PRIMARY KEY (id);


--
-- Name: code_run_outputs code_run_outputs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.code_run_outputs
    ADD CONSTRAINT code_run_outputs_pkey PRIMARY KEY (id);


--
-- Name: cold_archive_manifests cold_archive_manifests_archive_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cold_archive_manifests
    ADD CONSTRAINT cold_archive_manifests_archive_id_unique UNIQUE (archive_id);


--
-- Name: cold_archive_manifests cold_archive_manifests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cold_archive_manifests
    ADD CONSTRAINT cold_archive_manifests_pkey PRIMARY KEY (id);


--
-- Name: cold_archive_parts cold_archive_parts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cold_archive_parts
    ADD CONSTRAINT cold_archive_parts_pkey PRIMARY KEY (id);


--
-- Name: connected_account_operation_journal connected_account_operation_journal_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connected_account_operation_journal
    ADD CONSTRAINT connected_account_operation_journal_pkey PRIMARY KEY (id);


--
-- Name: connected_accounts connected_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connected_accounts
    ADD CONSTRAINT connected_accounts_pkey PRIMARY KEY (id);


--
-- Name: content_views_daily content_views_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.content_views_daily
    ADD CONSTRAINT content_views_daily_pkey PRIMARY KEY (id);


--
-- Name: creator_income creator_income_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.creator_income
    ADD CONSTRAINT creator_income_pkey PRIMARY KEY (id);


--
-- Name: credit_notes credit_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_notes
    ADD CONSTRAINT credit_notes_pkey PRIMARY KEY (id);


--
-- Name: credit_purchase_settlements credit_purchase_settlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_purchase_settlements
    ADD CONSTRAINT credit_purchase_settlements_pkey PRIMARY KEY (id);


--
-- Name: credit_purchase_settlements credit_purchase_settlements_settlement_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_purchase_settlements
    ADD CONSTRAINT credit_purchase_settlements_settlement_key_hash_unique UNIQUE (settlement_key_hash);


--
-- Name: daily_inspiration_defaults daily_inspiration_defaults_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daily_inspiration_defaults
    ADD CONSTRAINT daily_inspiration_defaults_pkey PRIMARY KEY (id);


--
-- Name: daily_inspiration_pool daily_inspiration_pool_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daily_inspiration_pool
    ADD CONSTRAINT daily_inspiration_pool_pkey PRIMARY KEY (id);


--
-- Name: demo_chat_translations demo_chat_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_chat_translations
    ADD CONSTRAINT demo_chat_translations_pkey PRIMARY KEY (id);


--
-- Name: demo_chats demo_chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_chats
    ADD CONSTRAINT demo_chats_pkey PRIMARY KEY (id);


--
-- Name: demo_embeds demo_embeds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_embeds
    ADD CONSTRAINT demo_embeds_pkey PRIMARY KEY (id);


--
-- Name: demo_messages demo_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_messages
    ADD CONSTRAINT demo_messages_pkey PRIMARY KEY (id);


--
-- Name: directus_access directus_access_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_access
    ADD CONSTRAINT directus_access_pkey PRIMARY KEY (id);


--
-- Name: directus_activity directus_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_activity
    ADD CONSTRAINT directus_activity_pkey PRIMARY KEY (id);


--
-- Name: directus_collections directus_collections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_collections
    ADD CONSTRAINT directus_collections_pkey PRIMARY KEY (collection);


--
-- Name: directus_comments directus_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_comments
    ADD CONSTRAINT directus_comments_pkey PRIMARY KEY (id);


--
-- Name: directus_dashboards directus_dashboards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_dashboards
    ADD CONSTRAINT directus_dashboards_pkey PRIMARY KEY (id);


--
-- Name: directus_extensions directus_extensions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_extensions
    ADD CONSTRAINT directus_extensions_pkey PRIMARY KEY (id);


--
-- Name: directus_fields directus_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_fields
    ADD CONSTRAINT directus_fields_pkey PRIMARY KEY (id);


--
-- Name: directus_files directus_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_files
    ADD CONSTRAINT directus_files_pkey PRIMARY KEY (id);


--
-- Name: directus_flows directus_flows_operation_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_flows
    ADD CONSTRAINT directus_flows_operation_unique UNIQUE (operation);


--
-- Name: directus_flows directus_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_flows
    ADD CONSTRAINT directus_flows_pkey PRIMARY KEY (id);


--
-- Name: directus_folders directus_folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_folders
    ADD CONSTRAINT directus_folders_pkey PRIMARY KEY (id);


--
-- Name: directus_migrations directus_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_migrations
    ADD CONSTRAINT directus_migrations_pkey PRIMARY KEY (version);


--
-- Name: directus_notifications directus_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_notifications
    ADD CONSTRAINT directus_notifications_pkey PRIMARY KEY (id);


--
-- Name: directus_operations directus_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_pkey PRIMARY KEY (id);


--
-- Name: directus_operations directus_operations_reject_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_reject_unique UNIQUE (reject);


--
-- Name: directus_operations directus_operations_resolve_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_resolve_unique UNIQUE (resolve);


--
-- Name: directus_panels directus_panels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_panels
    ADD CONSTRAINT directus_panels_pkey PRIMARY KEY (id);


--
-- Name: directus_permissions directus_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_permissions
    ADD CONSTRAINT directus_permissions_pkey PRIMARY KEY (id);


--
-- Name: directus_policies directus_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_policies
    ADD CONSTRAINT directus_policies_pkey PRIMARY KEY (id);


--
-- Name: directus_presets directus_presets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_presets
    ADD CONSTRAINT directus_presets_pkey PRIMARY KEY (id);


--
-- Name: directus_relations directus_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_relations
    ADD CONSTRAINT directus_relations_pkey PRIMARY KEY (id);


--
-- Name: directus_revisions directus_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_revisions
    ADD CONSTRAINT directus_revisions_pkey PRIMARY KEY (id);


--
-- Name: directus_roles directus_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_roles
    ADD CONSTRAINT directus_roles_pkey PRIMARY KEY (id);


--
-- Name: directus_sessions directus_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_sessions
    ADD CONSTRAINT directus_sessions_pkey PRIMARY KEY (token);


--
-- Name: directus_settings directus_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_pkey PRIMARY KEY (id);


--
-- Name: directus_shares directus_shares_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_shares
    ADD CONSTRAINT directus_shares_pkey PRIMARY KEY (id);


--
-- Name: directus_translations directus_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_translations
    ADD CONSTRAINT directus_translations_pkey PRIMARY KEY (id);


--
-- Name: directus_users directus_users_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_users
    ADD CONSTRAINT directus_users_email_unique UNIQUE (email);


--
-- Name: directus_users directus_users_external_identifier_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_users
    ADD CONSTRAINT directus_users_external_identifier_unique UNIQUE (external_identifier);


--
-- Name: directus_users directus_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_users
    ADD CONSTRAINT directus_users_pkey PRIMARY KEY (id);


--
-- Name: directus_users directus_users_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_users
    ADD CONSTRAINT directus_users_token_unique UNIQUE (token);


--
-- Name: directus_versions directus_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_versions
    ADD CONSTRAINT directus_versions_pkey PRIMARY KEY (id);


--
-- Name: directus_webhooks directus_webhooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_webhooks
    ADD CONSTRAINT directus_webhooks_pkey PRIMARY KEY (id);


--
-- Name: drafts drafts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.drafts
    ADD CONSTRAINT drafts_pkey PRIMARY KEY (id);


--
-- Name: email_deliveries email_deliveries_delivery_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_deliveries
    ADD CONSTRAINT email_deliveries_delivery_key_unique UNIQUE (delivery_key);


--
-- Name: email_deliveries email_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_deliveries
    ADD CONSTRAINT email_deliveries_pkey PRIMARY KEY (id);


--
-- Name: email_delivery_suppressions email_delivery_suppressions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_delivery_suppressions
    ADD CONSTRAINT email_delivery_suppressions_pkey PRIMARY KEY (id);


--
-- Name: embed_diffs embed_diffs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_diffs
    ADD CONSTRAINT embed_diffs_pkey PRIMARY KEY (id);


--
-- Name: embed_keys embed_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_keys
    ADD CONSTRAINT embed_keys_pkey PRIMARY KEY (id);


--
-- Name: embed_user_revision_commits embed_user_revision_commits_commit_identity_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_user_revision_commits
    ADD CONSTRAINT embed_user_revision_commits_commit_identity_unique UNIQUE (commit_identity);


--
-- Name: embed_user_revision_commits embed_user_revision_commits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_user_revision_commits
    ADD CONSTRAINT embed_user_revision_commits_pkey PRIMARY KEY (id);


--
-- Name: embed_version_archive_rollout embed_version_archive_rollout_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_version_archive_rollout
    ADD CONSTRAINT embed_version_archive_rollout_pkey PRIMARY KEY (id);


--
-- Name: embed_version_commits embed_version_commits_commit_identity_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_version_commits
    ADD CONSTRAINT embed_version_commits_commit_identity_unique UNIQUE (commit_identity);


--
-- Name: embed_version_commits embed_version_commits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embed_version_commits
    ADD CONSTRAINT embed_version_commits_pkey PRIMARY KEY (id);


--
-- Name: embeds embeds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embeds
    ADD CONSTRAINT embeds_pkey PRIMARY KEY (id);


--
-- Name: encryption_keys encryption_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.encryption_keys
    ADD CONSTRAINT encryption_keys_pkey PRIMARY KEY (id);


--
-- Name: free_testing_credit_grants free_testing_credit_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.free_testing_credit_grants
    ADD CONSTRAINT free_testing_credit_grants_pkey PRIMARY KEY (id);


--
-- Name: free_testing_credit_grants free_testing_credit_grants_user_id_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.free_testing_credit_grants
    ADD CONSTRAINT free_testing_credit_grants_user_id_hash_unique UNIQUE (user_id_hash);


--
-- Name: free_testing_credits_budget free_testing_credits_budget_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.free_testing_credits_budget
    ADD CONSTRAINT free_testing_credits_budget_pkey PRIMARY KEY (id);


--
-- Name: gift_cards gift_cards_code_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gift_cards
    ADD CONSTRAINT gift_cards_code_unique UNIQUE (code);


--
-- Name: gift_cards gift_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.gift_cards
    ADD CONSTRAINT gift_cards_pkey PRIMARY KEY (id);


--
-- Name: health_events health_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.health_events
    ADD CONSTRAINT health_events_pkey PRIMARY KEY (id);


--
-- Name: ignored_emails ignored_emails_hashed_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ignored_emails
    ADD CONSTRAINT ignored_emails_hashed_email_unique UNIQUE (hashed_email);


--
-- Name: ignored_emails ignored_emails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ignored_emails
    ADD CONSTRAINT ignored_emails_pkey PRIMARY KEY (id);


--
-- Name: image_enhance_jobs image_enhance_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_enhance_jobs
    ADD CONSTRAINT image_enhance_jobs_pkey PRIMARY KEY (id);


--
-- Name: invite_codes invite_codes_code_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_codes
    ADD CONSTRAINT invite_codes_code_unique UNIQUE (code);


--
-- Name: invite_codes invite_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_codes
    ADD CONSTRAINT invite_codes_pkey PRIMARY KEY (id);


--
-- Name: invoice_ciphertext_versions invoice_ciphertext_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_ciphertext_versions
    ADD CONSTRAINT invoice_ciphertext_versions_pkey PRIMARY KEY (id);


--
-- Name: invoice_ciphertext_versions invoice_ciphertext_versions_version_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_ciphertext_versions
    ADD CONSTRAINT invoice_ciphertext_versions_version_id_unique UNIQUE (version_id);


--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);


--
-- Name: invoices invoices_team_order_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_team_order_key_unique UNIQUE (team_order_key);


--
-- Name: issues issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_pkey PRIMARY KEY (id);


--
-- Name: issues issues_short_issue_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.issues
    ADD CONSTRAINT issues_short_issue_id_unique UNIQUE (short_issue_id);


--
-- Name: live_item_snapshots live_item_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.live_item_snapshots
    ADD CONSTRAINT live_item_snapshots_pkey PRIMARY KEY (id);


--
-- Name: live_item_updates live_item_updates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.live_item_updates
    ADD CONSTRAINT live_item_updates_pkey PRIMARY KEY (id);


--
-- Name: message_highlights message_highlights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.message_highlights
    ADD CONSTRAINT message_highlights_pkey PRIMARY KEY (id);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: new_chat_suggestions new_chat_suggestions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.new_chat_suggestions
    ADD CONSTRAINT new_chat_suggestions_pkey PRIMARY KEY (id);


--
-- Name: newsletter_campaigns newsletter_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_campaigns
    ADD CONSTRAINT newsletter_campaigns_pkey PRIMARY KEY (id);


--
-- Name: newsletter_campaigns newsletter_campaigns_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_campaigns
    ADD CONSTRAINT newsletter_campaigns_slug_unique UNIQUE (slug);


--
-- Name: newsletter_subscribers newsletter_subscribers_encrypted_email_address_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_encrypted_email_address_unique UNIQUE (encrypted_email_address);


--
-- Name: newsletter_subscribers newsletter_subscribers_hashed_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_hashed_email_unique UNIQUE (hashed_email);


--
-- Name: newsletter_subscribers newsletter_subscribers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_pkey PRIMARY KEY (id);


--
-- Name: newsletter_subscribers newsletter_subscribers_unsubscribe_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_unsubscribe_token_unique UNIQUE (unsubscribe_token);


--
-- Name: notebook_run_outputs notebook_run_outputs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notebook_run_outputs
    ADD CONSTRAINT notebook_run_outputs_pkey PRIMARY KEY (id);


--
-- Name: onboarding_usecases onboarding_usecases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_usecases
    ADD CONSTRAINT onboarding_usecases_pkey PRIMARY KEY (id);


--
-- Name: operational_monitoring_events operational_monitoring_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operational_monitoring_events
    ADD CONSTRAINT operational_monitoring_events_pkey PRIMARY KEY (id);


--
-- Name: pair_session_deadlines pair_session_deadlines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pair_session_deadlines
    ADD CONSTRAINT pair_session_deadlines_pkey PRIMARY KEY (id);


--
-- Name: pair_session_deadlines pair_session_deadlines_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pair_session_deadlines
    ADD CONSTRAINT pair_session_deadlines_token_hash_unique UNIQUE (token_hash);


--
-- Name: pending_bank_transfers pending_bank_transfers_order_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_bank_transfers
    ADD CONSTRAINT pending_bank_transfers_order_id_unique UNIQUE (order_id);


--
-- Name: pending_bank_transfers pending_bank_transfers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_bank_transfers
    ADD CONSTRAINT pending_bank_transfers_pkey PRIMARY KEY (id);


--
-- Name: pending_bank_transfers pending_bank_transfers_reference_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_bank_transfers
    ADD CONSTRAINT pending_bank_transfers_reference_unique UNIQUE (reference);


--
-- Name: pending_embed_notices pending_embed_notices_notice_identity_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_embed_notices
    ADD CONSTRAINT pending_embed_notices_notice_identity_unique UNIQUE (notice_identity);


--
-- Name: pending_embed_notices pending_embed_notices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pending_embed_notices
    ADD CONSTRAINT pending_embed_notices_pkey PRIMARY KEY (id);


--
-- Name: personal_privacy_generations personal_privacy_generations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.personal_privacy_generations
    ADD CONSTRAINT personal_privacy_generations_pkey PRIMARY KEY (owner_hash);


--
-- Name: project_commits project_commits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_commits
    ADD CONSTRAINT project_commits_pkey PRIMARY KEY (id);


--
-- Name: project_folders project_folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_folders
    ADD CONSTRAINT project_folders_pkey PRIMARY KEY (id);


--
-- Name: project_item_operations project_item_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_item_operations
    ADD CONSTRAINT project_item_operations_pkey PRIMARY KEY (id);


--
-- Name: project_items project_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_items
    ADD CONSTRAINT project_items_pkey PRIMARY KEY (id);


--
-- Name: project_key_wrappers project_key_wrappers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_key_wrappers
    ADD CONSTRAINT project_key_wrappers_pkey PRIMARY KEY (id);


--
-- Name: project_settings project_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_settings
    ADD CONSTRAINT project_settings_pkey PRIMARY KEY (id);


--
-- Name: project_shares project_shares_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_shares
    ADD CONSTRAINT project_shares_pkey PRIMARY KEY (id);


--
-- Name: project_sources project_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_sources
    ADD CONSTRAINT project_sources_pkey PRIMARY KEY (id);


--
-- Name: project_task_sync_changes project_task_sync_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_task_sync_changes
    ADD CONSTRAINT project_task_sync_changes_pkey PRIMARY KEY (scope, revision);


--
-- Name: project_task_sync_clocks project_task_sync_clocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.project_task_sync_clocks
    ADD CONSTRAINT project_task_sync_clocks_pkey PRIMARY KEY (scope);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: provider_credit_attempts provider_credit_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_credit_attempts
    ADD CONSTRAINT provider_credit_attempts_pkey PRIMARY KEY (id);


--
-- Name: provider_credit_keys provider_credit_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_credit_keys
    ADD CONSTRAINT provider_credit_keys_pkey PRIMARY KEY (id);


--
-- Name: provider_credit_pools provider_credit_pools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_credit_pools
    ADD CONSTRAINT provider_credit_pools_pkey PRIMARY KEY (id);


--
-- Name: recipe_cache recipe_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_cache
    ADD CONSTRAINT recipe_cache_pkey PRIMARY KEY (id);


--
-- Name: redeemed_gift_cards redeemed_gift_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.redeemed_gift_cards
    ADD CONSTRAINT redeemed_gift_cards_pkey PRIMARY KEY (id);


--
-- Name: referral_attributions referral_attributions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_attributions
    ADD CONSTRAINT referral_attributions_pkey PRIMARY KEY (id);


--
-- Name: referral_attributions referral_attributions_referred_user_id_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_attributions
    ADD CONSTRAINT referral_attributions_referred_user_id_hash_unique UNIQUE (referred_user_id_hash);


--
-- Name: referral_campaigns referral_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_campaigns
    ADD CONSTRAINT referral_campaigns_pkey PRIMARY KEY (id);


--
-- Name: referral_profiles referral_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_profiles
    ADD CONSTRAINT referral_profiles_pkey PRIMARY KEY (id);


--
-- Name: referral_profiles referral_profiles_referral_code_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_profiles
    ADD CONSTRAINT referral_profiles_referral_code_unique UNIQUE (referral_code);


--
-- Name: referral_profiles referral_profiles_user_id_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_profiles
    ADD CONSTRAINT referral_profiles_user_id_hash_unique UNIQUE (user_id_hash);


--
-- Name: referral_rewards referral_rewards_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_rewards
    ADD CONSTRAINT referral_rewards_idempotency_key_unique UNIQUE (idempotency_key);


--
-- Name: referral_rewards referral_rewards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.referral_rewards
    ADD CONSTRAINT referral_rewards_pkey PRIMARY KEY (id);


--
-- Name: reminders reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT reminders_pkey PRIMARY KEY (id);


--
-- Name: safety_appeals safety_appeals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_appeals
    ADD CONSTRAINT safety_appeals_pkey PRIMARY KEY (id);


--
-- Name: safety_audit_log safety_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_audit_log
    ADD CONSTRAINT safety_audit_log_pkey PRIMARY KEY (id);


--
-- Name: server_admins server_admins_hashed_user_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_admins
    ADD CONSTRAINT server_admins_hashed_user_id_unique UNIQUE (hashed_user_id);


--
-- Name: server_admins server_admins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_admins
    ADD CONSTRAINT server_admins_pkey PRIMARY KEY (id);


--
-- Name: server_stats_global_daily server_stats_global_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_stats_global_daily
    ADD CONSTRAINT server_stats_global_daily_pkey PRIMARY KEY (id);


--
-- Name: server_stats_global_monthly server_stats_global_monthly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_stats_global_monthly
    ADD CONSTRAINT server_stats_global_monthly_pkey PRIMARY KEY (id);


--
-- Name: session_security_states session_security_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_security_states
    ADD CONSTRAINT session_security_states_pkey PRIMARY KEY (id);


--
-- Name: session_security_states session_security_states_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_security_states
    ADD CONSTRAINT session_security_states_token_hash_unique UNIQUE (token_hash);


--
-- Name: share_short_links share_short_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.share_short_links
    ADD CONSTRAINT share_short_links_pkey PRIMARY KEY (id);


--
-- Name: share_short_links share_short_links_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.share_short_links
    ADD CONSTRAINT share_short_links_token_unique UNIQUE (token);


--
-- Name: signup_funnel_daily signup_funnel_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.signup_funnel_daily
    ADD CONSTRAINT signup_funnel_daily_pkey PRIMARY KEY (id);


--
-- Name: storage_billing_owner_state storage_billing_owner_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_billing_owner_state
    ADD CONSTRAINT storage_billing_owner_state_pkey PRIMARY KEY (id);


--
-- Name: storage_billing_periods storage_billing_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_billing_periods
    ADD CONSTRAINT storage_billing_periods_pkey PRIMARY KEY (id);


--
-- Name: storage_billing_warning_units storage_billing_warning_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_billing_warning_units
    ADD CONSTRAINT storage_billing_warning_units_pkey PRIMARY KEY (id);


--
-- Name: storage_deletion_tombstones storage_deletion_tombstones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_deletion_tombstones
    ADD CONSTRAINT storage_deletion_tombstones_pkey PRIMARY KEY (id);


--
-- Name: storage_region_health storage_region_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_region_health
    ADD CONSTRAINT storage_region_health_pkey PRIMARY KEY (id);


--
-- Name: storage_replication_jobs storage_replication_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.storage_replication_jobs
    ADD CONSTRAINT storage_replication_jobs_pkey PRIMARY KEY (id);


--
-- Name: sub_chat_orchestration_batches sub_chat_orchestration_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sub_chat_orchestration_batches
    ADD CONSTRAINT sub_chat_orchestration_batches_pkey PRIMARY KEY (id);


--
-- Name: sub_chat_orchestration_children sub_chat_orchestration_children_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sub_chat_orchestration_children
    ADD CONSTRAINT sub_chat_orchestration_children_pkey PRIMARY KEY (id);


--
-- Name: sub_chat_orchestration_operations sub_chat_orchestration_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sub_chat_orchestration_operations
    ADD CONSTRAINT sub_chat_orchestration_operations_pkey PRIMARY KEY (id);


--
-- Name: sub_chat_orchestrations sub_chat_orchestrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sub_chat_orchestrations
    ADD CONSTRAINT sub_chat_orchestrations_pkey PRIMARY KEY (id);


--
-- Name: task_external_chat_deletions task_external_chat_deletions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.task_external_chat_deletions
    ADD CONSTRAINT task_external_chat_deletions_pkey PRIMARY KEY (scope, provider, lookup_hash);


--
-- Name: team_access_requests team_access_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_access_requests
    ADD CONSTRAINT team_access_requests_pkey PRIMARY KEY (id);


--
-- Name: team_connected_account_grants team_connected_account_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_connected_account_grants
    ADD CONSTRAINT team_connected_account_grants_pkey PRIMARY KEY (id);


--
-- Name: team_credit_accounts team_credit_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_credit_accounts
    ADD CONSTRAINT team_credit_accounts_pkey PRIMARY KEY (id);


--
-- Name: team_credit_events team_credit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_credit_events
    ADD CONSTRAINT team_credit_events_pkey PRIMARY KEY (id);


--
-- Name: team_data_exports team_data_exports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_data_exports
    ADD CONSTRAINT team_data_exports_pkey PRIMARY KEY (id);


--
-- Name: team_invites team_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_pkey PRIMARY KEY (id);


--
-- Name: team_key_wrappers team_key_wrappers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_key_wrappers
    ADD CONSTRAINT team_key_wrappers_pkey PRIMARY KEY (id);


--
-- Name: team_memberships team_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_memberships
    ADD CONSTRAINT team_memberships_pkey PRIMARY KEY (id);


--
-- Name: team_storage_billing_owner_state team_storage_billing_owner_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_storage_billing_owner_state
    ADD CONSTRAINT team_storage_billing_owner_state_pkey PRIMARY KEY (id);


--
-- Name: team_storage_billing_periods team_storage_billing_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_storage_billing_periods
    ADD CONSTRAINT team_storage_billing_periods_pkey PRIMARY KEY (id);


--
-- Name: team_storage_billing_warning_units team_storage_billing_warning_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_storage_billing_warning_units
    ADD CONSTRAINT team_storage_billing_warning_units_pkey PRIMARY KEY (id);


--
-- Name: team_usage_events team_usage_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_usage_events
    ADD CONSTRAINT team_usage_events_pkey PRIMARY KEY (id);


--
-- Name: teams teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_pkey PRIMARY KEY (id);


--
-- Name: test_catalog test_catalog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_catalog
    ADD CONSTRAINT test_catalog_pkey PRIMARY KEY (id);


--
-- Name: test_catalog test_catalog_test_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_catalog
    ADD CONSTRAINT test_catalog_test_key_unique UNIQUE (test_key);


--
-- Name: test_claims test_claims_claim_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_claims
    ADD CONSTRAINT test_claims_claim_key_unique UNIQUE (claim_key);


--
-- Name: test_claims test_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_claims
    ADD CONSTRAINT test_claims_pkey PRIMARY KEY (id);


--
-- Name: test_current_state test_current_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_current_state
    ADD CONSTRAINT test_current_state_pkey PRIMARY KEY (id);


--
-- Name: test_current_state test_current_state_test_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_current_state
    ADD CONSTRAINT test_current_state_test_key_unique UNIQUE (test_key);


--
-- Name: test_debug_campaigns test_debug_campaigns_campaign_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_debug_campaigns
    ADD CONSTRAINT test_debug_campaigns_campaign_key_unique UNIQUE (campaign_key);


--
-- Name: test_debug_campaigns test_debug_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_debug_campaigns
    ADD CONSTRAINT test_debug_campaigns_pkey PRIMARY KEY (id);


--
-- Name: test_debug_groups test_debug_groups_group_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_debug_groups
    ADD CONSTRAINT test_debug_groups_group_key_unique UNIQUE (group_key);


--
-- Name: test_debug_groups test_debug_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_debug_groups
    ADD CONSTRAINT test_debug_groups_pkey PRIMARY KEY (id);


--
-- Name: test_results test_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_results
    ADD CONSTRAINT test_results_pkey PRIMARY KEY (id);


--
-- Name: test_results test_results_result_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_results
    ADD CONSTRAINT test_results_result_key_unique UNIQUE (result_key);


--
-- Name: test_runs test_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_runs
    ADD CONSTRAINT test_runs_pkey PRIMARY KEY (id);


--
-- Name: test_runs test_runs_run_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.test_runs
    ADD CONSTRAINT test_runs_run_key_unique UNIQUE (run_key);


--
-- Name: upload_files upload_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.upload_files
    ADD CONSTRAINT upload_files_pkey PRIMARY KEY (id);


--
-- Name: usage_daily_api_key_summaries usage_daily_api_key_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_daily_api_key_summaries
    ADD CONSTRAINT usage_daily_api_key_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_daily_app_summaries usage_daily_app_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_daily_app_summaries
    ADD CONSTRAINT usage_daily_app_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_daily_chat_summaries usage_daily_chat_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_daily_chat_summaries
    ADD CONSTRAINT usage_daily_chat_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_monthly_api_key_summaries usage_monthly_api_key_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_monthly_api_key_summaries
    ADD CONSTRAINT usage_monthly_api_key_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_monthly_app_summaries usage_monthly_app_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_monthly_app_summaries
    ADD CONSTRAINT usage_monthly_app_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_monthly_chat_summaries usage_monthly_chat_summaries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_monthly_chat_summaries
    ADD CONSTRAINT usage_monthly_chat_summaries_pkey PRIMARY KEY (id);


--
-- Name: usage_period_rollups usage_period_rollups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_period_rollups
    ADD CONSTRAINT usage_period_rollups_pkey PRIMARY KEY (id);


--
-- Name: usage usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage
    ADD CONSTRAINT usage_pkey PRIMARY KEY (id);


--
-- Name: user_app_settings_and_memories user_app_settings_and_memories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_app_settings_and_memories
    ADD CONSTRAINT user_app_settings_and_memories_pkey PRIMARY KEY (id);


--
-- Name: user_chat_preferences user_chat_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_chat_preferences
    ADD CONSTRAINT user_chat_preferences_pkey PRIMARY KEY (id);


--
-- Name: user_check_revisions user_check_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_check_revisions
    ADD CONSTRAINT user_check_revisions_pkey PRIMARY KEY (id);


--
-- Name: user_check_revisions user_check_revisions_revision_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_check_revisions
    ADD CONSTRAINT user_check_revisions_revision_id_unique UNIQUE (revision_id);


--
-- Name: user_check_runs user_check_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_check_runs
    ADD CONSTRAINT user_check_runs_pkey PRIMARY KEY (id);


--
-- Name: user_check_runs user_check_runs_run_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_check_runs
    ADD CONSTRAINT user_check_runs_run_id_unique UNIQUE (run_id);


--
-- Name: user_check_source_results user_check_source_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_check_source_results
    ADD CONSTRAINT user_check_source_results_pkey PRIMARY KEY (id);


--
-- Name: user_checks user_checks_check_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_checks
    ADD CONSTRAINT user_checks_check_id_unique UNIQUE (check_id);


--
-- Name: user_checks user_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_checks
    ADD CONSTRAINT user_checks_pkey PRIMARY KEY (id);


--
-- Name: user_daily_inspirations user_daily_inspirations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_daily_inspirations
    ADD CONSTRAINT user_daily_inspirations_pkey PRIMARY KEY (id);


--
-- Name: user_passkeys user_passkeys_credential_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_passkeys
    ADD CONSTRAINT user_passkeys_credential_id_unique UNIQUE (credential_id);


--
-- Name: user_passkeys user_passkeys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_passkeys
    ADD CONSTRAINT user_passkeys_pkey PRIMARY KEY (id);


--
-- Name: user_plan_acceptance_criteria user_plan_acceptance_criteria_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_acceptance_criteria
    ADD CONSTRAINT user_plan_acceptance_criteria_pkey PRIMARY KEY (id);


--
-- Name: user_plan_activity user_plan_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_activity
    ADD CONSTRAINT user_plan_activity_pkey PRIMARY KEY (id);


--
-- Name: user_plan_artifacts user_plan_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_artifacts
    ADD CONSTRAINT user_plan_artifacts_pkey PRIMARY KEY (id);


--
-- Name: user_plan_assumptions user_plan_assumptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_assumptions
    ADD CONSTRAINT user_plan_assumptions_pkey PRIMARY KEY (id);


--
-- Name: user_plan_check_links user_plan_check_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_check_links
    ADD CONSTRAINT user_plan_check_links_pkey PRIMARY KEY (id);


--
-- Name: user_plan_execution_contexts user_plan_execution_contexts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_execution_contexts
    ADD CONSTRAINT user_plan_execution_contexts_pkey PRIMARY KEY (id);


--
-- Name: user_plan_key_wrappers user_plan_key_wrappers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_key_wrappers
    ADD CONSTRAINT user_plan_key_wrappers_pkey PRIMARY KEY (id);


--
-- Name: user_plan_learnings user_plan_learnings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_learnings
    ADD CONSTRAINT user_plan_learnings_pkey PRIMARY KEY (id);


--
-- Name: user_plan_reference_patterns user_plan_reference_patterns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_reference_patterns
    ADD CONSTRAINT user_plan_reference_patterns_pkey PRIMARY KEY (id);


--
-- Name: user_plan_revisions user_plan_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_revisions
    ADD CONSTRAINT user_plan_revisions_pkey PRIMARY KEY (id);


--
-- Name: user_plan_verification_artifacts user_plan_verification_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_verification_artifacts
    ADD CONSTRAINT user_plan_verification_artifacts_pkey PRIMARY KEY (id);


--
-- Name: user_plan_verification_runs user_plan_verification_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_verification_runs
    ADD CONSTRAINT user_plan_verification_runs_pkey PRIMARY KEY (id);


--
-- Name: user_plan_verifications user_plan_verifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plan_verifications
    ADD CONSTRAINT user_plan_verifications_pkey PRIMARY KEY (id);


--
-- Name: user_plans user_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_plans
    ADD CONSTRAINT user_plans_pkey PRIMARY KEY (id);


--
-- Name: user_specification_revisions user_specification_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_specification_revisions
    ADD CONSTRAINT user_specification_revisions_pkey PRIMARY KEY (id);


--
-- Name: user_specification_revisions user_specification_revisions_revision_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_specification_revisions
    ADD CONSTRAINT user_specification_revisions_revision_id_unique UNIQUE (revision_id);


--
-- Name: user_specifications user_specifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_specifications
    ADD CONSTRAINT user_specifications_pkey PRIMARY KEY (id);


--
-- Name: user_specifications user_specifications_specification_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_specifications
    ADD CONSTRAINT user_specifications_specification_id_unique UNIQUE (specification_id);


--
-- Name: user_task_activity user_task_activity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_task_activity
    ADD CONSTRAINT user_task_activity_pkey PRIMARY KEY (id);


--
-- Name: user_task_archives user_task_archives_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_task_archives
    ADD CONSTRAINT user_task_archives_pkey PRIMARY KEY (id);


--
-- Name: user_task_execution_contexts user_task_execution_contexts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_task_execution_contexts
    ADD CONSTRAINT user_task_execution_contexts_pkey PRIMARY KEY (id);


--
-- Name: user_task_key_wrappers user_task_key_wrappers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_task_key_wrappers
    ADD CONSTRAINT user_task_key_wrappers_pkey PRIMARY KEY (id);


--
-- Name: user_tasks user_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_tasks
    ADD CONSTRAINT user_tasks_pkey PRIMARY KEY (id);


--
-- Name: user_work_dependencies user_work_dependencies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_work_dependencies
    ADD CONSTRAINT user_work_dependencies_pkey PRIMARY KEY (id);


--
-- Name: web_analytics_daily web_analytics_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_analytics_daily
    ADD CONSTRAINT web_analytics_daily_pkey PRIMARY KEY (id);


--
-- Name: webhooks webhooks_key_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhooks
    ADD CONSTRAINT webhooks_key_hash_unique UNIQUE (key_hash);


--
-- Name: webhooks webhooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhooks
    ADD CONSTRAINT webhooks_pkey PRIMARY KEY (id);


--
-- Name: workflow_assistant_proposals workflow_assistant_proposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_assistant_proposals
    ADD CONSTRAINT workflow_assistant_proposals_pkey PRIMARY KEY (id);


--
-- Name: workflow_authoring_operations workflow_authoring_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_authoring_operations
    ADD CONSTRAINT workflow_authoring_operations_pkey PRIMARY KEY (id);


--
-- Name: workflow_chat_deliveries workflow_chat_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_chat_deliveries
    ADD CONSTRAINT workflow_chat_deliveries_pkey PRIMARY KEY (id);


--
-- Name: workflow_chat_notifications workflow_chat_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_chat_notifications
    ADD CONSTRAINT workflow_chat_notifications_pkey PRIMARY KEY (id);


--
-- Name: workflow_completion_notifications workflow_completion_notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_completion_notifications
    ADD CONSTRAINT workflow_completion_notifications_pkey PRIMARY KEY (id);


--
-- Name: workflow_delivery_history workflow_delivery_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_delivery_history
    ADD CONSTRAINT workflow_delivery_history_pkey PRIMARY KEY (id);


--
-- Name: workflow_encrypted_blobs workflow_encrypted_blobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_encrypted_blobs
    ADD CONSTRAINT workflow_encrypted_blobs_pkey PRIMARY KEY (id);


--
-- Name: workflow_event_receipts workflow_event_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_event_receipts
    ADD CONSTRAINT workflow_event_receipts_pkey PRIMARY KEY (id);


--
-- Name: workflow_input_events workflow_input_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_input_events
    ADD CONSTRAINT workflow_input_events_pkey PRIMARY KEY (id);


--
-- Name: workflow_input_mutations workflow_input_mutations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_input_mutations
    ADD CONSTRAINT workflow_input_mutations_pkey PRIMARY KEY (id);


--
-- Name: workflow_input_sessions workflow_input_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_input_sessions
    ADD CONSTRAINT workflow_input_sessions_pkey PRIMARY KEY (id);


--
-- Name: workflow_node_runs workflow_node_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_node_runs
    ADD CONSTRAINT workflow_node_runs_pkey PRIMARY KEY (id);


--
-- Name: workflow_runs workflow_runs_acceptance_idempotency_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_acceptance_idempotency_key_unique UNIQUE (acceptance_idempotency_key);


--
-- Name: workflow_runs workflow_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_runs
    ADD CONSTRAINT workflow_runs_pkey PRIMARY KEY (id);


--
-- Name: workflow_template_projections workflow_template_projections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_template_projections
    ADD CONSTRAINT workflow_template_projections_pkey PRIMARY KEY (id);


--
-- Name: workflow_template_projections workflow_template_projections_template_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_template_projections
    ADD CONSTRAINT workflow_template_projections_template_id_unique UNIQUE (template_id);


--
-- Name: workflow_template_projections workflow_template_projections_workflow_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_template_projections
    ADD CONSTRAINT workflow_template_projections_workflow_id_unique UNIQUE (workflow_id);


--
-- Name: workflow_triggers workflow_triggers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_triggers
    ADD CONSTRAINT workflow_triggers_pkey PRIMARY KEY (id);


--
-- Name: workflow_triggers workflow_triggers_trigger_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_triggers
    ADD CONSTRAINT workflow_triggers_trigger_id_unique UNIQUE (trigger_id);


--
-- Name: workflow_versions workflow_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_versions
    ADD CONSTRAINT workflow_versions_pkey PRIMARY KEY (id);


--
-- Name: workflow_waits workflow_waits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_waits
    ADD CONSTRAINT workflow_waits_pkey PRIMARY KEY (id);


--
-- Name: workflow_website_state workflow_website_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_website_state
    ADD CONSTRAINT workflow_website_state_pkey PRIMARY KEY (id);


--
-- Name: workflows workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflows
    ADD CONSTRAINT workflows_pkey PRIMARY KEY (id);


--
-- Name: workspace_change_archives workspace_change_archives_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_change_archives
    ADD CONSTRAINT workspace_change_archives_pkey PRIMARY KEY (id);


--
-- Name: workspace_change_entries workspace_change_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_change_entries
    ADD CONSTRAINT workspace_change_entries_pkey PRIMARY KEY (id);


--
-- Name: workspace_change_sets workspace_change_sets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_change_sets
    ADD CONSTRAINT workspace_change_sets_pkey PRIMARY KEY (id);


--
-- Name: account_chat_keys_owner_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX account_chat_keys_owner_uq ON public.account_chat_keys USING btree (hashed_user_id);


--
-- Name: billing_charge_identities_charge_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX billing_charge_identities_charge_uq ON public.billing_charge_identities USING btree (charge_id);


--
-- Name: billing_charge_identities_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_charge_identities_user_created_idx ON public.billing_charge_identities USING btree (hashed_user_id, created_at);


--
-- Name: billing_refund_identities_refund_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX billing_refund_identities_refund_uq ON public.billing_refund_identities USING btree (refund_id);


--
-- Name: billing_reservations_charge_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX billing_reservations_charge_uq ON public.billing_reservations USING btree (charge_id);


--
-- Name: billing_reservations_review_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_reservations_review_due_idx ON public.billing_reservations USING btree (review_after_at, id) WHERE (((state)::text = 'reserved'::text) AND (review_requested_at IS NULL));


--
-- Name: billing_reservations_subject_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_reservations_subject_state_idx ON public.billing_reservations USING btree (subject_kind, subject_hash, state);


--
-- Name: billing_settlement_outbox_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_settlement_outbox_due_idx ON public.billing_settlement_outbox USING btree (state, next_attempt_at, created_at) WHERE ((state)::text = ANY ((ARRAY['pending'::character varying, 'retry_scheduled'::character varying])::text[]));


--
-- Name: billing_settlement_outbox_owner_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX billing_settlement_outbox_owner_open_idx ON public.billing_settlement_outbox USING btree (hashed_user_id, charge_id) WHERE ((state)::text = ANY ((ARRAY['pending'::character varying, 'retry_scheduled'::character varying, 'manual_review'::character varying])::text[]));


--
-- Name: chat_completion_recovery_jobs_pending_chat_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_completion_recovery_jobs_pending_chat_hash_idx ON public.chat_completion_recovery_jobs USING btree (encode(public.digest((chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = ANY ((ARRAY['AVAILABLE'::character varying, 'LEASED'::character varying])::text[])) AND (invalidated_at IS NULL));


--
-- Name: chat_completion_recovery_jobs_pending_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_completion_recovery_jobs_pending_chat_idx ON public.chat_completion_recovery_jobs USING btree (chat_id) WHERE ((state)::text = ANY ((ARRAY['AVAILABLE'::character varying, 'LEASED'::character varying])::text[]));


--
-- Name: chat_compression_checkpoints_archive_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_compression_checkpoints_archive_pending_idx ON public.chat_compression_checkpoints USING btree (id) WHERE ((covered_message_ids IS NOT NULL) AND (compressed_up_to_message_id IS NOT NULL));


--
-- Name: chat_inference_outbox_billing_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_inference_outbox_billing_uq ON public.chat_inference_outbox USING btree (billing_identity);


--
-- Name: chat_inference_outbox_preflight_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_inference_outbox_preflight_uq ON public.chat_inference_outbox USING btree (preflight_id);


--
-- Name: chat_inference_outbox_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_inference_outbox_task_uq ON public.chat_inference_outbox USING btree (inference_task_id);


--
-- Name: chat_key_wrappers_team_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_key_wrappers_team_cursor_idx ON public.chat_key_wrappers USING btree (hashed_chat_id, hashed_team_id, id DESC);


--
-- Name: chat_key_wrappers_user_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_key_wrappers_user_cursor_idx ON public.chat_key_wrappers USING btree (hashed_chat_id, hashed_user_id, id DESC);


--
-- Name: chat_message_archive_pages_first_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_first_window_idx ON public.chat_message_archive_pages USING btree (chat_id, first_timestamp, first_message_id, id) WHERE read_enabled;


--
-- Name: chat_message_archive_pages_ids_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_ids_idx ON public.chat_message_archive_pages USING gin (((message_ids)::jsonb));


--
-- Name: chat_message_archive_pages_number_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_message_archive_pages_number_uq ON public.chat_message_archive_pages USING btree (segment_id, page_number);


--
-- Name: chat_message_archive_pages_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_owner_idx ON public.chat_message_archive_pages USING btree (hashed_user_id, id);


--
-- Name: chat_message_archive_pages_position_missing_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_position_missing_idx ON public.chat_message_archive_pages USING btree (chat_id, id) WHERE (read_enabled AND (message_positions IS NULL));


--
-- Name: chat_message_archive_pages_prune_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_prune_pending_idx ON public.chat_message_archive_pages USING btree (segment_id, page_number) WHERE (NOT pruned);


--
-- Name: chat_message_archive_pages_reader_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_reader_pending_idx ON public.chat_message_archive_pages USING btree (segment_id, page_number) WHERE (NOT reader_verified);


--
-- Name: chat_message_archive_pages_team_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_team_owner_idx ON public.chat_message_archive_pages USING btree (hashed_team_id, id) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: chat_message_archive_pages_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_pages_window_idx ON public.chat_message_archive_pages USING btree (chat_id, last_timestamp DESC, last_message_id DESC) WHERE read_enabled;


--
-- Name: chat_message_archive_segments_checkpoint_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_message_archive_segments_checkpoint_uq ON public.chat_message_archive_segments USING btree (chat_id, checkpoint_id);


--
-- Name: chat_message_archive_segments_prune_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_segments_prune_due_idx ON public.chat_message_archive_segments USING btree (source_copy_until, id) WHERE ((state)::text = 'reader_active'::text);


--
-- Name: chat_message_archive_segments_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_segments_state_idx ON public.chat_message_archive_segments USING btree (state, lease_until, id);


--
-- Name: chat_message_archive_segments_team_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_archive_segments_team_owner_idx ON public.chat_message_archive_segments USING btree (hashed_team_id, id) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: chat_recovery_authorized_direct_skill_embed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_direct_skill_embed_idx ON public.chat_recovery_authorized_direct_skills USING btree (hashed_user_id, primary_embed_id, target_chat_id) WHERE ((state)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_recovery_authorized_direct_skill_owner_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_direct_skill_owner_chat_idx ON public.chat_recovery_authorized_direct_skills USING btree (hashed_user_id, target_chat_id) WHERE ((state)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_recovery_authorized_direct_skill_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_direct_skill_pending_idx ON public.chat_recovery_authorized_direct_skills USING btree (id) WHERE ((state)::text = 'RUNNING'::text);


--
-- Name: chat_recovery_authorized_rerender_embed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_rerender_embed_idx ON public.chat_recovery_authorized_rerenders USING btree (hashed_user_id, primary_embed_id, target_chat_id, expected_embed_version) WHERE ((state)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_recovery_authorized_rerender_owner_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_rerender_owner_chat_idx ON public.chat_recovery_authorized_rerenders USING btree (hashed_user_id, target_chat_id) WHERE ((state)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_recovery_authorized_rerender_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_authorized_rerender_pending_idx ON public.chat_recovery_authorized_rerenders USING btree (id) WHERE ((state)::text = 'RUNNING'::text);


--
-- Name: chat_recovery_chat_deletion_owner_chat_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_chat_deletion_owner_chat_uq ON public.chat_recovery_chat_deletion_fences USING btree (hashed_user_id, chat_id);


--
-- Name: chat_recovery_jobs_assistant_message_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_jobs_assistant_message_uq ON public.chat_completion_recovery_jobs USING btree (assistant_message_id);


--
-- Name: chat_recovery_jobs_owner_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_jobs_owner_active_idx ON public.chat_completion_recovery_jobs USING btree (hashed_user_id, state, chat_id) WHERE (((state)::text = ANY ((ARRAY['AVAILABLE'::character varying, 'LEASED'::character varying])::text[])) AND (invalidated_at IS NULL));


--
-- Name: chat_recovery_jobs_owner_chat_turn_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_jobs_owner_chat_turn_uq ON public.chat_completion_recovery_jobs USING btree (hashed_user_id, chat_id, turn_id);


--
-- Name: chat_recovery_jobs_preflight_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_jobs_preflight_uq ON public.chat_completion_recovery_jobs USING btree (preflight_id);


--
-- Name: chat_recovery_jobs_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_jobs_task_uq ON public.chat_completion_recovery_jobs USING btree (inference_task_id);


--
-- Name: chat_recovery_legacy_batch_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_legacy_batch_active_idx ON public.chat_recovery_legacy_batch_claims USING btree (id) WHERE ((state)::text = ANY ((ARRAY['PREPARED'::character varying, 'CLAIMED'::character varying])::text[]));


--
-- Name: chat_recovery_legacy_batch_owner_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_legacy_batch_owner_chat_idx ON public.chat_recovery_legacy_batch_claims USING btree (hashed_user_id, chat_id) WHERE ((state)::text = ANY ((ARRAY['PREPARED'::character varying, 'CLAIMED'::character varying])::text[]));


--
-- Name: chat_recovery_legacy_batch_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_legacy_batch_task_uq ON public.chat_recovery_legacy_batch_claims USING btree (task_identity);


--
-- Name: chat_recovery_legacy_broker_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_legacy_broker_task_uq ON public.chat_recovery_legacy_batch_claims USING btree (broker_task_id) WHERE (broker_task_id IS NOT NULL);


--
-- Name: chat_recovery_legacy_producer_identity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_legacy_producer_identity_idx ON public.chat_recovery_legacy_output_producers USING btree (legacy_task_identity, state);


--
-- Name: chat_recovery_legacy_producer_owner_embed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_legacy_producer_owner_embed_idx ON public.chat_recovery_legacy_output_producers USING btree (hashed_user_id, primary_embed_id, target_chat_id) WHERE ((state)::text = ANY ((ARRAY['PENDING'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_recovery_output_producer_child_ordinal_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_output_producer_child_ordinal_uq ON public.chat_recovery_output_producer_children USING btree (producer_intent_id, ordinal);


--
-- Name: chat_recovery_output_producer_child_subject_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_output_producer_child_subject_uq ON public.chat_recovery_output_producer_children USING btree (producer_intent_id, subject_id, output_kind, output_version);


--
-- Name: chat_recovery_output_producer_output_ordinal_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_output_producer_output_ordinal_uq ON public.chat_recovery_outputs USING btree (producer_intent_id, producer_ordinal) WHERE (producer_intent_id IS NOT NULL);


--
-- Name: chat_recovery_output_producer_preflight_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_output_producer_preflight_idx ON public.chat_recovery_output_producers USING btree (preflight_id) WHERE ((state)::text = 'PENDING'::text);


--
-- Name: chat_recovery_outputs_active_root_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_active_root_chat_idx ON public.chat_recovery_outputs USING btree (root_chat_id) WHERE (((state)::text = ANY ((ARRAY['PREPARING'::character varying, 'PENDING'::character varying])::text[])) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_active_root_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_active_root_hash_idx ON public.chat_recovery_outputs USING btree (encode(public.digest((root_chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = ANY ((ARRAY['PREPARING'::character varying, 'PENDING'::character varying])::text[])) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_active_target_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_active_target_chat_idx ON public.chat_recovery_outputs USING btree (target_chat_id) WHERE (((state)::text = ANY ((ARRAY['PREPARING'::character varying, 'PENDING'::character varying])::text[])) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_active_target_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_active_target_hash_idx ON public.chat_recovery_outputs USING btree (encode(public.digest((target_chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = ANY ((ARRAY['PREPARING'::character varying, 'PENDING'::character varying])::text[])) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_identity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_recovery_outputs_identity_uq ON public.chat_recovery_outputs USING btree (hashed_user_id, turn_id, target_chat_id, subject_id, output_kind, output_version);


--
-- Name: chat_recovery_outputs_metering_root_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_metering_root_idx ON public.chat_recovery_outputs USING btree (root_chat_id, id) WHERE (((state)::text = 'PENDING'::text) AND ((payload_storage)::text = 's3'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_owner_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_owner_active_idx ON public.chat_recovery_outputs USING btree (hashed_user_id, state, created_at, id) WHERE (((state)::text = ANY ((ARRAY['PREPARING'::character varying, 'PENDING'::character varying])::text[])) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_owner_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_owner_pending_idx ON public.chat_recovery_outputs USING btree (hashed_user_id, created_at, id) WHERE (((state)::text = 'PENDING'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_pending_root_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_pending_root_chat_idx ON public.chat_recovery_outputs USING btree (root_chat_id) WHERE (((state)::text = 'PENDING'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_pending_root_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_pending_root_hash_idx ON public.chat_recovery_outputs USING btree (encode(public.digest((root_chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = 'PENDING'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_pending_target_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_pending_target_chat_idx ON public.chat_recovery_outputs USING btree (target_chat_id) WHERE (((state)::text = 'PENDING'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_pending_target_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_pending_target_hash_idx ON public.chat_recovery_outputs USING btree (encode(public.digest((target_chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = 'PENDING'::text) AND (deleted_at IS NULL));


--
-- Name: chat_recovery_outputs_root_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_root_state_idx ON public.chat_recovery_outputs USING btree (hashed_user_id, root_chat_id, state, created_at);


--
-- Name: chat_recovery_outputs_s3_locator_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_s3_locator_idx ON public.chat_recovery_outputs USING btree (payload_s3_key) WHERE (payload_s3_key IS NOT NULL);


--
-- Name: chat_recovery_outputs_target_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_outputs_target_state_idx ON public.chat_recovery_outputs USING btree (hashed_user_id, target_chat_id, state, created_at);


--
-- Name: chat_recovery_preflights_owner_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_recovery_preflights_owner_active_idx ON public.chat_turn_preflights USING btree (hashed_user_id, state, chat_id) WHERE (((state)::text = ANY ((ARRAY['PREPARED'::character varying, 'ENQUEUED'::character varying, 'RUNNING'::character varying])::text[])) AND (deletion_invalidated_at IS NULL));


--
-- Name: chat_sync_changes_retention_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_sync_changes_retention_idx ON public.chat_sync_changes USING btree (created_at);


--
-- Name: chat_sync_opened_chats_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_sync_opened_chats_order_idx ON public.chat_sync_opened_chats USING btree (user_scope, chat_scope, revision DESC, chat_id);


--
-- Name: chat_turn_preflights_active_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_turn_preflights_active_chat_idx ON public.chat_turn_preflights USING btree (chat_id) WHERE ((state)::text = ANY ((ARRAY['PREPARED'::character varying, 'ENQUEUED'::character varying, 'RUNNING'::character varying])::text[]));


--
-- Name: chat_turn_preflights_billing_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_turn_preflights_billing_uq ON public.chat_turn_preflights USING btree (billing_identity) WHERE (billing_identity IS NOT NULL);


--
-- Name: chat_turn_preflights_owner_chat_turn_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_turn_preflights_owner_chat_turn_uq ON public.chat_turn_preflights USING btree (hashed_user_id, chat_id, turn_id);


--
-- Name: chat_turn_preflights_running_chat_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_turn_preflights_running_chat_hash_idx ON public.chat_turn_preflights USING btree (encode(public.digest((chat_id)::text, 'sha256'::text), 'hex'::text)) WHERE (((state)::text = 'RUNNING'::text) AND (deletion_invalidated_at IS NULL));


--
-- Name: chat_turn_preflights_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_turn_preflights_task_uq ON public.chat_turn_preflights USING btree (inference_task_id) WHERE (inference_task_id IS NOT NULL);


--
-- Name: chat_turn_preflights_user_message_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_turn_preflights_user_message_uq ON public.chat_turn_preflights USING btree (user_message_id);


--
-- Name: chats_owner_main_hot_recency_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chats_owner_main_hot_recency_idx ON public.chats USING btree (hashed_user_id, COALESCE(last_edited_overall_timestamp, updated_at, 0), id) WHERE ((parent_id IS NULL) AND (COALESCE(is_sub_chat, false) = false) AND ((storage_state IS NULL) OR ((storage_state)::text = 'hot'::text)));


--
-- Name: chats_personal_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chats_personal_slug_hash_uq ON public.chats USING btree (hashed_user_id, slug_lookup_hash) WHERE ((hashed_team_id IS NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: chats_storage_hashed_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chats_storage_hashed_id_idx ON public.chats USING btree (encode(public.digest((id)::text, 'sha256'::text), 'hex'::text));


--
-- Name: chats_team_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chats_team_slug_hash_uq ON public.chats USING btree (hashed_team_id, slug_lookup_hash) WHERE ((hashed_team_id IS NOT NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: code_run_outputs_sync_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX code_run_outputs_sync_cursor_idx ON public.code_run_outputs USING btree (chat_id, author_user_id, updated_at DESC, id DESC);


--
-- Name: cold_archive_manifests_metering_resource_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cold_archive_manifests_metering_resource_idx ON public.cold_archive_manifests USING btree (resource_id, state, archive_id);


--
-- Name: email_deliveries_storage_receipt_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_deliveries_storage_receipt_pending_idx ON public.email_deliveries USING btree (provider_receipt_checked_at, id) WHERE (((email_type)::text = 'storage-billing-warning'::text) AND ((status)::text = 'sent'::text) AND ((provider_delivery_state)::text = 'accepted'::text) AND (storage_warning_acknowledged_at IS NULL));


--
-- Name: email_deliveries_storage_warning_retry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX email_deliveries_storage_warning_retry_idx ON public.email_deliveries USING btree (processing_started_at, id) WHERE (((email_type)::text = 'storage-billing-warning'::text) AND (storage_warning_acknowledged_at IS NULL) AND ((status)::text = ANY ((ARRAY['processing'::character varying, 'failed'::character varying, 'sent'::character varying])::text[])));


--
-- Name: embed_diffs_metering_archive_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embed_diffs_metering_archive_idx ON public.embed_diffs USING btree (embed_id, id) WHERE ((archive_state)::text = ANY ((ARRAY['reader_active'::character varying, 'pruned'::character varying])::text[]));


--
-- Name: embed_keys_hashed_chat_type_embed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embed_keys_hashed_chat_type_embed_idx ON public.embed_keys USING btree (hashed_chat_id, key_type, hashed_embed_id, id);


--
-- Name: embed_keys_storage_reference_guard_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embed_keys_storage_reference_guard_idx ON public.embed_keys USING btree (hashed_embed_id, id);


--
-- Name: embed_keys_user_type_embed_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embed_keys_user_type_embed_cursor_idx ON public.embed_keys USING btree (hashed_user_id, key_type, hashed_embed_id, id);


--
-- Name: embeds_apps_personal_catalog_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_apps_personal_catalog_idx ON public.embeds USING btree (hashed_user_id, app_id, created_at DESC, embed_id DESC) WHERE ((hashed_team_id IS NULL) AND ((workspace_origin)::text = ANY ((ARRAY['web_apps'::character varying, 'chat'::character varying])::text[])));


--
-- Name: embeds_apps_root_graph_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_apps_root_graph_idx ON public.embeds USING btree (root_embed_id, embed_id) WHERE (root_embed_id IS NOT NULL);


--
-- Name: embeds_apps_team_catalog_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_apps_team_catalog_idx ON public.embeds USING btree (hashed_team_id, app_id, created_at DESC, embed_id DESC) WHERE ((hashed_team_id IS NOT NULL) AND ((workspace_origin)::text = ANY ((ARRAY['web_apps'::character varying, 'chat'::character varying])::text[])));


--
-- Name: embeds_hashed_chat_created_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_hashed_chat_created_cursor_idx ON public.embeds USING btree (hashed_chat_id, created_at DESC, id DESC);


--
-- Name: embeds_hashed_embed_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_hashed_embed_id_idx ON public.embeds USING btree (hashed_embed_id) WHERE (hashed_embed_id IS NOT NULL);


--
-- Name: embeds_storage_hashed_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeds_storage_hashed_id_idx ON public.embeds USING btree (encode(public.digest((embed_id)::text, 'sha256'::text), 'hex'::text), id);


--
-- Name: messages_chat_created_client_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX messages_chat_created_client_id_idx ON public.messages USING btree (chat_id, created_at, client_message_id, id);


--
-- Name: notebook_run_outputs_sync_cursor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notebook_run_outputs_sync_cursor_idx ON public.notebook_run_outputs USING btree (chat_id, author_user_id, updated_at DESC, id DESC);


--
-- Name: project_commits_team_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_commits_team_project_idx ON public.project_commits USING btree (hashed_team_id, hashed_project_id, created_at);


--
-- Name: project_folders_team_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_folders_team_project_idx ON public.project_folders USING btree (hashed_team_id, hashed_project_id);


--
-- Name: project_items_chat_target_guard_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_items_chat_target_guard_idx ON public.project_items USING btree (target_id_hash, id) WHERE (((item_type)::text = 'chat'::text) AND (deleted_target_state IS NULL));


--
-- Name: project_items_embed_target_guard_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_items_embed_target_guard_idx ON public.project_items USING btree (target_id_hash, id) WHERE (((item_type)::text = 'embed'::text) AND (deleted_target_state IS NULL));


--
-- Name: project_items_team_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_items_team_project_idx ON public.project_items USING btree (hashed_team_id, hashed_project_id);


--
-- Name: project_items_upload_target_guard_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_items_upload_target_guard_idx ON public.project_items USING btree (target_id_hash, id) WHERE (((item_type)::text = 'upload'::text) AND (deleted_target_state IS NULL));


--
-- Name: project_settings_team_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_settings_team_project_idx ON public.project_settings USING btree (hashed_team_id, hashed_project_id);


--
-- Name: project_sources_personal_source_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX project_sources_personal_source_uq ON public.project_sources USING btree (hashed_user_id, source_id) WHERE (hashed_team_id IS NULL);


--
-- Name: project_sources_team_source_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX project_sources_team_source_uq ON public.project_sources USING btree (hashed_team_id, source_id) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: project_task_sync_retention_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX project_task_sync_retention_idx ON public.project_task_sync_changes USING btree (created_at);


--
-- Name: projects_personal_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX projects_personal_slug_hash_uq ON public.projects USING btree (hashed_user_id, slug_lookup_hash) WHERE ((hashed_team_id IS NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: projects_team_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX projects_team_slug_hash_uq ON public.projects USING btree (hashed_team_id, slug_lookup_hash) WHERE ((hashed_team_id IS NOT NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: storage_billing_owner_dunning_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_billing_owner_dunning_due_idx ON public.storage_billing_owner_state USING btree (id, last_warning_at) WHERE (((warning_count >= 1) AND (warning_count <= 3)) AND (closed_at IS NULL) AND (warning_manual_review_at IS NULL));


--
-- Name: storage_billing_periods_charge_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_billing_periods_charge_uq ON public.storage_billing_periods USING btree (charge_id);


--
-- Name: storage_billing_periods_owner_debt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_billing_periods_owner_debt_idx ON public.storage_billing_periods USING btree (hashed_user_id, state, period_start_at, id);


--
-- Name: storage_billing_periods_waiver_episode_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_billing_periods_waiver_episode_idx ON public.storage_billing_periods USING btree (hashed_user_id, waived_episode_id) WHERE (waived_episode_id IS NOT NULL);


--
-- Name: storage_billing_warning_units_episode_unit_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_billing_warning_units_episode_unit_uq ON public.storage_billing_warning_units USING btree (episode_id, unit_id);


--
-- Name: storage_billing_warning_units_owner_page_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_billing_warning_units_owner_page_idx ON public.storage_billing_warning_units USING btree (hashed_user_id, episode_id, unit_id);


--
-- Name: storage_deletion_tombstones_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_deletion_tombstones_due_idx ON public.storage_deletion_tombstones USING btree (next_attempt_at, created_at) WHERE ((state)::text = ANY ((ARRAY['pending'::character varying, 'retry_scheduled'::character varying])::text[]));


--
-- Name: storage_deletion_tombstones_identity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_deletion_tombstones_identity_uq ON public.storage_deletion_tombstones USING btree (idempotency_key);


--
-- Name: storage_region_health_region_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_region_health_region_uq ON public.storage_region_health USING btree (region);


--
-- Name: storage_replication_jobs_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX storage_replication_jobs_due_idx ON public.storage_replication_jobs USING btree (next_attempt_at, created_at) WHERE ((state)::text = ANY ((ARRAY['pending'::character varying, 'retry_scheduled'::character varying])::text[]));


--
-- Name: storage_replication_jobs_identity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX storage_replication_jobs_identity_uq ON public.storage_replication_jobs USING btree (idempotency_key);


--
-- Name: sub_chat_batches_orchestration_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sub_chat_batches_orchestration_claim_idx ON public.sub_chat_orchestration_batches USING btree (orchestration_id, continuation_claimed, updated_at);


--
-- Name: sub_chat_batches_orchestration_parent_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_batches_orchestration_parent_id_uq ON public.sub_chat_orchestration_batches USING btree (orchestration_id, parent_chat_id, id);


--
-- Name: sub_chat_children_chat_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_children_chat_uq ON public.sub_chat_orchestration_children USING btree (child_chat_id);


--
-- Name: sub_chat_children_inference_task_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_children_inference_task_uq ON public.sub_chat_orchestration_children USING btree (inference_task_id) WHERE (inference_task_id IS NOT NULL);


--
-- Name: sub_chat_children_orchestration_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sub_chat_children_orchestration_state_idx ON public.sub_chat_orchestration_children USING btree (orchestration_id, state, created_at);


--
-- Name: sub_chat_children_orchestration_token_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_children_orchestration_token_uq ON public.sub_chat_orchestration_children USING btree (orchestration_id, dispatch_token_hash);


--
-- Name: sub_chat_operations_charge_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sub_chat_operations_charge_idx ON public.sub_chat_orchestration_operations USING btree (orchestration_id, charge_id, state);


--
-- Name: sub_chat_operations_identity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_operations_identity_uq ON public.sub_chat_orchestration_operations USING btree (operation_id);


--
-- Name: sub_chat_operations_orchestration_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sub_chat_operations_orchestration_state_idx ON public.sub_chat_orchestration_operations USING btree (orchestration_id, state, created_at);


--
-- Name: sub_chat_orchestrations_owner_root_turn_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sub_chat_orchestrations_owner_root_turn_uq ON public.sub_chat_orchestrations USING btree (hashed_user_id, root_chat_id, root_turn_id);


--
-- Name: sub_chat_orchestrations_owner_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sub_chat_orchestrations_owner_status_idx ON public.sub_chat_orchestrations USING btree (hashed_user_id, status, updated_at);


--
-- Name: team_credit_events_event_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_credit_events_event_uq ON public.team_credit_events USING btree (event_id);


--
-- Name: team_storage_billing_charge_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_storage_billing_charge_uq ON public.team_storage_billing_periods USING btree (charge_id);


--
-- Name: team_storage_billing_debt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX team_storage_billing_debt_idx ON public.team_storage_billing_periods USING btree (hashed_team_id, state, period_start_at, id);


--
-- Name: team_storage_billing_period_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_storage_billing_period_uq ON public.team_storage_billing_periods USING btree (hashed_team_id, period_start_at);


--
-- Name: team_storage_billing_unit_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_storage_billing_unit_uq ON public.team_storage_billing_warning_units USING btree (episode_id, unit_id);


--
-- Name: team_storage_billing_units_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX team_storage_billing_units_owner_idx ON public.team_storage_billing_warning_units USING btree (hashed_team_id, episode_id, unit_id);


--
-- Name: team_usage_events_event_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX team_usage_events_event_uq ON public.team_usage_events USING btree (event_id);


--
-- Name: upload_files_storage_hashed_embed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX upload_files_storage_hashed_embed_idx ON public.upload_files USING btree (encode(public.digest((embed_id)::text, 'sha256'::text), 'hex'::text)) WHERE (embed_id IS NOT NULL);


--
-- Name: upload_files_storage_hashed_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX upload_files_storage_hashed_id_idx ON public.upload_files USING btree (encode(public.digest((id)::text, 'sha256'::text), 'hex'::text));


--
-- Name: usage_charge_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_charge_id_uq ON public.usage USING btree (charge_id) WHERE (charge_id IS NOT NULL);


--
-- Name: usage_daily_api_key_user_api_key_date_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_daily_api_key_user_api_key_date_uq ON public.usage_daily_api_key_summaries USING btree (user_id_hash, api_key_hash, date) WHERE ((api_key_hash IS NOT NULL) AND ((api_key_hash)::text <> ''::text) AND (date IS NOT NULL) AND ((date)::text <> ''::text));


--
-- Name: usage_daily_api_key_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_daily_api_key_user_date_idx ON public.usage_daily_api_key_summaries USING btree (user_id_hash, date);


--
-- Name: usage_daily_app_user_app_date_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_daily_app_user_app_date_uq ON public.usage_daily_app_summaries USING btree (user_id_hash, app_id, date) WHERE ((app_id IS NOT NULL) AND ((app_id)::text <> ''::text) AND (date IS NOT NULL) AND ((date)::text <> ''::text));


--
-- Name: usage_daily_app_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_daily_app_user_date_idx ON public.usage_daily_app_summaries USING btree (user_id_hash, date);


--
-- Name: usage_daily_chat_user_chat_date_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_daily_chat_user_chat_date_uq ON public.usage_daily_chat_summaries USING btree (user_id_hash, chat_id, date) WHERE ((chat_id IS NOT NULL) AND ((chat_id)::text <> ''::text) AND (date IS NOT NULL) AND ((date)::text <> ''::text));


--
-- Name: usage_daily_chat_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_daily_chat_user_date_idx ON public.usage_daily_chat_summaries USING btree (user_id_hash, date);


--
-- Name: usage_monthly_api_key_user_api_key_month_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_monthly_api_key_user_api_key_month_uq ON public.usage_monthly_api_key_summaries USING btree (user_id_hash, api_key_hash, year_month) WHERE ((api_key_hash IS NOT NULL) AND ((api_key_hash)::text <> ''::text) AND (year_month IS NOT NULL) AND ((year_month)::text <> ''::text));


--
-- Name: usage_monthly_api_key_user_month_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_monthly_api_key_user_month_idx ON public.usage_monthly_api_key_summaries USING btree (user_id_hash, year_month);


--
-- Name: usage_monthly_app_user_app_month_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_monthly_app_user_app_month_uq ON public.usage_monthly_app_summaries USING btree (user_id_hash, app_id, year_month) WHERE ((app_id IS NOT NULL) AND ((app_id)::text <> ''::text) AND (year_month IS NOT NULL) AND ((year_month)::text <> ''::text));


--
-- Name: usage_monthly_app_user_month_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_monthly_app_user_month_idx ON public.usage_monthly_app_summaries USING btree (user_id_hash, year_month);


--
-- Name: usage_monthly_chat_user_chat_month_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_monthly_chat_user_chat_month_uq ON public.usage_monthly_chat_summaries USING btree (user_id_hash, chat_id, year_month) WHERE ((chat_id IS NOT NULL) AND ((chat_id)::text <> ''::text) AND (year_month IS NOT NULL) AND ((year_month)::text <> ''::text));


--
-- Name: usage_monthly_chat_user_month_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_monthly_chat_user_month_idx ON public.usage_monthly_chat_summaries USING btree (user_id_hash, year_month);


--
-- Name: usage_orchestration_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_orchestration_created_idx ON public.usage USING btree (orchestration_id, created_at) WHERE (orchestration_id IS NOT NULL);


--
-- Name: usage_period_rollups_user_granularity_period_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX usage_period_rollups_user_granularity_period_idx ON public.usage_period_rollups USING btree (user_id_hash, granularity, period_key);


--
-- Name: usage_period_rollups_user_period_start_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_period_rollups_user_period_start_idx ON public.usage_period_rollups USING btree (user_id_hash, granularity, period_start DESC);


--
-- Name: usage_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_user_created_idx ON public.usage USING btree (user_id_hash, created_at DESC);


--
-- Name: usage_user_root_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_user_root_created_idx ON public.usage USING btree (user_id_hash, root_chat_id, created_at) WHERE (root_chat_id IS NOT NULL);


--
-- Name: user_chat_preferences_owner_chat_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_chat_preferences_owner_chat_uq ON public.user_chat_preferences USING btree (hashed_user_id, chat_id);


--
-- Name: user_chat_preferences_owner_updated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_chat_preferences_owner_updated_idx ON public.user_chat_preferences USING btree (hashed_user_id, updated_at DESC);


--
-- Name: user_plans_personal_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_plans_personal_slug_hash_uq ON public.user_plans USING btree (hashed_user_id, slug_lookup_hash) WHERE ((hashed_team_id IS NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: user_plans_team_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_plans_team_slug_hash_uq ON public.user_plans USING btree (hashed_team_id, slug_lookup_hash) WHERE ((hashed_team_id IS NOT NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: user_specification_personal_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_specification_personal_project_idx ON public.user_specifications USING btree (hashed_user_id, home_project_hash, specification_id) WHERE (hashed_team_id IS NULL);


--
-- Name: user_specification_revision_number_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_specification_revision_number_uq ON public.user_specification_revisions USING btree (specification_id, revision_number);


--
-- Name: user_specification_revision_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_specification_revision_owner_idx ON public.user_specification_revisions USING btree (hashed_user_id, hashed_team_id, home_project_hash);


--
-- Name: user_specification_team_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_specification_team_project_idx ON public.user_specifications USING btree (hashed_team_id, home_project_hash, specification_id) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: user_task_activity_personal_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_task_activity_personal_created_idx ON public.user_task_activity USING btree (hashed_task_id, hashed_user_id, created_at, entry_id) WHERE (hashed_team_id IS NULL);


--
-- Name: user_task_activity_task_entry_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_task_activity_task_entry_uq ON public.user_task_activity USING btree (hashed_task_id, entry_id);


--
-- Name: user_task_activity_team_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_task_activity_team_created_idx ON public.user_task_activity USING btree (hashed_task_id, hashed_team_id, created_at, entry_id) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: user_task_archives_owner_archived_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_task_archives_owner_archived_idx ON public.user_task_archives USING btree (hashed_user_id, archived_at DESC);


--
-- Name: user_task_key_wrappers_task_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_task_key_wrappers_task_owner_idx ON public.user_task_key_wrappers USING btree (hashed_task_id, hashed_user_id);


--
-- Name: user_tasks_due_openmates_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_due_openmates_idx ON public.user_tasks USING btree (due_at, "position", created_at) WHERE (((assignee_type)::text = 'openmates'::text) AND (due_at IS NOT NULL));


--
-- Name: user_tasks_label_hashes_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_label_hashes_gin_idx ON public.user_tasks USING gin (((label_hashes)::jsonb) jsonb_path_ops);


--
-- Name: user_tasks_openmates_admission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_openmates_admission_idx ON public.user_tasks USING btree (status, assignee_type, due_at, priority DESC, "position", created_at) WHERE (((assignee_type)::text = 'openmates'::text) AND ((status)::text = ANY ((ARRAY['todo'::character varying, 'in_progress'::character varying, 'blocked'::character varying])::text[])));


--
-- Name: user_tasks_owner_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_owner_chat_idx ON public.user_tasks USING btree (hashed_user_id, hashed_primary_chat_id, "position", created_at) WHERE (hashed_primary_chat_id IS NOT NULL);


--
-- Name: user_tasks_owner_completed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_owner_completed_idx ON public.user_tasks USING btree (hashed_user_id, completed_at) WHERE (completed_at IS NOT NULL);


--
-- Name: user_tasks_owner_external_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_owner_external_chat_idx ON public.user_tasks USING btree (hashed_user_id, external_chat_provider, external_chat_lookup_hash, "position", created_at) WHERE ((hashed_team_id IS NULL) AND (external_chat_provider IS NOT NULL) AND (external_chat_lookup_hash IS NOT NULL));


--
-- Name: user_tasks_owner_priority_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_owner_priority_idx ON public.user_tasks USING btree (hashed_user_id, priority DESC, "position", created_at);


--
-- Name: user_tasks_owner_status_position_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_owner_status_position_idx ON public.user_tasks USING btree (hashed_user_id, status, "position", created_at);


--
-- Name: user_tasks_personal_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_tasks_personal_slug_hash_uq ON public.user_tasks USING btree (hashed_user_id, slug_lookup_hash) WHERE ((hashed_team_id IS NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: user_tasks_project_hashes_gin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_project_hashes_gin_idx ON public.user_tasks USING gin (((linked_project_hashes)::jsonb) jsonb_path_ops);


--
-- Name: user_tasks_task_hash_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_task_hash_lookup_idx ON public.user_tasks USING btree (encode(public.digest((task_id)::text, 'sha256'::text), 'hex'::text));


--
-- Name: user_tasks_team_admission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_tasks_team_admission_idx ON public.user_tasks USING btree (hashed_team_id, status, assignee_type, priority DESC, "position", created_at) WHERE (hashed_team_id IS NOT NULL);


--
-- Name: user_tasks_team_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_tasks_team_slug_hash_uq ON public.user_tasks USING btree (hashed_team_id, slug_lookup_hash) WHERE ((hashed_team_id IS NOT NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: user_work_dependencies_source_target_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_work_dependencies_source_target_uq ON public.user_work_dependencies USING btree (source_ref, target_ref);


--
-- Name: workflow_assistant_proposals_pending_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_assistant_proposals_pending_expiry_idx ON public.workflow_assistant_proposals USING btree (expires_at, proposal_id) WHERE ((status)::text = 'pending'::text);


--
-- Name: workflow_assistant_proposals_proposal_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_assistant_proposals_proposal_id_uq ON public.workflow_assistant_proposals USING btree (proposal_id);


--
-- Name: workflow_authoring_operations_operation_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_authoring_operations_operation_id_uq ON public.workflow_authoring_operations USING btree (operation_id);


--
-- Name: workflow_chat_notifications_message_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_chat_notifications_message_uq ON public.workflow_chat_notifications USING btree (owner_user_id, chat_id, message_id);


--
-- Name: workflow_chat_notifications_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_chat_notifications_pending_idx ON public.workflow_chat_notifications USING btree (updated_at, id) WHERE (((event_state)::text = 'pending'::text) OR ((push_state)::text = 'pending'::text) OR ((email_state)::text = 'pending'::text));


--
-- Name: workflow_completion_notifications_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_completion_notifications_pending_idx ON public.workflow_completion_notifications USING btree (updated_at, run_id) WHERE (((event_state)::text = 'pending'::text) OR ((push_state)::text = 'pending'::text) OR ((email_state)::text = 'pending'::text));


--
-- Name: workflow_completion_notifications_run_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_completion_notifications_run_id_uq ON public.workflow_completion_notifications USING btree (run_id);


--
-- Name: workflow_deliveries_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_deliveries_run_idx ON public.workflow_chat_deliveries USING btree (workflow_id, run_id);


--
-- Name: workflow_delivery_history_change_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_delivery_history_change_idx ON public.workflow_delivery_history USING btree (workflow_id, change_id, status);


--
-- Name: workflow_delivery_history_delivery_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_delivery_history_delivery_idx ON public.workflow_delivery_history USING btree (delivery_id, status);


--
-- Name: workflow_delivery_history_membership_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_delivery_history_membership_idx ON public.workflow_delivery_history USING btree (workflow_id, destination_hash, fingerprint, status);


--
-- Name: workflow_delivery_history_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_delivery_history_run_idx ON public.workflow_delivery_history USING btree (workflow_id, run_id);


--
-- Name: workflow_event_receipts_trigger_event_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_event_receipts_trigger_event_uq ON public.workflow_event_receipts USING btree (trigger_id, event_id);


--
-- Name: workflow_input_events_session_event_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_input_events_session_event_uq ON public.workflow_input_events USING btree (session_id, event_id);


--
-- Name: workflow_input_mutations_authoring_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_input_mutations_authoring_expiry_idx ON public.workflow_input_mutations USING btree (created_at) WHERE (operation_id IS NOT NULL);


--
-- Name: workflow_input_mutations_operation_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_input_mutations_operation_idx ON public.workflow_input_mutations USING btree (operation_id, hashed_user_id);


--
-- Name: workflow_input_mutations_session_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_input_mutations_session_created_idx ON public.workflow_input_mutations USING btree (session_id, created_at);


--
-- Name: workflow_input_sessions_owner_updated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_input_sessions_owner_updated_idx ON public.workflow_input_sessions USING btree (hashed_user_id, updated_at DESC);


--
-- Name: workflow_runs_acceptance_identity_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_runs_acceptance_identity_uq ON public.workflow_runs USING btree (acceptance_idempotency_key);


--
-- Name: workflow_runs_digest_owner_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_runs_digest_owner_order_idx ON public.workflow_runs USING btree (hashed_user_id, trigger_type, workflow_id, run_id);


--
-- Name: workflow_template_projections_workflow_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_template_projections_workflow_uq ON public.workflow_template_projections USING btree (workflow_id);


--
-- Name: workflow_triggers_due_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_triggers_due_claim_idx ON public.workflow_triggers USING btree (next_run_at, trigger_id) WHERE ((enabled = true) AND ((trigger_type)::text = 'schedule'::text));


--
-- Name: workflow_triggers_due_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_triggers_due_owner_idx ON public.workflow_triggers USING btree (owner_user_id, next_run_at, trigger_id) WHERE ((enabled = true) AND ((trigger_type)::text = 'schedule'::text) AND (owner_user_id IS NOT NULL));


--
-- Name: workflow_triggers_event_routing_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_triggers_event_routing_idx ON public.workflow_triggers USING btree (hashed_user_id, hashed_project_id, source, event_type, trigger_id) WHERE ((enabled = true) AND ((trigger_type)::text = 'event'::text));


--
-- Name: workflow_versions_version_id_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflow_versions_version_id_uq ON public.workflow_versions USING btree (version_id);


--
-- Name: workflow_website_state_origin_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_website_state_origin_idx ON public.workflow_website_state USING btree (workflow_id, origin_run_id);


--
-- Name: workflow_website_state_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_website_state_source_idx ON public.workflow_website_state USING btree (workflow_id, hashed_user_id, source_id, kind);


--
-- Name: workflows_personal_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflows_personal_slug_hash_uq ON public.workflows USING btree (hashed_user_id, slug_lookup_hash) WHERE ((hashed_team_id IS NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: workflows_team_slug_hash_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workflows_team_slug_hash_uq ON public.workflows USING btree (hashed_team_id, slug_lookup_hash) WHERE ((hashed_team_id IS NOT NULL) AND (slug_lookup_hash IS NOT NULL));


--
-- Name: chats account_chat_deletion_project_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER account_chat_deletion_project_ref_guard BEFORE UPDATE ON public.chats FOR EACH ROW EXECUTE FUNCTION public.guard_account_chat_deletion_project_refs();


--
-- Name: directus_users account_chat_keys_user_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER account_chat_keys_user_delete BEFORE DELETE ON public.directus_users FOR EACH ROW EXECUTE FUNCTION public.delete_account_chat_key_backup_with_user();


--
-- Name: embeds account_embed_deletion_project_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER account_embed_deletion_project_ref_guard BEFORE DELETE ON public.embeds FOR EACH ROW EXECUTE FUNCTION public.guard_account_embed_deletion_project_refs();


--
-- Name: upload_files account_upload_deletion_project_ref_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER account_upload_deletion_project_ref_guard BEFORE DELETE ON public.upload_files FOR EACH ROW EXECUTE FUNCTION public.guard_account_upload_deletion_project_refs();


--
-- Name: chats chat_sync_chat_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_chat_trigger AFTER INSERT OR DELETE ON public.chats FOR EACH ROW EXECUTE FUNCTION public.chat_sync_chat_changed();


--
-- Name: chats chat_sync_chat_update_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_chat_update_trigger AFTER UPDATE OF hashed_user_id, hashed_team_id, messages_v, archive_mutation_v, encrypted_chat_key, participant_key_envelopes, title_v, metadata_v, last_edited_overall_timestamp, pinned, unread_count, chat_visibility, participant_user_hashes, parent_id, is_sub_chat, is_shared, is_private, storage_state, budget_limit, encrypted_title, encrypted_icon, encrypted_category, encrypted_chat_summary, encrypted_chat_tags, encrypted_share_cta_text, encrypted_shared_short_url, encrypted_follow_up_request_suggestions, encrypted_suggested_followup_message, encrypted_top_recommended_apps_for_chat, encrypted_recommendations, encrypted_active_focus_id, encrypted_focus_phase_state, encrypted_auto_speak_response, encrypted_wellbeing_scores ON public.chats FOR EACH ROW EXECUTE FUNCTION public.chat_sync_chat_changed();


--
-- Name: chat_recovery_chat_deletion_fences chat_sync_deletion_fence_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_deletion_fence_trigger AFTER INSERT ON public.chat_recovery_chat_deletion_fences FOR EACH ROW EXECUTE FUNCTION public.chat_sync_deletion_fence_changed();


--
-- Name: drafts chat_sync_draft_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_draft_trigger AFTER INSERT OR DELETE OR UPDATE ON public.drafts FOR EACH ROW EXECUTE FUNCTION public.chat_sync_draft_changed();


--
-- Name: embed_keys chat_sync_embed_key_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_embed_key_trigger AFTER INSERT OR DELETE ON public.embed_keys FOR EACH ROW EXECUTE FUNCTION public.chat_sync_hashed_chat_changed('4');


--
-- Name: embeds chat_sync_embed_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_embed_trigger AFTER INSERT OR DELETE ON public.embeds FOR EACH ROW EXECUTE FUNCTION public.chat_sync_hashed_chat_changed('4');


--
-- Name: embeds chat_sync_embed_update_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_embed_update_trigger AFTER UPDATE OF status, encrypted_content, encrypted_text_preview, version_number, hashed_chat_id ON public.embeds FOR EACH ROW EXECUTE FUNCTION public.chat_sync_hashed_chat_changed('4');


--
-- Name: directus_users chat_sync_last_opened_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_last_opened_trigger AFTER UPDATE OF last_opened ON public.directus_users FOR EACH ROW WHEN (((old.last_opened)::text IS DISTINCT FROM (new.last_opened)::text)) EXECUTE FUNCTION public.chat_sync_last_opened_changed();


--
-- Name: messages chat_sync_message_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_message_trigger AFTER INSERT OR DELETE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.chat_sync_message_changed();


--
-- Name: messages chat_sync_message_update_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_message_update_trigger AFTER UPDATE OF encrypted_content ON public.messages FOR EACH ROW WHEN ((old.encrypted_content IS DISTINCT FROM new.encrypted_content)) EXECUTE FUNCTION public.chat_sync_message_changed();


--
-- Name: reminders chat_sync_reminder_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_reminder_trigger AFTER INSERT OR DELETE ON public.reminders FOR EACH ROW EXECUTE FUNCTION public.chat_sync_due_soon_changed();


--
-- Name: reminders chat_sync_reminder_update_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_reminder_update_trigger AFTER UPDATE OF trigger_at, status, target_type, encrypted_target_chat_id ON public.reminders FOR EACH ROW EXECUTE FUNCTION public.chat_sync_due_soon_changed();


--
-- Name: user_app_settings_and_memories chat_sync_saved_item_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_saved_item_trigger AFTER INSERT OR DELETE OR UPDATE ON public.user_app_settings_and_memories FOR EACH ROW EXECUTE FUNCTION public.chat_sync_due_soon_changed();


--
-- Name: chat_key_wrappers chat_sync_wrapper_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chat_sync_wrapper_trigger AFTER INSERT OR DELETE OR UPDATE ON public.chat_key_wrappers FOR EACH ROW EXECUTE FUNCTION public.chat_sync_hashed_chat_changed('8');


--
-- Name: chats chats_unlink_work_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER chats_unlink_work_trigger BEFORE DELETE ON public.chats FOR EACH ROW EXECUTE FUNCTION public.unlink_work_on_chat_deletion();


--
-- Name: embed_keys embed_keys_parent_deletion_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER embed_keys_parent_deletion_guard BEFORE INSERT OR UPDATE ON public.embed_keys FOR EACH ROW EXECUTE FUNCTION public.guard_embed_key_parent_deletion();


--
-- Name: chat_compression_checkpoints guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.chat_compression_checkpoints FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: code_run_outputs guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.code_run_outputs FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: drafts guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.drafts FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: message_highlights guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.message_highlights FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: messages guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: notebook_run_outputs guard_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.notebook_run_outputs FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_graph_storage_state();


--
-- Name: chat_key_wrappers guard_hashed_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_hashed_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.chat_key_wrappers FOR EACH ROW EXECUTE FUNCTION public.enforce_hashed_chat_graph_storage_state();


--
-- Name: embed_keys guard_hashed_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_hashed_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.embed_keys FOR EACH ROW EXECUTE FUNCTION public.enforce_hashed_chat_graph_storage_state();


--
-- Name: embeds guard_hashed_chat_graph_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_hashed_chat_graph_storage_state BEFORE INSERT OR UPDATE ON public.embeds FOR EACH ROW EXECUTE FUNCTION public.enforce_hashed_chat_graph_storage_state();


--
-- Name: chats guard_sub_chat_storage_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_sub_chat_storage_state BEFORE INSERT OR UPDATE OF parent_id ON public.chats FOR EACH ROW EXECUTE FUNCTION public.enforce_sub_chat_storage_state();


--
-- Name: personal_privacy_generations personal_privacy_clock_reset; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER personal_privacy_clock_reset BEFORE UPDATE ON public.personal_privacy_generations FOR EACH ROW EXECUTE FUNCTION public.personal_privacy_generation_reset();


--
-- Name: user_app_settings_and_memories personal_privacy_memory_generation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER personal_privacy_memory_generation AFTER INSERT OR DELETE OR UPDATE ON public.user_app_settings_and_memories FOR EACH ROW EXECUTE FUNCTION public.personal_privacy_memory_changed();


--
-- Name: user_app_settings_and_memories personal_privacy_memory_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER personal_privacy_memory_truncate AFTER TRUNCATE ON public.user_app_settings_and_memories FOR EACH STATEMENT EXECUTE FUNCTION public.personal_privacy_memories_truncated();


--
-- Name: directus_users personal_privacy_settings_generation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER personal_privacy_settings_generation AFTER INSERT OR UPDATE OF encrypted_settings ON public.directus_users FOR EACH ROW EXECUTE FUNCTION public.personal_privacy_settings_changed();


--
-- Name: project_items project_items_chat_target_deletion_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_items_chat_target_deletion_guard BEFORE INSERT OR UPDATE ON public.project_items FOR EACH ROW EXECUTE FUNCTION public.guard_project_item_chat_target_deletion();


--
-- Name: project_items project_items_embed_target_deletion_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_items_embed_target_deletion_guard BEFORE INSERT OR UPDATE ON public.project_items FOR EACH ROW EXECUTE FUNCTION public.guard_project_item_embed_target_deletion();


--
-- Name: project_items project_items_upload_target_deletion_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_items_upload_target_deletion_guard BEFORE INSERT OR UPDATE ON public.project_items FOR EACH ROW EXECUTE FUNCTION public.guard_project_item_upload_target_deletion();


--
-- Name: user_task_activity project_task_sync_activity_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_task_sync_activity_trigger AFTER INSERT OR DELETE OR UPDATE ON public.user_task_activity FOR EACH ROW EXECUTE FUNCTION public.project_task_sync_activity_changed();


--
-- Name: user_work_dependencies project_task_sync_dependency_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_task_sync_dependency_trigger AFTER INSERT OR DELETE OR UPDATE ON public.user_work_dependencies FOR EACH ROW EXECUTE FUNCTION public.project_task_sync_dependency_changed();


--
-- Name: user_tasks project_task_sync_task_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_task_sync_task_trigger AFTER INSERT OR DELETE OR UPDATE ON public.user_tasks FOR EACH ROW EXECUTE FUNCTION public.project_task_sync_task_changed();


--
-- Name: user_task_key_wrappers project_task_sync_wrapper_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER project_task_sync_wrapper_trigger AFTER INSERT OR DELETE OR UPDATE ON public.user_task_key_wrappers FOR EACH ROW EXECUTE FUNCTION public.project_task_sync_wrapper_changed();


--
-- Name: projects projects_specification_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER projects_specification_scope AFTER UPDATE OF hashed_user_id, hashed_team_id ON public.projects FOR EACH ROW WHEN ((((old.hashed_user_id)::text IS DISTINCT FROM (new.hashed_user_id)::text) OR ((old.hashed_team_id)::text IS DISTINCT FROM (new.hashed_team_id)::text))) EXECUTE FUNCTION public.sync_project_specification_scope();


--
-- Name: user_tasks user_tasks_activity_cleanup_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_tasks_activity_cleanup_trigger AFTER DELETE ON public.user_tasks FOR EACH ROW EXECUTE FUNCTION public.delete_user_task_activity_with_task();


--
-- Name: user_tasks user_tasks_conversation_owner_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_tasks_conversation_owner_guard BEFORE INSERT OR UPDATE ON public.user_tasks FOR EACH ROW EXECUTE FUNCTION public.guard_task_conversation_replacement();


--
-- Name: user_tasks user_tasks_lifecycle_activity_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER user_tasks_lifecycle_activity_trigger AFTER INSERT OR UPDATE OF status ON public.user_tasks FOR EACH ROW EXECUTE FUNCTION public.record_user_task_lifecycle_activity();


--
-- Name: directus_access directus_access_policy_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_access
    ADD CONSTRAINT directus_access_policy_foreign FOREIGN KEY (policy) REFERENCES public.directus_policies(id) ON DELETE CASCADE;


--
-- Name: directus_access directus_access_role_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_access
    ADD CONSTRAINT directus_access_role_foreign FOREIGN KEY (role) REFERENCES public.directus_roles(id) ON DELETE CASCADE;


--
-- Name: directus_access directus_access_user_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_access
    ADD CONSTRAINT directus_access_user_foreign FOREIGN KEY ("user") REFERENCES public.directus_users(id) ON DELETE CASCADE;


--
-- Name: directus_collections directus_collections_group_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_collections
    ADD CONSTRAINT directus_collections_group_foreign FOREIGN KEY ("group") REFERENCES public.directus_collections(collection);


--
-- Name: directus_comments directus_comments_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_comments
    ADD CONSTRAINT directus_comments_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_comments directus_comments_user_updated_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_comments
    ADD CONSTRAINT directus_comments_user_updated_foreign FOREIGN KEY (user_updated) REFERENCES public.directus_users(id);


--
-- Name: directus_dashboards directus_dashboards_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_dashboards
    ADD CONSTRAINT directus_dashboards_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_files directus_files_folder_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_files
    ADD CONSTRAINT directus_files_folder_foreign FOREIGN KEY (folder) REFERENCES public.directus_folders(id) ON DELETE SET NULL;


--
-- Name: directus_files directus_files_modified_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_files
    ADD CONSTRAINT directus_files_modified_by_foreign FOREIGN KEY (modified_by) REFERENCES public.directus_users(id);


--
-- Name: directus_files directus_files_uploaded_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_files
    ADD CONSTRAINT directus_files_uploaded_by_foreign FOREIGN KEY (uploaded_by) REFERENCES public.directus_users(id);


--
-- Name: directus_flows directus_flows_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_flows
    ADD CONSTRAINT directus_flows_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_folders directus_folders_parent_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_folders
    ADD CONSTRAINT directus_folders_parent_foreign FOREIGN KEY (parent) REFERENCES public.directus_folders(id);


--
-- Name: directus_notifications directus_notifications_recipient_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_notifications
    ADD CONSTRAINT directus_notifications_recipient_foreign FOREIGN KEY (recipient) REFERENCES public.directus_users(id) ON DELETE CASCADE;


--
-- Name: directus_notifications directus_notifications_sender_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_notifications
    ADD CONSTRAINT directus_notifications_sender_foreign FOREIGN KEY (sender) REFERENCES public.directus_users(id);


--
-- Name: directus_operations directus_operations_flow_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_flow_foreign FOREIGN KEY (flow) REFERENCES public.directus_flows(id) ON DELETE CASCADE;


--
-- Name: directus_operations directus_operations_reject_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_reject_foreign FOREIGN KEY (reject) REFERENCES public.directus_operations(id);


--
-- Name: directus_operations directus_operations_resolve_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_resolve_foreign FOREIGN KEY (resolve) REFERENCES public.directus_operations(id);


--
-- Name: directus_operations directus_operations_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_operations
    ADD CONSTRAINT directus_operations_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_panels directus_panels_dashboard_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_panels
    ADD CONSTRAINT directus_panels_dashboard_foreign FOREIGN KEY (dashboard) REFERENCES public.directus_dashboards(id) ON DELETE CASCADE;


--
-- Name: directus_panels directus_panels_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_panels
    ADD CONSTRAINT directus_panels_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_permissions directus_permissions_policy_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_permissions
    ADD CONSTRAINT directus_permissions_policy_foreign FOREIGN KEY (policy) REFERENCES public.directus_policies(id) ON DELETE CASCADE;


--
-- Name: directus_presets directus_presets_role_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_presets
    ADD CONSTRAINT directus_presets_role_foreign FOREIGN KEY (role) REFERENCES public.directus_roles(id) ON DELETE CASCADE;


--
-- Name: directus_presets directus_presets_user_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_presets
    ADD CONSTRAINT directus_presets_user_foreign FOREIGN KEY ("user") REFERENCES public.directus_users(id) ON DELETE CASCADE;


--
-- Name: directus_revisions directus_revisions_activity_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_revisions
    ADD CONSTRAINT directus_revisions_activity_foreign FOREIGN KEY (activity) REFERENCES public.directus_activity(id) ON DELETE CASCADE;


--
-- Name: directus_revisions directus_revisions_parent_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_revisions
    ADD CONSTRAINT directus_revisions_parent_foreign FOREIGN KEY (parent) REFERENCES public.directus_revisions(id);


--
-- Name: directus_revisions directus_revisions_version_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_revisions
    ADD CONSTRAINT directus_revisions_version_foreign FOREIGN KEY (version) REFERENCES public.directus_versions(id) ON DELETE CASCADE;


--
-- Name: directus_roles directus_roles_parent_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_roles
    ADD CONSTRAINT directus_roles_parent_foreign FOREIGN KEY (parent) REFERENCES public.directus_roles(id);


--
-- Name: directus_sessions directus_sessions_share_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_sessions
    ADD CONSTRAINT directus_sessions_share_foreign FOREIGN KEY (share) REFERENCES public.directus_shares(id) ON DELETE CASCADE;


--
-- Name: directus_sessions directus_sessions_user_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_sessions
    ADD CONSTRAINT directus_sessions_user_foreign FOREIGN KEY ("user") REFERENCES public.directus_users(id) ON DELETE CASCADE;


--
-- Name: directus_settings directus_settings_project_logo_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_project_logo_foreign FOREIGN KEY (project_logo) REFERENCES public.directus_files(id);


--
-- Name: directus_settings directus_settings_public_background_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_public_background_foreign FOREIGN KEY (public_background) REFERENCES public.directus_files(id);


--
-- Name: directus_settings directus_settings_public_favicon_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_public_favicon_foreign FOREIGN KEY (public_favicon) REFERENCES public.directus_files(id);


--
-- Name: directus_settings directus_settings_public_foreground_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_public_foreground_foreign FOREIGN KEY (public_foreground) REFERENCES public.directus_files(id);


--
-- Name: directus_settings directus_settings_public_registration_role_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_public_registration_role_foreign FOREIGN KEY (public_registration_role) REFERENCES public.directus_roles(id) ON DELETE SET NULL;


--
-- Name: directus_settings directus_settings_storage_default_folder_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_settings
    ADD CONSTRAINT directus_settings_storage_default_folder_foreign FOREIGN KEY (storage_default_folder) REFERENCES public.directus_folders(id) ON DELETE SET NULL;


--
-- Name: directus_shares directus_shares_collection_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_shares
    ADD CONSTRAINT directus_shares_collection_foreign FOREIGN KEY (collection) REFERENCES public.directus_collections(collection) ON DELETE CASCADE;


--
-- Name: directus_shares directus_shares_role_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_shares
    ADD CONSTRAINT directus_shares_role_foreign FOREIGN KEY (role) REFERENCES public.directus_roles(id) ON DELETE CASCADE;


--
-- Name: directus_shares directus_shares_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_shares
    ADD CONSTRAINT directus_shares_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_users directus_users_role_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_users
    ADD CONSTRAINT directus_users_role_foreign FOREIGN KEY (role) REFERENCES public.directus_roles(id) ON DELETE SET NULL;


--
-- Name: directus_versions directus_versions_collection_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_versions
    ADD CONSTRAINT directus_versions_collection_foreign FOREIGN KEY (collection) REFERENCES public.directus_collections(collection) ON DELETE CASCADE;


--
-- Name: directus_versions directus_versions_user_created_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_versions
    ADD CONSTRAINT directus_versions_user_created_foreign FOREIGN KEY (user_created) REFERENCES public.directus_users(id) ON DELETE SET NULL;


--
-- Name: directus_versions directus_versions_user_updated_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_versions
    ADD CONSTRAINT directus_versions_user_updated_foreign FOREIGN KEY (user_updated) REFERENCES public.directus_users(id);


--
-- Name: directus_webhooks directus_webhooks_migrated_flow_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.directus_webhooks
    ADD CONSTRAINT directus_webhooks_migrated_flow_foreign FOREIGN KEY (migrated_flow) REFERENCES public.directus_flows(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--

\unrestrict hUyaB1mjPapqaYZYhdIp8jALoHct8HAk1UbaM4BFL2cuybqYW5yMtB2pJBTi5XE

