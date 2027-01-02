SET LOCAL search_path TO pg_catalog;

-- Operation and billing reservations of the sub-chat orchestration extension,
-- ported with the same validation order, locking order, refusal codes and
-- response JSON. Uses the helpers and workload role created in 0068.
CREATE FUNCTION public.openmates_sco_operation_json(rsv public.sub_chat_orchestration_operations, idempotent boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object('operation_id', rsv.operation_id, 'charge_id', rsv.charge_id,
        'orchestration_id', rsv.orchestration_id, 'quoted_credits', rsv.quoted_credits,
        'actual_credits', rsv.actual_credits, 'state', rsv.state, 'idempotent', idempotent)
$f$;

CREATE FUNCTION public.openmates_sco_reserve_operation(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    body jsonb; operation_id text; charge text; orchestration uuid; owner_hash text; root_chat uuid;
    actual_chat uuid; depth integer; app text; skill text; phase text; quoted integer;
    root public.sub_chat_orchestrations%ROWTYPE;
    existing public.sub_chat_orchestration_operations%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    created public.sub_chat_orchestration_operations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'operation_id', 'charge_id',
        'orchestration_id', 'hashed_user_id', 'root_chat_id', 'actual_chat_id', 'depth', 'app_id', 'skill_id',
        'phase', 'quoted_credits']);
    operation_id := public.openmates_sco_str(body -> 'operation_id', 'invalid_operation_id', 255);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    root_chat := public.openmates_sco_uuid(body -> 'root_chat_id', 'invalid_root_chat_id');
    actual_chat := public.openmates_sco_uuid(body -> 'actual_chat_id', 'invalid_actual_chat_id');
    depth := public.openmates_sco_int(body -> 'depth', 'invalid_depth');
    app := public.openmates_sco_str(body -> 'app_id', 'invalid_app_id', 100);
    skill := public.openmates_sco_str(body -> 'skill_id', 'invalid_skill_id', 100);
    phase := public.openmates_sco_str(body -> 'phase', 'invalid_phase', 64);
    quoted := public.openmates_sco_int(body -> 'quoted_credits', 'invalid_quoted_credits');
    IF quoted <= 0 OR depth > 2 THEN PERFORM public.openmates_sco_fail(400, 'invalid_operation_reservation'); END IF;
    SELECT * INTO existing FROM public.sub_chat_orchestration_operations AS entry
     WHERE entry.operation_id = operation_id FOR UPDATE;
    IF FOUND THEN
        IF existing.charge_id <> charge OR existing.orchestration_id <> orchestration
           OR existing.root_chat_id <> root_chat OR existing.actual_chat_id <> actual_chat
           OR existing.depth <> depth OR existing.app_id <> app OR existing.skill_id <> skill
           OR existing.phase <> phase OR existing.quoted_credits <> quoted THEN
            PERFORM public.openmates_sco_fail(409, 'operation_identity_mismatch');
        END IF;
        RETURN public.openmates_sco_operation_json(existing, true);
    END IF;
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    IF root.status <> 'active' OR root.expires_at <= now() THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_not_active');
    END IF;
    IF root.root_chat_id <> root_chat THEN PERFORM public.openmates_sco_fail(409, 'root_identity_mismatch'); END IF;
    IF depth = 0 AND actual_chat <> root_chat THEN
        PERFORM public.openmates_sco_fail(409, 'operation_chat_identity_mismatch');
    END IF;
    IF depth > 0 THEN
        SELECT * INTO child FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration AND entry.child_chat_id = actual_chat AND entry.depth = depth;
        IF NOT FOUND OR child.state NOT IN ('dispatched', 'running') THEN
            PERFORM public.openmates_sco_fail(409, 'operation_child_not_authorized');
        END IF;
    END IF;
    IF root.spent_credits::bigint + root.reserved_credits + quoted > root.credit_limit THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_credit_limit_exceeded');
    END IF;
    INSERT INTO public.sub_chat_orchestration_operations (
        id, operation_id, charge_id, orchestration_id, root_chat_id, actual_chat_id, depth, app_id, skill_id,
        phase, quoted_credits, actual_credits, state, created_at, updated_at, settled_at
    ) VALUES (
        gen_random_uuid(), operation_id, charge, orchestration, root_chat, actual_chat, depth, app, skill,
        phase, quoted, NULL, 'reserved', now(), now(), NULL
    ) RETURNING * INTO created;
    UPDATE public.sub_chat_orchestrations AS entry
       SET reserved_credits = root.reserved_credits + quoted, version = root.version + 1, updated_at = now()
     WHERE entry.id = root.id;
    RETURN public.openmates_sco_operation_json(created, false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_checkpoint_ai_operation(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    body jsonb; operation_id text; charge text; orchestration uuid; owner_hash text; actual_chat uuid; actual integer;
    root public.sub_chat_orchestrations%ROWTYPE;
    operation public.sub_chat_orchestration_operations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'operation_id', 'charge_id',
        'orchestration_id', 'hashed_user_id', 'actual_chat_id', 'actual_credits']);
    operation_id := public.openmates_sco_str(body -> 'operation_id', 'invalid_operation_id', 255);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    actual_chat := public.openmates_sco_uuid(body -> 'actual_chat_id', 'invalid_actual_chat_id');
    actual := public.openmates_sco_int(body -> 'actual_credits', 'invalid_actual_credits');
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO operation FROM public.sub_chat_orchestration_operations AS entry
     WHERE entry.operation_id = operation_id FOR UPDATE;
    IF NOT FOUND OR operation.orchestration_id <> orchestration THEN
        PERFORM public.openmates_sco_fail(404, 'operation_not_found');
    END IF;
    IF operation.charge_id <> charge OR operation.actual_chat_id <> actual_chat
       OR operation.app_id <> 'ai' OR operation.skill_id <> 'ask' THEN
        PERFORM public.openmates_sco_fail(409, 'operation_identity_mismatch');
    END IF;
    IF operation.state <> 'reserved' THEN PERFORM public.openmates_sco_fail(409, 'operation_not_reserved'); END IF;
    IF operation.actual_credits IS NOT NULL THEN
        IF operation.actual_credits <> actual THEN
            PERFORM public.openmates_sco_fail(409, 'operation_checkpoint_mismatch');
        END IF;
        RETURN public.openmates_sco_operation_json(operation, true);
    END IF;
    IF root.status <> 'active' OR root.expires_at <= now() THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_not_active');
    END IF;
    IF actual > operation.quoted_credits THEN
        PERFORM public.openmates_sco_fail(409, 'operation_actual_exceeds_quote');
    END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET reserved_credits = root.reserved_credits - operation.quoted_credits + actual,
           version = root.version + 1, updated_at = now()
     WHERE entry.id = root.id;
    UPDATE public.sub_chat_orchestration_operations AS entry
       SET actual_credits = actual, updated_at = now() WHERE entry.id = operation.id
     RETURNING * INTO operation;
    RETURN public.openmates_sco_operation_json(operation, false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_fail_operation(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    body jsonb; operation_id text; orchestration uuid; owner_hash text;
    root public.sub_chat_orchestrations%ROWTYPE;
    operation public.sub_chat_orchestration_operations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'operation_id', 'orchestration_id', 'hashed_user_id']);
    operation_id := public.openmates_sco_str(body -> 'operation_id', 'invalid_operation_id', 255);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO operation FROM public.sub_chat_orchestration_operations AS entry
     WHERE entry.operation_id = operation_id FOR UPDATE;
    IF NOT FOUND OR operation.orchestration_id <> orchestration THEN
        PERFORM public.openmates_sco_fail(404, 'operation_not_found');
    END IF;
    IF operation.state = 'failed' THEN RETURN public.openmates_sco_operation_json(operation, true); END IF;
    IF operation.state <> 'reserved' THEN PERFORM public.openmates_sco_fail(409, 'operation_not_reserved'); END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET reserved_credits = greatest(root.reserved_credits - coalesce(operation.actual_credits, operation.quoted_credits), 0),
           version = root.version + 1, updated_at = now()
     WHERE entry.id = root.id;
    UPDATE public.sub_chat_orchestration_operations AS entry
       SET state = 'failed', actual_credits = 0, updated_at = now(), settled_at = now()
     WHERE entry.id = operation.id RETURNING * INTO operation;
    RETURN public.openmates_sco_operation_json(operation, false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_cleanup_expired_reservations(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE expired_ids uuid[]; expired integer;
BEGIN
    PERFORM public.openmates_sco_body(input, ARRAY['protocol_version']);
    expired_ids := ARRAY(SELECT entry.id FROM public.sub_chat_orchestrations AS entry
                          WHERE entry.status = 'active' AND entry.expires_at <= now());
    UPDATE public.sub_chat_orchestration_operations AS entry
       SET state = 'failed', actual_credits = 0, updated_at = now(), settled_at = now()
     WHERE entry.orchestration_id = ANY (expired_ids) AND entry.state = 'reserved';
    UPDATE public.sub_chat_orchestrations AS entry
       SET status = 'expired', terminal_at = now(), updated_at = now(), version = entry.version + 1,
           reserved_credits = 0
     WHERE entry.id = ANY (expired_ids);
    GET DIAGNOSTICS expired = ROW_COUNT;
    RETURN jsonb_build_object('expired_roots', expired);
END;
$f$;

CREATE FUNCTION public.openmates_sco_budget_exceeded(max_quotable bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RAISE EXCEPTION 'reservation_budget_exceeded' USING ERRCODE = 'OM402', DETAIL = greatest(0, max_quotable)::text;
END;
$f$;

CREATE FUNCTION public.openmates_sco_locked_team_account(team_hash text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE account record; seen integer := 0; balance integer;
BEGIN
    FOR account IN SELECT * FROM public.team_credit_accounts AS entry
                    WHERE entry.hashed_team_id = team_hash FOR UPDATE LIMIT 2 LOOP
        seen := seen + 1;
        IF seen = 1 THEN balance := account.balance_credits; END IF;
    END LOOP;
    IF seen = 0 THEN PERFORM public.openmates_sco_fail(404, 'team_credit_account_not_found'); END IF;
    IF seen > 1 THEN PERFORM public.openmates_sco_fail(409, 'duplicate_team_credit_accounts'); END IF;
    RETURN balance;
END;
$f$;

CREATE FUNCTION public.openmates_sco_check_reservation(
    rsv public.billing_reservations, charge text, kind text, subject text, actor text, app text, skill text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF rsv.charge_id <> charge OR rsv.subject_kind <> kind OR rsv.subject_hash <> subject
       OR (actor IS NOT NULL AND rsv.actor_user_hash IS DISTINCT FROM actor)
       OR (app IS NOT NULL AND rsv.app_id <> app) OR (skill IS NOT NULL AND rsv.skill_id <> skill) THEN
        PERFORM public.openmates_sco_fail(409, 'reservation_identity_mismatch');
    END IF;
END;
$f$;

CREATE FUNCTION public.openmates_sco_held_credits(kind text, subject text, except_charge text) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT coalesce(sum(entry.quoted_credits) FILTER (WHERE entry.charge_id <> except_charge), 0)::bigint
      FROM public.billing_reservations AS entry
     WHERE entry.subject_kind = kind AND entry.subject_hash = subject AND entry.state = 'reserved'
$f$;

CREATE FUNCTION public.openmates_sco_reserve_personal_credits(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; charge text; account uuid; owner_hash text; app text; skill text; quoted integer;
    expected text; current_credits integer; raw numeric; balance text; other_held bigint; max_quotable bigint;
    existing public.billing_reservations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'charge_id', 'user_id', 'hashed_user_id',
        'app_id', 'skill_id', 'quoted_credits', 'expected_encrypted_balance', 'current_credits']);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    account := public.openmates_sco_uuid(body -> 'user_id', 'invalid_user_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    IF public.openmates_sco_token_hash(account::text) <> owner_hash THEN
        PERFORM public.openmates_sco_fail(409, 'reservation_owner_mismatch');
    END IF;
    app := public.openmates_sco_str(body -> 'app_id', 'invalid_app_id', 100);
    skill := public.openmates_sco_str(body -> 'skill_id', 'invalid_skill_id', 100);
    quoted := public.openmates_sco_int(body -> 'quoted_credits', 'invalid_quoted_credits');
    IF quoted <= 0 THEN PERFORM public.openmates_sco_fail(400, 'invalid_quoted_credits'); END IF;
    expected := public.openmates_sco_str(body -> 'expected_encrypted_balance', 'invalid_expected_balance', 16384);
    IF jsonb_typeof(body -> 'current_credits') IS DISTINCT FROM 'number' THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_current_credits');
    END IF;
    raw := (body ->> 'current_credits')::numeric;
    IF raw <> trunc(raw) OR raw < -500 OR raw > 2147483647 THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_current_credits');
    END IF;
    current_credits := raw::integer;
    PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || owner_hash, 0));
    SELECT users.encrypted_credit_balance INTO balance FROM public.directus_users AS users
     WHERE users.id = account FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(404, 'billing_user_not_found'); END IF;
    SELECT * INTO existing FROM public.billing_reservations AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF FOUND THEN
        PERFORM public.openmates_sco_check_reservation(existing, charge, 'personal', owner_hash, owner_hash, app, skill);
        IF existing.state <> 'reserved' THEN PERFORM public.openmates_sco_fail(409, 'reservation_not_active'); END IF;
        IF existing.review_requested_at IS NOT NULL THEN PERFORM public.openmates_sco_fail(409, 'reservation_under_review'); END IF;
        IF quoted <= existing.quoted_credits THEN
            UPDATE public.billing_reservations AS entry
               SET last_seen_at = now(), review_after_at = now() + interval '24 hours', updated_at = now()
             WHERE entry.id = existing.id;
            RETURN jsonb_build_object('state', 'reserved', 'charge_id', charge,
                'quoted_credits', existing.quoted_credits, 'idempotent', true, 'created', false);
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.billing_charge_identities AS entry WHERE entry.charge_id = charge) THEN
        PERFORM public.openmates_sco_fail(409, 'charge_already_committed');
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.billing_settlement_outbox AS pending
         WHERE pending.hashed_user_id = owner_hash AND pending.state IN ('pending', 'retry_scheduled', 'manual_review')
           AND NOT EXISTS (SELECT 1 FROM public.billing_reservations AS held
                            WHERE held.subject_kind = 'personal' AND held.subject_hash = owner_hash
                              AND held.state = 'reserved' AND held.charge_id = pending.charge_id)
           AND NOT EXISTS (SELECT 1 FROM public.billing_charge_identities AS committed
                            WHERE committed.hashed_user_id = owner_hash AND committed.charge_id = pending.charge_id)
    ) THEN
        PERFORM public.openmates_sco_budget_exceeded(0);
    END IF;
    IF balance IS DISTINCT FROM expected THEN PERFORM public.openmates_sco_fail(409, 'stale_credit_balance'); END IF;
    other_held := public.openmates_sco_held_credits('personal', owner_hash, charge);
    max_quotable := CASE WHEN current_credits <= -500 THEN 0 ELSE greatest(0, current_credits + 500 - other_held) END;
    IF quoted > max_quotable THEN PERFORM public.openmates_sco_budget_exceeded(max_quotable); END IF;
    IF existing.id IS NOT NULL THEN
        UPDATE public.billing_reservations AS entry
           SET quoted_credits = quoted, last_seen_at = now(), review_after_at = now() + interval '24 hours',
               updated_at = now()
         WHERE entry.id = existing.id;
    ELSE
        INSERT INTO public.billing_reservations (
            id, charge_id, subject_kind, subject_hash, actor_user_hash, app_id, skill_id, quoted_credits,
            actual_credits, state, release_reason, created_at, updated_at, last_seen_at, review_after_at,
            review_requested_at, settled_at
        ) VALUES (
            gen_random_uuid(), charge, 'personal', owner_hash, owner_hash, app, skill, quoted,
            NULL, 'reserved', NULL, now(), now(), now(), now() + interval '24 hours', NULL, NULL
        );
    END IF;
    RETURN jsonb_build_object('state', 'reserved', 'charge_id', charge, 'quoted_credits', quoted,
                              'idempotent', false, 'created', existing.id IS NULL);
END;
$f$;

CREATE FUNCTION public.openmates_sco_reserve_team_credits(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; charge text; team_hash text; actor text; app text; skill text; quoted integer;
    balance integer; other_held bigint; max_quotable bigint;
    existing public.billing_reservations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'charge_id', 'hashed_team_id',
        'actor_user_hash', 'app_id', 'skill_id', 'quoted_credits']);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    team_hash := public.openmates_sco_str(body -> 'hashed_team_id', 'invalid_team', 128);
    actor := public.openmates_sco_str(body -> 'actor_user_hash', 'invalid_actor', 128);
    app := public.openmates_sco_str(body -> 'app_id', 'invalid_app_id', 100);
    skill := public.openmates_sco_str(body -> 'skill_id', 'invalid_skill_id', 100);
    quoted := public.openmates_sco_int(body -> 'quoted_credits', 'invalid_quoted_credits');
    IF quoted <= 0 THEN PERFORM public.openmates_sco_fail(400, 'invalid_quoted_credits'); END IF;
    balance := public.openmates_sco_locked_team_account(team_hash);
    SELECT * INTO existing FROM public.billing_reservations AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF FOUND THEN
        PERFORM public.openmates_sco_check_reservation(existing, charge, 'team', team_hash, actor, app, skill);
        IF existing.state <> 'reserved' THEN PERFORM public.openmates_sco_fail(409, 'reservation_not_active'); END IF;
        IF existing.review_requested_at IS NOT NULL THEN PERFORM public.openmates_sco_fail(409, 'reservation_under_review'); END IF;
        IF quoted <= existing.quoted_credits THEN
            UPDATE public.billing_reservations AS entry
               SET last_seen_at = now(), review_after_at = now() + interval '24 hours', updated_at = now()
             WHERE entry.id = existing.id;
            RETURN jsonb_build_object('state', 'reserved', 'charge_id', charge,
                'quoted_credits', existing.quoted_credits, 'idempotent', true, 'created', false);
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.team_credit_events AS entry WHERE entry.event_id = charge) THEN
        PERFORM public.openmates_sco_fail(409, 'charge_already_committed');
    END IF;
    other_held := public.openmates_sco_held_credits('team', team_hash, charge);
    max_quotable := greatest(0, balance - other_held);
    IF quoted > max_quotable THEN PERFORM public.openmates_sco_budget_exceeded(max_quotable); END IF;
    IF existing.id IS NOT NULL THEN
        UPDATE public.billing_reservations AS entry
           SET quoted_credits = quoted, last_seen_at = now(), review_after_at = now() + interval '24 hours',
               updated_at = now()
         WHERE entry.id = existing.id;
    ELSE
        INSERT INTO public.billing_reservations (
            id, charge_id, subject_kind, subject_hash, actor_user_hash, app_id, skill_id, quoted_credits,
            actual_credits, state, release_reason, created_at, updated_at, last_seen_at, review_after_at,
            review_requested_at, settled_at
        ) VALUES (
            gen_random_uuid(), charge, 'team', team_hash, actor, app, skill, quoted,
            NULL, 'reserved', NULL, now(), now(), now(), now() + interval '24 hours', NULL, NULL
        );
    END IF;
    RETURN jsonb_build_object('state', 'reserved', 'charge_id', charge, 'quoted_credits', quoted,
                              'idempotent', false, 'created', existing.id IS NULL);
END;
$f$;

CREATE FUNCTION public.openmates_sco_record_billing_reservation_intent(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; charge text; kind text; subject text; actor text; app text; skill text;
    intent text; vault_key text; digest text; receipt integer; dummy integer;
    rsv public.billing_reservations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'charge_id', 'subject_kind', 'subject_hash',
        'actor_user_hash', 'app_id', 'skill_id', 'encrypted_intent', 'intent_vault_key_id', 'intent_digest',
        'receipt_credits']);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    kind := public.openmates_sco_str(body -> 'subject_kind', 'invalid_subject_kind', 16);
    IF kind NOT IN ('personal', 'team') THEN PERFORM public.openmates_sco_fail(400, 'invalid_subject_kind'); END IF;
    subject := public.openmates_sco_str(body -> 'subject_hash', 'invalid_subject', 128);
    actor := public.openmates_sco_str(body -> 'actor_user_hash', 'invalid_actor', 128);
    app := public.openmates_sco_str(body -> 'app_id', 'invalid_app_id', 100);
    skill := public.openmates_sco_str(body -> 'skill_id', 'invalid_skill_id', 100);
    IF app <> 'ai' OR skill <> 'ask' OR charge !~ '^ai-ask:[A-Za-z0-9_-]+:summary$' THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_summary_intent_namespace');
    END IF;
    intent := public.openmates_sco_str(body -> 'encrypted_intent', 'invalid_encrypted_intent', 131072);
    IF intent !~ '^vault:v[1-9][0-9]*:[A-Za-z0-9+/=]+$' THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_encrypted_intent');
    END IF;
    vault_key := public.openmates_sco_str(body -> 'intent_vault_key_id', 'invalid_intent_vault_key', 64);
    digest := public.openmates_sco_str(body -> 'intent_digest', 'invalid_intent_digest', 64);
    receipt := public.openmates_sco_int(body -> 'receipt_credits', 'invalid_receipt_credits');
    IF digest !~ '^[a-f0-9]{64}$' THEN PERFORM public.openmates_sco_fail(400, 'invalid_intent_digest'); END IF;
    IF kind = 'personal' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || subject, 0));
    ELSE
        dummy := public.openmates_sco_locked_team_account(subject);
    END IF;
    SELECT * INTO rsv FROM public.billing_reservations AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(409, 'billing_reservation_required'); END IF;
    PERFORM public.openmates_sco_check_reservation(rsv, charge, kind, subject, actor, app, skill);
    IF coalesce(rsv.intent_digest, '') <> '' OR coalesce(rsv.encrypted_intent, '') <> '' THEN
        IF rsv.intent_digest IS DISTINCT FROM digest OR coalesce(rsv.encrypted_intent, '') = '' THEN
            PERFORM public.openmates_sco_fail(409, 'billing_intent_mismatch');
        END IF;
        RETURN jsonb_build_object('state', 'response_recorded', 'charge_id', charge, 'idempotent', true);
    END IF;
    IF rsv.state <> 'reserved' OR rsv.review_requested_at IS NOT NULL THEN
        PERFORM public.openmates_sco_fail(409, 'reservation_not_active');
    END IF;
    IF receipt > rsv.quoted_credits THEN PERFORM public.openmates_sco_fail(409, 'summary_intent_exceeds_reservation'); END IF;
    UPDATE public.billing_reservations AS entry
       SET encrypted_intent = intent, intent_vault_key_id = vault_key, intent_digest = digest,
           intent_recorded_at = now(), updated_at = now()
     WHERE entry.id = rsv.id;
    RETURN jsonb_build_object('state', 'response_recorded', 'charge_id', charge, 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_release_billing_reservation(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; charge text; kind text; subject text; actor text; reason text; dummy integer;
    rsv public.billing_reservations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'charge_id', 'subject_kind', 'subject_hash',
        'actor_user_hash', 'reason']);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    kind := public.openmates_sco_str(body -> 'subject_kind', 'invalid_subject_kind', 16);
    IF kind NOT IN ('personal', 'team') THEN PERFORM public.openmates_sco_fail(400, 'invalid_subject_kind'); END IF;
    subject := public.openmates_sco_str(body -> 'subject_hash', 'invalid_subject', 128);
    IF body -> 'actor_user_hash' IS NOT NULL AND jsonb_typeof(body -> 'actor_user_hash') <> 'null' THEN
        actor := public.openmates_sco_str(body -> 'actor_user_hash', 'invalid_actor', 128);
    END IF;
    reason := public.openmates_sco_str(body -> 'reason', 'invalid_release_reason', 64);
    IF reason NOT IN ('cancelled_before_dispatch', 'definite_no_cost', 'provider_failed', 'operator_review_cleared') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_release_reason');
    END IF;
    IF kind = 'personal' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || subject, 0));
    ELSE
        dummy := public.openmates_sco_locked_team_account(subject);
    END IF;
    SELECT * INTO rsv FROM public.billing_reservations AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('state', 'absent', 'charge_id', charge, 'idempotent', true);
    END IF;
    PERFORM public.openmates_sco_check_reservation(rsv, charge, kind, subject, actor, NULL, NULL);
    IF rsv.state = 'settled' THEN RETURN jsonb_build_object('state', 'settled', 'charge_id', charge, 'idempotent', true); END IF;
    IF rsv.state = 'released' THEN RETURN jsonb_build_object('state', 'released', 'charge_id', charge, 'idempotent', true); END IF;
    IF coalesce(rsv.encrypted_intent, '') <> ''
       AND (reason <> 'operator_review_cleared' OR rsv.review_requested_at IS NULL) THEN
        PERFORM public.openmates_sco_fail(409, 'billing_response_recorded');
    END IF;
    IF reason = 'operator_review_cleared' AND rsv.review_requested_at IS NULL THEN
        PERFORM public.openmates_sco_fail(409, 'reservation_not_under_review');
    END IF;
    UPDATE public.billing_reservations AS entry
       SET state = 'released', release_reason = reason, updated_at = now(), settled_at = now()
     WHERE entry.id = rsv.id;
    RETURN jsonb_build_object('state', 'released', 'charge_id', charge, 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_reconcile_billing_reservations(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    candidate public.billing_reservations%ROWTYPE;
    rsv public.billing_reservations%ROWTYPE;
    examined integer := 0; settled integer := 0; requested integer := 0; reviews jsonb := '[]'::jsonb;
    actual integer; found_charge boolean; outbox_state text; why text;
BEGIN
    PERFORM public.openmates_sco_body(input, ARRAY['protocol_version']);
    FOR candidate IN SELECT * FROM public.billing_reservations AS entry
                      WHERE entry.state = 'reserved' AND entry.review_requested_at IS NULL
                        AND entry.review_after_at <= now()
                      ORDER BY entry.review_after_at ASC LIMIT 50 LOOP
        examined := examined + 1;
        IF candidate.subject_kind = 'personal' THEN
            PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || candidate.subject_hash, 0));
        END IF;
        SELECT * INTO rsv FROM public.billing_reservations AS entry WHERE entry.id = candidate.id FOR UPDATE;
        IF NOT FOUND OR rsv.state <> 'reserved' OR rsv.review_requested_at IS NOT NULL
           OR rsv.review_after_at > now() THEN
            CONTINUE;
        END IF;
        IF rsv.subject_kind = 'personal' THEN
            SELECT identity.charged_credits, true INTO actual, found_charge
              FROM public.billing_charge_identities AS identity
             WHERE identity.charge_id = rsv.charge_id AND identity.hashed_user_id = rsv.subject_hash LIMIT 1;
        ELSE
            SELECT -event.amount, true INTO actual, found_charge
              FROM public.team_credit_events AS event
             WHERE event.event_id = rsv.charge_id AND event.hashed_team_id = rsv.subject_hash
               AND event.event_type = 'deduction' LIMIT 1;
        END IF;
        IF coalesce(found_charge, false) THEN
            UPDATE public.billing_reservations AS entry
               SET state = 'settled', actual_credits = actual, updated_at = now(), settled_at = now()
             WHERE entry.id = rsv.id;
            settled := settled + 1;
        ELSE
            outbox_state := NULL;
            IF rsv.subject_kind = 'personal' THEN
                SELECT pending.state INTO outbox_state FROM public.billing_settlement_outbox AS pending
                 WHERE pending.charge_id = rsv.charge_id AND pending.hashed_user_id = rsv.subject_hash LIMIT 1;
            END IF;
            UPDATE public.billing_reservations AS entry
               SET review_requested_at = now(), updated_at = now() WHERE entry.id = rsv.id;
            why := CASE WHEN outbox_state IN ('pending', 'retry_scheduled', 'manual_review') THEN 'pending_settlement'
                        WHEN coalesce(rsv.encrypted_intent, '') <> '' THEN 'response_recorded'
                        ELSE 'unresolved_dispatch' END;
            requested := requested + 1;
            reviews := reviews || jsonb_build_array(jsonb_build_object('state', 'review',
                'subject_kind', rsv.subject_kind, 'subject_hash', rsv.subject_hash,
                'charge_id', rsv.charge_id, 'reason', why));
        END IF;
        found_charge := false;
    END LOOP;
    RETURN jsonb_build_object('examined', examined, 'settled', settled, 'review_requested', requested, 'reviews', reviews);
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_sco_operation_json(public.sub_chat_orchestration_operations, boolean),
    public.openmates_sco_budget_exceeded(bigint), public.openmates_sco_locked_team_account(text),
    public.openmates_sco_check_reservation(public.billing_reservations, text, text, text, text, text, text),
    public.openmates_sco_held_credits(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION
    public.openmates_sco_reserve_operation(jsonb), public.openmates_sco_checkpoint_ai_operation(jsonb),
    public.openmates_sco_fail_operation(jsonb), public.openmates_sco_cleanup_expired_reservations(jsonb),
    public.openmates_sco_reserve_personal_credits(jsonb), public.openmates_sco_reserve_team_credits(jsonb),
    public.openmates_sco_record_billing_reservation_intent(jsonb),
    public.openmates_sco_release_billing_reservation(jsonb),
    public.openmates_sco_reconcile_billing_reservations(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    public.openmates_sco_reserve_operation(jsonb), public.openmates_sco_checkpoint_ai_operation(jsonb),
    public.openmates_sco_fail_operation(jsonb), public.openmates_sco_cleanup_expired_reservations(jsonb),
    public.openmates_sco_reserve_personal_credits(jsonb), public.openmates_sco_reserve_team_credits(jsonb),
    public.openmates_sco_record_billing_reservation_intent(jsonb),
    public.openmates_sco_release_billing_reservation(jsonb),
    public.openmates_sco_reconcile_billing_reservations(jsonb) TO om_data_sub_chat_orchestration;

CREATE FUNCTION public.openmates_sco_team_account(team_hash text) RETURNS public.team_credit_accounts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE account public.team_credit_accounts%ROWTYPE; seen integer := 0; first_account public.team_credit_accounts%ROWTYPE;
BEGIN
    FOR account IN SELECT * FROM public.team_credit_accounts AS entry
                    WHERE entry.hashed_team_id = team_hash FOR UPDATE LIMIT 2 LOOP
        seen := seen + 1;
        IF seen = 1 THEN first_account := account; END IF;
    END LOOP;
    IF seen = 0 THEN PERFORM public.openmates_sco_fail(404, 'team_credit_account_not_found'); END IF;
    IF seen > 1 THEN PERFORM public.openmates_sco_fail(409, 'duplicate_team_credit_accounts'); END IF;
    RETURN first_account;
END;
$f$;

-- Team variant of the personal settlement in 0050: settles the reservations of
-- one charge against the orchestration root of the same team.
CREATE FUNCTION public.openmates_sco_settle_team_charge_operations(
    orchestration uuid, charge_key text, owner_hash text, team_hash text, actual integer, charged_at timestamptz
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    root public.sub_chat_orchestrations%ROWTYPE;
    operation public.sub_chat_orchestration_operations%ROWTYPE;
    reservations public.sub_chat_orchestration_operations[];
    quotes bigint := 0; holds bigint := 0; remaining integer := actual; idx integer := 0; portion integer;
BEGIN
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    IF root.hashed_team_id IS DISTINCT FROM team_hash THEN
        PERFORM public.openmates_sco_fail(409, 'billing_subject_mismatch');
    END IF;
    reservations := ARRAY(SELECT entry FROM public.sub_chat_orchestration_operations AS entry
                           WHERE entry.orchestration_id = orchestration AND entry.charge_id = charge_key
                           ORDER BY entry.created_at FOR UPDATE);
    IF cardinality(reservations) = 0 THEN PERFORM public.openmates_sco_fail(409, 'operation_reservation_required'); END IF;
    FOREACH operation IN ARRAY reservations LOOP
        IF operation.state IS DISTINCT FROM 'reserved' THEN
            PERFORM public.openmates_sco_fail(409, 'operation_reservation_required');
        END IF;
        quotes := quotes + operation.quoted_credits;
        holds := holds + coalesce(operation.actual_credits, operation.quoted_credits);
    END LOOP;
    IF root.spent_credits::bigint + root.reserved_credits - holds + actual > root.credit_limit THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_credit_limit_exceeded');
    END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET reserved_credits = greatest(root.reserved_credits - holds, 0), spent_credits = root.spent_credits + actual,
           version = root.version + 1, updated_at = charged_at
     WHERE entry.id = root.id AND entry.version = root.version;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(409, 'orchestration_conflict'); END IF;
    FOREACH operation IN ARRAY reservations LOOP
        idx := idx + 1;
        portion := CASE WHEN idx = cardinality(reservations) THEN remaining
                        ELSE least(remaining, floor(actual::float8 * operation.quoted_credits / quotes)) END;
        remaining := remaining - portion;
        UPDATE public.sub_chat_orchestration_operations AS entry
           SET state = 'settled', actual_credits = portion, updated_at = charged_at, settled_at = charged_at
         WHERE entry.id = operation.id;
    END LOOP;
END;
$f$;

CREATE FUNCTION public.openmates_sco_commit_team_charge(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; event text; team_hash text; actor text; credits integer; required boolean; expected integer;
    balance text; workspace text; object_hash text; metadata text; breakdown text; vault_key text; occurred integer;
    at timestamptz; other_held bigint; usage_orchestration uuid;
    account public.team_credit_accounts%ROWTYPE;
    credit_event public.team_credit_events%ROWTYPE;
    usage_event public.team_usage_events%ROWTYPE;
    reservation public.billing_reservations%ROWTYPE;
    result jsonb;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'event_id', 'hashed_team_id',
        'actor_user_hash', 'credits', 'expected_version', 'encrypted_balance', 'workspace_type', 'object_id_hash',
        'encrypted_metadata', 'encrypted_llm_usage_breakdown', 'llm_usage_vault_key_id', 'occurred_at',
        'orchestration_id', 'reservation_required']);
    event := public.openmates_sco_str(body -> 'event_id', 'invalid_event_id', 255);
    IF event LIKE 'team-storage:%' THEN PERFORM public.openmates_sco_fail(403, 'reserved_team_storage_charge'); END IF;
    team_hash := public.openmates_sco_str(body -> 'hashed_team_id', 'invalid_team', 128);
    actor := public.openmates_sco_str(body -> 'actor_user_hash', 'invalid_actor', 128);
    credits := public.openmates_sco_int(body -> 'credits', 'invalid_credits');
    IF credits <= 0 THEN PERFORM public.openmates_sco_fail(400, 'invalid_credits'); END IF;
    required := body -> 'reservation_required' = 'true'::jsonb;
    IF body -> 'reservation_required' IS NOT NULL AND jsonb_typeof(body -> 'reservation_required') NOT IN ('null', 'boolean') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_reservation_required');
    END IF;
    expected := public.openmates_sco_int(body -> 'expected_version', 'invalid_account_version');
    balance := public.openmates_sco_str(body -> 'encrypted_balance', 'invalid_encrypted_balance', 16384);
    workspace := public.openmates_sco_str(body -> 'workspace_type', 'invalid_workspace_type', 64);
    IF body -> 'object_id_hash' IS NOT NULL AND jsonb_typeof(body -> 'object_id_hash') <> 'null' THEN
        object_hash := public.openmates_sco_str(body -> 'object_id_hash', 'invalid_object_id_hash', 255);
    END IF;
    IF body -> 'encrypted_metadata' IS NOT NULL AND jsonb_typeof(body -> 'encrypted_metadata') <> 'null' THEN
        metadata := public.openmates_sco_str(body -> 'encrypted_metadata', 'invalid_encrypted_metadata', 16384);
    END IF;
    IF body -> 'encrypted_llm_usage_breakdown' IS NOT NULL AND jsonb_typeof(body -> 'encrypted_llm_usage_breakdown') <> 'null' THEN
        breakdown := public.openmates_sco_str(body -> 'encrypted_llm_usage_breakdown', 'invalid_encrypted_llm_usage_breakdown', 131072);
    END IF;
    IF body -> 'llm_usage_vault_key_id' IS NOT NULL AND jsonb_typeof(body -> 'llm_usage_vault_key_id') <> 'null' THEN
        vault_key := public.openmates_sco_str(body -> 'llm_usage_vault_key_id', 'invalid_llm_usage_vault_key_id', 255);
    END IF;
    IF (breakdown IS NULL) <> (vault_key IS NULL) THEN PERFORM public.openmates_sco_fail(400, 'incomplete_llm_usage_receipt'); END IF;
    occurred := public.openmates_sco_int(body -> 'occurred_at', 'invalid_occurred_at');
    SELECT * INTO credit_event FROM public.team_credit_events AS entry WHERE entry.event_id = event FOR UPDATE;
    IF FOUND THEN
        IF credit_event.hashed_team_id IS DISTINCT FROM team_hash OR credit_event.actor_user_hash IS DISTINCT FROM actor
           OR credit_event.event_type IS DISTINCT FROM 'deduction' OR credit_event.amount IS DISTINCT FROM -credits THEN
            PERFORM public.openmates_sco_fail(409, 'team_charge_identity_mismatch');
        END IF;
        account := public.openmates_sco_team_account(team_hash);
        SELECT * INTO usage_event FROM public.team_usage_events AS entry WHERE entry.event_id = event LIMIT 1;
        result := jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event), 'idempotent', true);
        IF FOUND THEN result := result || jsonb_build_object('usage_event', to_jsonb(usage_event)); END IF;
        RETURN result;
    END IF;
    account := public.openmates_sco_team_account(team_hash);
    SELECT * INTO credit_event FROM public.team_credit_events AS entry WHERE entry.event_id = event;
    IF FOUND THEN
        IF credit_event.hashed_team_id IS DISTINCT FROM team_hash OR credit_event.actor_user_hash IS DISTINCT FROM actor
           OR credit_event.event_type IS DISTINCT FROM 'deduction' OR credit_event.amount IS DISTINCT FROM -credits THEN
            PERFORM public.openmates_sco_fail(409, 'team_charge_identity_mismatch');
        END IF;
        SELECT * INTO usage_event FROM public.team_usage_events AS entry WHERE entry.event_id = event LIMIT 1;
        result := jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event), 'idempotent', true);
        IF FOUND THEN result := result || jsonb_build_object('usage_event', to_jsonb(usage_event)); END IF;
        RETURN result;
    END IF;
    IF account.version IS DISTINCT FROM expected THEN PERFORM public.openmates_sco_fail(409, 'stale_team_credit_balance'); END IF;
    SELECT * INTO reservation FROM public.billing_reservations AS entry WHERE entry.charge_id = event FOR UPDATE;
    IF FOUND THEN
        PERFORM public.openmates_sco_check_reservation(reservation, event, 'team', team_hash, actor, NULL, NULL);
        IF reservation.state <> 'reserved' OR credits > reservation.quoted_credits THEN
            PERFORM public.openmates_sco_fail(409, 'reservation_not_chargeable');
        END IF;
    ELSIF required THEN
        PERFORM public.openmates_sco_fail(409, 'billing_reservation_required');
    END IF;
    other_held := public.openmates_sco_held_credits('team', team_hash, event);
    IF account.balance_credits - other_held < credits THEN PERFORM public.openmates_sco_fail(402, 'insufficient_team_credits'); END IF;
    at := to_timestamp(occurred);
    IF body -> 'orchestration_id' IS NOT NULL AND jsonb_typeof(body -> 'orchestration_id') NOT IN ('null')
       AND NOT (jsonb_typeof(body -> 'orchestration_id') = 'string' AND (body ->> 'orchestration_id') = '')
       AND body -> 'orchestration_id' <> 'false'::jsonb AND body -> 'orchestration_id' <> '0'::jsonb THEN
        usage_orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_usage_orchestration_id');
        PERFORM public.openmates_sco_settle_team_charge_operations(usage_orchestration, event, actor, team_hash, credits, at);
    END IF;
    UPDATE public.team_credit_accounts AS entry
       SET balance_credits = account.balance_credits - credits, encrypted_balance = balance,
           version = expected + 1, updated_at = occurred
     WHERE entry.id = account.id AND entry.version = expected RETURNING * INTO account;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(409, 'stale_team_credit_balance'); END IF;
    INSERT INTO public.team_credit_events (id, event_id, hashed_team_id, actor_user_hash, event_type, amount,
                                           encrypted_metadata, created_at)
    VALUES (gen_random_uuid(), event, team_hash, actor, 'deduction', -credits, metadata, occurred)
    RETURNING * INTO credit_event;
    INSERT INTO public.team_usage_events (id, event_id, hashed_team_id, actor_user_hash, workspace_type,
                                          object_id_hash, credit_amount, encrypted_llm_usage_breakdown,
                                          llm_usage_vault_key_id, created_at)
    VALUES (gen_random_uuid(), event, team_hash, actor, workspace, object_hash, credits, breakdown, vault_key, occurred)
    RETURNING * INTO usage_event;
    IF reservation.id IS NOT NULL THEN
        UPDATE public.billing_reservations AS entry
           SET state = 'settled', actual_credits = credits, updated_at = at, settled_at = at
         WHERE entry.id = reservation.id;
    END IF;
    RETURN jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event),
                              'usage_event', to_jsonb(usage_event), 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_commit_team_credit_add(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; event text; team_hash text; actor text; credits integer; expected integer; balance text;
    kind text; metadata text; occurred integer;
    account public.team_credit_accounts%ROWTYPE;
    credit_event public.team_credit_events%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'event_id', 'hashed_team_id',
        'actor_user_hash', 'credits', 'expected_version', 'encrypted_balance', 'event_type', 'encrypted_metadata',
        'occurred_at']);
    event := public.openmates_sco_str(body -> 'event_id', 'invalid_event_id', 255);
    IF event LIKE 'team-storage:%' THEN PERFORM public.openmates_sco_fail(403, 'reserved_team_storage_charge'); END IF;
    team_hash := public.openmates_sco_str(body -> 'hashed_team_id', 'invalid_team', 128);
    actor := public.openmates_sco_str(body -> 'actor_user_hash', 'invalid_actor', 128);
    credits := public.openmates_sco_int(body -> 'credits', 'invalid_credits');
    IF credits <= 0 THEN PERFORM public.openmates_sco_fail(400, 'invalid_credits'); END IF;
    expected := public.openmates_sco_int(body -> 'expected_version', 'invalid_account_version');
    balance := public.openmates_sco_str(body -> 'encrypted_balance', 'invalid_encrypted_balance', 16384);
    kind := public.openmates_sco_str(body -> 'event_type', 'invalid_event_type', 32);
    IF kind NOT IN ('purchase', 'personal_transfer_in') THEN PERFORM public.openmates_sco_fail(400, 'invalid_event_type'); END IF;
    IF body -> 'encrypted_metadata' IS NOT NULL AND jsonb_typeof(body -> 'encrypted_metadata') <> 'null' THEN
        metadata := public.openmates_sco_str(body -> 'encrypted_metadata', 'invalid_encrypted_metadata', 16384);
    END IF;
    occurred := public.openmates_sco_int(body -> 'occurred_at', 'invalid_occurred_at');
    SELECT * INTO credit_event FROM public.team_credit_events AS entry WHERE entry.event_id = event FOR UPDATE;
    IF FOUND THEN
        IF credit_event.hashed_team_id IS DISTINCT FROM team_hash OR credit_event.actor_user_hash IS DISTINCT FROM actor
           OR credit_event.event_type IS DISTINCT FROM kind OR credit_event.amount IS DISTINCT FROM credits THEN
            PERFORM public.openmates_sco_fail(409, 'team_credit_identity_mismatch');
        END IF;
        account := public.openmates_sco_team_account(team_hash);
        RETURN jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event), 'idempotent', true);
    END IF;
    account := public.openmates_sco_team_account(team_hash);
    SELECT * INTO credit_event FROM public.team_credit_events AS entry WHERE entry.event_id = event;
    IF FOUND THEN
        IF credit_event.hashed_team_id IS DISTINCT FROM team_hash OR credit_event.actor_user_hash IS DISTINCT FROM actor
           OR credit_event.event_type IS DISTINCT FROM kind OR credit_event.amount IS DISTINCT FROM credits THEN
            PERFORM public.openmates_sco_fail(409, 'team_credit_identity_mismatch');
        END IF;
        RETURN jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event), 'idempotent', true);
    END IF;
    IF account.version IS DISTINCT FROM expected THEN PERFORM public.openmates_sco_fail(409, 'stale_team_credit_balance'); END IF;
    UPDATE public.team_credit_accounts AS entry
       SET balance_credits = account.balance_credits + credits, encrypted_balance = balance,
           version = expected + 1, updated_at = occurred
     WHERE entry.id = account.id AND entry.version = expected RETURNING * INTO account;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(409, 'stale_team_credit_balance'); END IF;
    INSERT INTO public.team_credit_events (id, event_id, hashed_team_id, actor_user_hash, event_type, amount,
                                           encrypted_metadata, created_at)
    VALUES (gen_random_uuid(), event, team_hash, actor, kind, credits, metadata, occurred)
    RETURNING * INTO credit_event;
    RETURN jsonb_build_object('account', to_jsonb(account), 'credit_event', to_jsonb(credit_event), 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_settlement_json(rsv public.billing_settlement_outbox, idempotent boolean, claimed boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object('outbox_id', rsv.id, 'charge_id', rsv.charge_id, 'user_id', rsv.user_id,
        'vault_key_id', rsv.vault_key_id, 'encrypted_settlement_payload', rsv.encrypted_settlement_payload,
        'state', rsv.state, 'attempts', rsv.attempts, 'retryable_error_code', rsv.retryable_error_code,
        'idempotent', idempotent, 'claimed', claimed)
$f$;

CREATE FUNCTION public.openmates_sco_create_or_reuse_pending_settlement(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; charge text; account uuid; owner_hash text; vault_key text; payload text; payload_hash text;
    error_code text; prefix text; suffix text; legacy_week boolean; owner_closed timestamptz; owner_found boolean;
    period_found boolean; period_state text;
    committed public.billing_charge_identities%ROWTYPE;
    existing public.billing_settlement_outbox%ROWTYPE;
    created public.billing_settlement_outbox%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'charge_id', 'user_id', 'hashed_user_id',
        'vault_key_id', 'encrypted_settlement_payload', 'settlement_payload_hash', 'retryable_error_code']);
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    account := public.openmates_sco_uuid(body -> 'user_id', 'invalid_user_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    vault_key := public.openmates_sco_str(body -> 'vault_key_id', 'invalid_vault_key_id', 64);
    payload := public.openmates_sco_str(body -> 'encrypted_settlement_payload', 'invalid_settlement_payload', 65535);
    payload_hash := public.openmates_sco_str(body -> 'settlement_payload_hash', 'invalid_settlement_payload_hash', 64);
    IF payload_hash !~ '^[a-f0-9]{64}$' THEN PERFORM public.openmates_sco_fail(400, 'invalid_settlement_payload_hash'); END IF;
    error_code := public.openmates_sco_str(body -> 'retryable_error_code', 'invalid_retryable_error_code', 64);
    PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || owner_hash, 0));
    SELECT * INTO committed FROM public.billing_charge_identities AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF FOUND THEN
        IF committed.hashed_user_id IS DISTINCT FROM owner_hash THEN PERFORM public.openmates_sco_fail(409, 'charge_identity_mismatch'); END IF;
        RETURN jsonb_build_object('charge_id', charge, 'state', 'committed', 'idempotent', true,
            'charged_credits', committed.charged_credits, 'encrypted_balance_after', committed.encrypted_balance_after,
            'usage_id', committed.usage_id);
    END IF;
    IF charge LIKE 'storage:%' THEN
        prefix := 'storage:' || owner_hash || ':';
        IF left(charge, length(prefix)) <> prefix THEN PERFORM public.openmates_sco_fail(409, 'storage_owner_mismatch'); END IF;
        suffix := substr(charge, length(prefix) + 1);
        legacy_week := suffix ~ '^(0|[1-9][0-9]*)$' AND length(suffix) <= 16
            AND suffix::numeric <= 9007199254740991
            AND suffix::numeric <= floor(extract(epoch FROM now()) / 604800) + 1;
        SELECT true, owner.closed_at INTO owner_found, owner_closed FROM public.storage_billing_owner_state AS owner
         WHERE owner.id = owner_hash FOR UPDATE;
        IF coalesce(owner_found, false) AND owner_closed IS NOT NULL OR (NOT coalesce(owner_found, false) AND NOT legacy_week) THEN
            PERFORM public.openmates_sco_fail(409, 'storage_owner_closed');
        END IF;
        SELECT true, period.state INTO period_found, period_state FROM public.storage_billing_periods AS period
         WHERE period.charge_id = charge AND period.user_id = account AND period.hashed_user_id = owner_hash FOR UPDATE;
        IF (coalesce(period_found, false) AND period_state IS DISTINCT FROM 'unpaid')
           OR (NOT coalesce(period_found, false) AND NOT legacy_week) THEN
            PERFORM public.openmates_sco_fail(409, 'storage_period_not_chargeable');
        END IF;
    END IF;
    SELECT * INTO existing FROM public.billing_settlement_outbox AS entry WHERE entry.charge_id = charge FOR UPDATE;
    IF FOUND THEN
        IF existing.hashed_user_id IS DISTINCT FROM owner_hash THEN PERFORM public.openmates_sco_fail(409, 'settlement_identity_mismatch'); END IF;
        IF existing.user_id IS DISTINCT FROM account OR existing.vault_key_id IS DISTINCT FROM vault_key
           OR existing.settlement_payload_hash IS DISTINCT FROM payload_hash THEN
            PERFORM public.openmates_sco_fail(409, 'settlement_identity_mismatch');
        END IF;
        RETURN public.openmates_sco_settlement_json(existing, true, false);
    END IF;
    INSERT INTO public.billing_settlement_outbox (
        id, charge_id, user_id, hashed_user_id, vault_key_id, encrypted_settlement_payload, settlement_payload_hash,
        state, attempts, retryable_error_code, next_attempt_at, created_at, updated_at, committed_at
    ) VALUES (
        gen_random_uuid(), charge, account, owner_hash, vault_key, payload, payload_hash,
        'pending', 0, error_code, now(), now(), now(), NULL
    ) RETURNING * INTO created;
    RETURN public.openmates_sco_settlement_json(created, false, false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_locked_settlement(input jsonb, allowed text[], lock_row boolean)
RETURNS public.billing_settlement_outbox
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; outbox uuid; charge text; owner_hash text;
    rsv public.billing_settlement_outbox%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, allowed);
    outbox := public.openmates_sco_uuid(body -> 'outbox_id', 'invalid_outbox_id');
    charge := public.openmates_sco_str(body -> 'charge_id', 'invalid_charge_id', 255);
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    IF allowed @> ARRAY['attempts'] THEN
        PERFORM public.openmates_sco_int(body -> 'attempts', 'invalid_attempts');
        PERFORM public.openmates_sco_str(body -> 'retryable_error_code', 'invalid_retryable_error_code', 64);
    END IF;
    IF lock_row THEN
        SELECT * INTO rsv FROM public.billing_settlement_outbox AS entry WHERE entry.id = outbox FOR UPDATE;
    ELSE
        SELECT * INTO rsv FROM public.billing_settlement_outbox AS entry WHERE entry.id = outbox;
    END IF;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(404, 'settlement_not_found'); END IF;
    IF rsv.charge_id <> charge OR rsv.hashed_user_id <> owner_hash THEN
        PERFORM public.openmates_sco_fail(409, 'settlement_identity_mismatch');
    END IF;
    RETURN rsv;
END;
$f$;

CREATE FUNCTION public.openmates_sco_get_pending_settlement(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RETURN public.openmates_sco_settlement_json(public.openmates_sco_locked_settlement(
        input, ARRAY['protocol_version', 'outbox_id', 'charge_id', 'hashed_user_id'], false), true, false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_replay_pending_settlement(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    rsv public.billing_settlement_outbox%ROWTYPE; next_attempt integer; delay interval;
BEGIN
    rsv := public.openmates_sco_locked_settlement(
        input, ARRAY['protocol_version', 'outbox_id', 'charge_id', 'hashed_user_id'], true);
    IF EXISTS (SELECT 1 FROM public.billing_charge_identities AS entry WHERE entry.charge_id = rsv.charge_id) THEN
        UPDATE public.billing_settlement_outbox AS entry
           SET state = 'committed', committed_at = now(), updated_at = now() WHERE entry.id = rsv.id;
        RETURN jsonb_build_object('charge_id', rsv.charge_id, 'state', 'committed', 'idempotent', true,
                                  'duplicate_usage_created', false);
    END IF;
    IF rsv.state = 'manual_review' THEN RETURN public.openmates_sco_settlement_json(rsv, true, false); END IF;
    IF rsv.state = 'retry_scheduled' AND rsv.next_attempt_at IS NOT NULL AND rsv.next_attempt_at > now() THEN
        RETURN public.openmates_sco_settlement_json(rsv, true, false);
    END IF;
    next_attempt := rsv.attempts + 1;
    delay := CASE least(next_attempt - 1, 3) WHEN 0 THEN interval '5 seconds' WHEN 1 THEN interval '30 seconds'
                 WHEN 2 THEN interval '120 seconds' ELSE interval '300 seconds' END;
    UPDATE public.billing_settlement_outbox AS entry
       SET state = 'retry_scheduled', attempts = next_attempt, next_attempt_at = now() + delay, updated_at = now()
     WHERE entry.id = rsv.id RETURNING * INTO rsv;
    RETURN public.openmates_sco_settlement_json(rsv, false, true);
END;
$f$;

CREATE FUNCTION public.openmates_sco_complete_pending_settlement(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE rsv public.billing_settlement_outbox%ROWTYPE;
BEGIN
    rsv := public.openmates_sco_locked_settlement(
        input, ARRAY['protocol_version', 'outbox_id', 'charge_id', 'hashed_user_id'], true);
    IF NOT EXISTS (SELECT 1 FROM public.billing_charge_identities AS entry WHERE entry.charge_id = rsv.charge_id) THEN
        PERFORM public.openmates_sco_fail(409, 'charge_not_committed');
    END IF;
    IF rsv.state <> 'committed' THEN
        UPDATE public.billing_settlement_outbox AS entry
           SET state = 'committed', committed_at = now(), updated_at = now() WHERE entry.id = rsv.id;
    END IF;
    RETURN jsonb_build_object('charge_id', rsv.charge_id, 'state', 'committed', 'idempotent', rsv.state = 'committed');
END;
$f$;

CREATE FUNCTION public.openmates_sco_transition_pending_settlement_to_manual_review(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE rsv public.billing_settlement_outbox%ROWTYPE;
BEGIN
    rsv := public.openmates_sco_locked_settlement(
        input, ARRAY['protocol_version', 'outbox_id', 'charge_id', 'hashed_user_id', 'attempts', 'retryable_error_code'], true);
    IF rsv.state NOT IN ('committed', 'manual_review') THEN
        UPDATE public.billing_settlement_outbox AS entry
           SET state = 'manual_review', attempts = (input ->> 'attempts')::integer,
               retryable_error_code = input ->> 'retryable_error_code', next_attempt_at = NULL, updated_at = now()
         WHERE entry.id = rsv.id;
    END IF;
    RETURN jsonb_build_object('state', CASE WHEN rsv.state = 'committed' THEN 'committed' ELSE 'manual_review' END,
                              'alert_required', rsv.state <> 'committed');
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_sco_team_account(text),
    public.openmates_sco_settle_team_charge_operations(uuid, text, text, text, integer, timestamptz),
    public.openmates_sco_settlement_json(public.billing_settlement_outbox, boolean, boolean),
    public.openmates_sco_locked_settlement(jsonb, text[], boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION
    public.openmates_sco_commit_team_charge(jsonb), public.openmates_sco_commit_team_credit_add(jsonb),
    public.openmates_sco_create_or_reuse_pending_settlement(jsonb), public.openmates_sco_get_pending_settlement(jsonb),
    public.openmates_sco_replay_pending_settlement(jsonb), public.openmates_sco_complete_pending_settlement(jsonb),
    public.openmates_sco_transition_pending_settlement_to_manual_review(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    public.openmates_sco_commit_team_charge(jsonb), public.openmates_sco_commit_team_credit_add(jsonb),
    public.openmates_sco_create_or_reuse_pending_settlement(jsonb), public.openmates_sco_get_pending_settlement(jsonb),
    public.openmates_sco_replay_pending_settlement(jsonb), public.openmates_sco_complete_pending_settlement(jsonb),
    public.openmates_sco_transition_pending_settlement_to_manual_review(jsonb) TO om_data_sub_chat_orchestration;
