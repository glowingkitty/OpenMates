-- Let the personal chat draft writer advance the chat sync change log, and bind
-- it and the reminder writers to the account whose row they are saving.
--
-- A trigger on public.chats records every new chat in the sync clocks and the
-- change log with the rights of the writing role. The draft writer had rights on
-- its own tables only, so each new draft failed inside the trigger and a call
-- in a conversation without a chat could not start.
-- SELECT on the clock is what ON CONFLICT and RETURNING need; the change log
-- stays insert-only. The tables exist where the sync feed is installed.
--
-- The guard refuses a clock or change entry unless this same transaction saved a
-- chat (or reminder) of exactly that account. It reads the stored row, never a
-- value the caller declares, and runs as its owner so the roles need no further
-- rights. Which account is signed in is not known here: the API derives it from
-- the verified session.
SET LOCAL search_path TO pg_catalog;

CREATE FUNCTION public.openmates_guard_sync_entry_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $guard$
DECLARE
    -- xmin holds the 32-bit form of the transaction that wrote the row version.
    this_transaction bigint := txid_current() % 4294967296;
    owned boolean;
BEGIN
    IF TG_ARGV[0] = 'reminders' THEN
        owned := EXISTS (
            SELECT 1 FROM public.reminders AS saved
            WHERE 'user:' || saved.hashed_user_id = NEW.scope
              AND saved.xmin::text::bigint = this_transaction);
        IF TG_TABLE_NAME = 'chat_sync_changes' THEN
            owned := owned AND NEW.chat_id IS NULL AND NEW.hashed_chat_id IS NULL;
        END IF;
    ELSIF TG_TABLE_NAME = 'chat_sync_changes' THEN
        owned := EXISTS (
            SELECT 1 FROM public.chats AS saved
            WHERE saved.id = NEW.chat_id::uuid
              AND 'personal:' || saved.hashed_user_id = NEW.scope
              AND nullif(saved.hashed_team_id, '') IS NULL
              AND NEW.hashed_chat_id = encode(sha256(convert_to(saved.id::text, 'UTF8')), 'hex')
              AND saved.xmin::text::bigint = this_transaction);
    ELSE
        -- The last conditions repeat chats_owner_main_hot_recency_idx, so this
        -- reads one account's chats and not the whole table.
        owned := EXISTS (
            SELECT 1 FROM public.chats AS saved
            WHERE saved.hashed_user_id = substring(NEW.scope FROM 10)
              AND NEW.scope LIKE 'personal:%'
              AND nullif(saved.hashed_team_id, '') IS NULL
              AND saved.xmin::text::bigint = this_transaction
              AND saved.parent_id IS NULL
              AND coalesce(saved.is_sub_chat, false) = false
              AND (saved.storage_state IS NULL OR saved.storage_state::text = 'hot'));
    END IF;
    -- An empty or malformed account never counts as owned.
    IF owned IS NOT TRUE OR NEW.scope !~ '^(personal|user):[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'sync entry does not belong to the account being saved'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION public.openmates_guard_sync_entry_account() FROM PUBLIC;

DO $openmates_account_bound_sync_writers$
DECLARE
    target text;
    -- Service logins inherit the role, so membership is checked, not the name.
    -- The table owner is a superuser member of everything and is left alone.
    condition constant text := $when$NOT current_setting('is_superuser')::boolean AND (%s)$when$;
    member constant text := $when$pg_has_role(current_user, to_regrole('%s')::oid, 'USAGE')$when$;
    reminder_members text;
BEGIN
    IF to_regclass('public.chat_sync_clocks') IS NULL
       OR to_regclass('public.chat_sync_changes') IS NULL THEN
        RETURN;
    END IF;
    SELECT string_agg(format(member, role_name), ' OR ') INTO reminder_members
      FROM unnest(ARRAY['om_data_reminders_create', 'om_data_reminders_owner_write',
                        'om_data_reminders_system_write']) AS role_name;
    FOREACH target IN ARRAY ARRAY['chat_sync_clocks', 'chat_sync_changes'] LOOP
        EXECUTE format('CREATE TRIGGER openmates_draft_account_guard BEFORE INSERT OR UPDATE ON public.%I '
            'FOR EACH ROW WHEN (%s) EXECUTE FUNCTION public.openmates_guard_sync_entry_account(''chats'')',
            target, format(condition, format(member, 'om_data_personal_chat_draft')));
        EXECUTE format('CREATE TRIGGER openmates_reminder_account_guard BEFORE INSERT OR UPDATE ON public.%I '
            'FOR EACH ROW WHEN (%s) EXECUTE FUNCTION public.openmates_guard_sync_entry_account(''reminders'')',
            target, format(condition, reminder_members));
    END LOOP;
    GRANT SELECT (scope, revision), INSERT (scope, revision), UPDATE (revision)
        ON public.chat_sync_clocks TO om_data_personal_chat_draft;
    GRANT INSERT (scope, revision, chat_id, hashed_chat_id, kinds)
        ON public.chat_sync_changes TO om_data_personal_chat_draft;
END;
$openmates_account_bound_sync_writers$;
