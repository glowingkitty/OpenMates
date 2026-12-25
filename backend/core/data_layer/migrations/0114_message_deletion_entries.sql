-- Deleting a second message of a chat, or the chat after a message, works again.
--
-- One table holds deleted chats and deleted messages, but its unique index
-- allowed a single row per owner and chat. After the first deleted message every
-- further deletion in that chat was refused, also that of the chat itself.
-- Now one row per owner and chat counts for deleted chats only, whatever id or
-- older form a writer uses, and deleted messages are unique per owner, chat and
-- message. Every stored row already satisfies both rules. The first index keeps
-- its name, because older releases check for it.
--
-- The same statements are in migrate_chat_recovery_unique_indexes.sql and
-- migrate_chat_sync_feed.sql, for servers whose schema the setup program keeps.
DO $openmates_deletion_entries$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index
                    WHERE indexrelid = to_regclass('public.chat_recovery_chat_deletion_owner_chat_uq')
                      AND indisunique AND indpred IS NOT NULL) THEN
        DROP INDEX IF EXISTS public.chat_recovery_chat_deletion_owner_chat_uq;
        CREATE UNIQUE INDEX chat_recovery_chat_deletion_owner_chat_uq
            ON public.chat_recovery_chat_deletion_fences (hashed_user_id, chat_id)
            WHERE scope IS DISTINCT FROM 'message';
    END IF;
END;
$openmates_deletion_entries$;
CREATE UNIQUE INDEX IF NOT EXISTS chat_recovery_message_deletion_owner_message_uq
    ON public.chat_recovery_chat_deletion_fences (hashed_user_id, chat_id, hashed_message_id)
    WHERE scope = 'message';

-- Other devices were told that the chat was deleted when only a message was.
CREATE OR REPLACE FUNCTION public.chat_sync_deletion_fence_changed()
RETURNS trigger AS $$
BEGIN
    -- A deleted message changes the messages (2); only a deleted chat is 32.
    PERFORM chat_sync_record(chat_sync_scope(NEW.hashed_user_id, NEW.hashed_team_id), NEW.chat_id::text, NULL,
        CASE WHEN NEW.scope = 'message' THEN 2 ELSE 32 END);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
