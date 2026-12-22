-- Redefine the follower proof advance with unambiguous names: the full schema's
-- chat_recovery_chat_deletion_fences has a chat_id column, which clashed with the
-- chat_id parameter. Body is otherwise unchanged from 0055.

SET LOCAL search_path TO pg_catalog;

CREATE OR REPLACE FUNCTION public.openmates_advance_follower_pending_proof(
    chat_id uuid, actor_hash text, previous_version integer, next_version integer, follower jsonb
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog SET TimeZone = 'UTC'
AS $proof$
#variable_conflict use_variable
DECLARE
    proof public.chat_routing_proofs%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
    message public.messages%ROWTYPE;
BEGIN
    IF (follower ->> 'committed_messages_v')::integer IS DISTINCT FROM previous_version
       OR ((follower ->> 'expected_messages_v')::integer + 1) IS DISTINCT FROM previous_version
       OR EXISTS (SELECT 1 FROM public.chat_recovery_account_fences AS fence WHERE fence.id = actor_hash)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = chat_id)
       OR NOT EXISTS (SELECT 1 FROM public.chat_recovery_protocol_state AS state
                      WHERE state.id = 'chat-recovery' AND state.protocol_epoch = 1 AND state.sends_paused = false) THEN
        RETURN;
    END IF;
    SELECT * INTO proof FROM public.chat_routing_proofs AS current_proof
    WHERE current_proof.chat_id = openmates_advance_follower_pending_proof.chat_id FOR UPDATE;
    IF NOT FOUND OR proof.hashed_user_id IS DISTINCT FROM actor_hash
       OR proof.preflight_id::text IS NOT DISTINCT FROM (follower ->> 'preflight_id')
       OR (proof.messages_v IS DISTINCT FROM previous_version
           AND proof.messages_v IS DISTINCT FROM (follower ->> 'expected_messages_v')::integer) THEN
        RETURN;
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights AS row WHERE row.id = proof.preflight_id;
    IF NOT FOUND OR preflight.state IS DISTINCT FROM 'ENQUEUED' OR preflight.hashed_user_id IS DISTINCT FROM actor_hash
       OR preflight.chat_id IS DISTINCT FROM chat_id OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.expires_at <= clock_timestamp() OR preflight.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR preflight.routing_message_digest IS DISTINCT FROM proof.message_digest THEN RETURN; END IF;
    SELECT * INTO outbox FROM public.chat_inference_outbox AS row WHERE row.id = preflight.outbox_id;
    IF NOT FOUND OR outbox.preflight_id IS DISTINCT FROM preflight.id OR outbox.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR outbox.hashed_user_id IS DISTINCT FROM actor_hash OR outbox.chat_id IS DISTINCT FROM chat_id
       OR outbox.turn_id IS DISTINCT FROM preflight.turn_id OR coalesce(outbox.state, '') NOT IN ('PENDING','DISPATCHED') THEN RETURN; END IF;
    SELECT * INTO message FROM public.messages AS row
    WHERE row.chat_id = openmates_advance_follower_pending_proof.chat_id::text
      AND row.client_message_id = preflight.user_message_id;
    IF NOT FOUND OR message.hashed_user_id IS DISTINCT FROM actor_hash OR message.role IS DISTINCT FROM 'user'
       OR public.openmates_routing_message_digest(message) IS DISTINCT FROM proof.message_digest THEN RETURN; END IF;
    UPDATE public.chat_routing_proofs AS current_proof SET messages_v = next_version
    WHERE current_proof.chat_id = openmates_advance_follower_pending_proof.chat_id
      AND current_proof.preflight_id = proof.preflight_id AND current_proof.messages_v = proof.messages_v;
END;
$proof$;
REVOKE ALL ON FUNCTION public.openmates_advance_follower_pending_proof(uuid,text,integer,integer,jsonb) FROM PUBLIC;
