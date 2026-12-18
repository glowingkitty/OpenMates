SET LOCAL search_path TO pg_catalog;

-- Deleting a chat fires chats_unlink_work_trigger (unlink_work_on_chat_deletion,
-- backend/core/directus/setup/migrate_user_task_indexes.sql). The trigger runs
-- with the caller's rights, so the items writer needs exactly what it touches:
-- it unlinks the chat from user_tasks and user_plans and removes the chat's
-- task/plan execution contexts and chat key wrappers. Directus ran it as the
-- table owner; these grants keep a gateway chat delete equivalent and no wider.
DO $openmates_items_writer_chat_delete$
BEGIN
    IF to_regclass('public.user_tasks') IS NOT NULL THEN
        GRANT UPDATE (primary_chat_id, hashed_primary_chat_id, status, queue_state,
                      ai_execution_state, version, updated_at)
            ON public.user_tasks TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_plans') IS NOT NULL THEN
        GRANT UPDATE (primary_chat_id, hashed_primary_chat_id, status, continuation_state,
                      version, updated_at)
            ON public.user_plans TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_task_execution_contexts') IS NOT NULL THEN
        GRANT DELETE ON public.user_task_execution_contexts TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_plan_execution_contexts') IS NOT NULL THEN
        GRANT DELETE ON public.user_plan_execution_contexts TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_task_key_wrappers') IS NOT NULL THEN
        GRANT DELETE ON public.user_task_key_wrappers TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_plan_key_wrappers') IS NOT NULL THEN
        GRANT DELETE ON public.user_plan_key_wrappers TO om_data_items_write;
    END IF;
END;
$openmates_items_writer_chat_delete$;
