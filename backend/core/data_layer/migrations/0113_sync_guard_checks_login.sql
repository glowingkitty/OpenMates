-- Apply the account guard of 0112 to the service login, not to the function owner.
--
-- Many writers save through SECURITY DEFINER functions. Inside those,
-- current_user is the database owner, a superuser that counts as a member of
-- every role, while is_superuser still describes the login. 0112 therefore took
-- those writers for the draft and reminder writers and refused their entries.
-- session_user is always the service login, also inside such a function.
SET LOCAL search_path TO pg_catalog;

DO $openmates_sync_guard_checks_login$
DECLARE
    target text;
    condition constant text := $when$NOT current_setting('is_superuser')::boolean AND (%s)$when$;
    member constant text := $when$pg_has_role(session_user, to_regrole('%s')::oid, 'USAGE')$when$;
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
        EXECUTE format('DROP TRIGGER openmates_draft_account_guard ON public.%I', target);
        EXECUTE format('DROP TRIGGER openmates_reminder_account_guard ON public.%I', target);
        EXECUTE format('CREATE TRIGGER openmates_draft_account_guard BEFORE INSERT OR UPDATE ON public.%I '
            'FOR EACH ROW WHEN (%s) EXECUTE FUNCTION public.openmates_guard_sync_entry_account(''chats'')',
            target, format(condition, format(member, 'om_data_personal_chat_draft')));
        EXECUTE format('CREATE TRIGGER openmates_reminder_account_guard BEFORE INSERT OR UPDATE ON public.%I '
            'FOR EACH ROW WHEN (%s) EXECUTE FUNCTION public.openmates_guard_sync_entry_account(''reminders'')',
            target, format(condition, reminder_members));
    END LOOP;
END;
$openmates_sync_guard_checks_login$;
