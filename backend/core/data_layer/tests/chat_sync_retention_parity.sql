-- Run against an isolated schema with the chat sync setup and 0038 applied.
BEGIN;

INSERT INTO public.chat_sync_changes (scope, revision, kinds, created_at)
SELECT 'retention-parity', revision, 1, now() - interval '31 days'
FROM generate_series(1, 5002) AS revision;
INSERT INTO public.chat_sync_changes (scope, revision, kinds, created_at)
VALUES ('retention-parity', 5003, 1, now() - interval '30 days'),
       ('retention-parity', 5004, 1, now() - interval '29 days');

SET ROLE om_data_chat_sync_retention;
DO $test$
BEGIN
    ASSERT NOT has_table_privilege('public.chat_sync_changes', 'SELECT, DELETE');
    ASSERT NOT has_table_privilege('public.openmates_chat_sync_retention', 'SELECT, UPDATE');
    ASSERT NOT has_function_privilege(
        'public.openmates_prune_chat_sync_changes(boolean)', 'EXECUTE');
    ASSERT public.openmates_run_rust_chat_sync_retention() = 0;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
    ASSERT public.openmates_prune_chat_sync_changes(false) = 5000;
    ASSERT public.openmates_prune_chat_sync_changes(false) = 0;
END;
$test$;
UPDATE public.openmates_chat_sync_retention SET use_rust = true;

SET ROLE om_data_chat_sync_retention;
DO $test$
BEGIN
    ASSERT public.openmates_run_rust_chat_sync_retention() = 0;
END;
$test$;
RESET ROLE;
UPDATE public.openmates_chat_sync_retention SET last_batch = now() - interval '1 hour';

DO $test$
BEGIN
    ASSERT public.openmates_prune_chat_sync_changes(false) = 0;
END;
$test$;
SET ROLE om_data_chat_sync_retention;
DO $test$
BEGIN
    ASSERT public.openmates_run_rust_chat_sync_retention() = 2;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
    ASSERT (SELECT array_agg(revision ORDER BY revision) FROM public.chat_sync_changes
            WHERE scope = 'retention-parity') = ARRAY[5003, 5004]::bigint[];
END;
$test$;

UPDATE public.openmates_chat_sync_retention
SET use_rust = false, last_batch = now() - interval '1 hour';
UPDATE public.chat_sync_changes SET created_at = now() - interval '31 days'
WHERE scope = 'retention-parity' AND revision = 5003;
DO $test$
BEGIN
    ASSERT public.openmates_run_rust_chat_sync_retention() = 0;
    ASSERT public.openmates_prune_chat_sync_changes(false) = 1;
    ASSERT (SELECT array_agg(revision) FROM public.chat_sync_changes
            WHERE scope = 'retention-parity') = ARRAY[5004]::bigint[];
END;
$test$;

ROLLBACK;
