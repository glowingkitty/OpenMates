-- A device that was offline reads which messages its account deleted.
-- The chat sync reader may already see the entry ids; it now also reads what the
-- entry says: the owner hash, the chat, the hash of the message id and the time.
-- Read only. No table, row or writer changes, so older releases are unaffected.
GRANT SELECT (id, hashed_user_id, hashed_team_id, chat_id, scope, hashed_message_id, fenced_at)
    ON public.chat_recovery_chat_deletion_fences TO om_data_chat_sync_read;
