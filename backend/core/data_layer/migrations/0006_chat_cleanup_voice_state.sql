GRANT SELECT (attempt_id, call_id), UPDATE (call_id)
    ON public.chat_call_cleanup_candidates TO om_data_chat_cleanup_disqualify;
