SET LOCAL search_path TO pg_catalog;

DO $personal_charge$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_personal_charge_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing personal charge role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_personal_charge_write') IS NULL THEN
        CREATE ROLE om_data_personal_charge_write NOLOGIN NOINHERIT;
    END IF;
END;
$personal_charge$;

-- Keep settlement in the debit transaction so a stale balance rolls back the
-- orchestration totals and all reservations together with the charge receipt.
CREATE FUNCTION public.openmates_settle_personal_charge_operations(
    orchestration uuid, charge_key text, owner_hash text, actual integer, charged_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $settle$
DECLARE
    root public.sub_chat_orchestrations%ROWTYPE;
    operation public.sub_chat_orchestration_operations%ROWTYPE;
    reservations public.sub_chat_orchestration_operations[];
    quotes bigint := 0;
    holds bigint := 0;
    remaining integer := actual;
    position integer := 0;
    portion integer;
BEGIN
    SELECT * INTO root FROM public.sub_chat_orchestrations WHERE id = orchestration FOR UPDATE;
    IF NOT FOUND OR root.hashed_user_id IS DISTINCT FROM owner_hash THEN
        RAISE EXCEPTION 'orchestration_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF root.hashed_team_id IS NOT NULL THEN
        RAISE EXCEPTION 'billing_subject_mismatch' USING ERRCODE = 'OM409';
    END IF;
    reservations := ARRAY(SELECT entry FROM public.sub_chat_orchestration_operations AS entry
                           WHERE entry.orchestration_id = orchestration AND entry.charge_id = charge_key
                           ORDER BY entry.created_at FOR UPDATE);
    IF cardinality(reservations) = 0 THEN
        RAISE EXCEPTION 'operation_reservation_required' USING ERRCODE = 'OM409';
    END IF;
    FOREACH operation IN ARRAY reservations LOOP
        IF operation.state IS DISTINCT FROM 'reserved' THEN
            RAISE EXCEPTION 'operation_reservation_required' USING ERRCODE = 'OM409';
        END IF;
        quotes := quotes + operation.quoted_credits;
        holds := holds + coalesce(operation.actual_credits, operation.quoted_credits);
    END LOOP;
    IF root.spent_credits::bigint + root.reserved_credits - holds + actual > root.credit_limit THEN
        RAISE EXCEPTION 'orchestration_credit_limit_exceeded' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.sub_chat_orchestrations
    SET reserved_credits = greatest(root.reserved_credits - holds, 0), spent_credits = root.spent_credits + actual,
        version = root.version + 1, updated_at = charged_at
    WHERE id = root.id AND version = root.version;
    IF NOT FOUND THEN RAISE EXCEPTION 'orchestration_conflict' USING ERRCODE = 'OM409'; END IF;

    FOREACH operation IN ARRAY reservations LOOP
        position := position + 1;
        portion := CASE WHEN position = cardinality(reservations) THEN remaining
                        ELSE least(remaining, floor(actual::float8 * operation.quoted_credits / quotes)) END;
        remaining := remaining - portion;
        UPDATE public.sub_chat_orchestration_operations SET state = 'settled', actual_credits = portion,
            updated_at = charged_at, settled_at = charged_at WHERE id = operation.id;
    END LOOP;
END;
$settle$;
REVOKE ALL ON FUNCTION public.openmates_settle_personal_charge_operations(uuid,text,text,integer,timestamptz) FROM PUBLIC;

CREATE FUNCTION public.openmates_commit_personal_charge(input json)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $charge$
DECLARE
    charge_key text := input ->> 'charge_id';
    account_id uuid := (input ->> 'user_id')::uuid;
    owner_hash text := input ->> 'hashed_user_id';
    charge_app text := input ->> 'app_id';
    charge_skill text := input ->> 'skill_id';
    requested integer := (input ->> 'requested_credits')::numeric;
    charged integer := (input ->> 'charged_credits')::numeric;
    current_credits integer := (input ->> 'current_credits')::numeric;
    previous_balance text := input ->> 'expected_encrypted_balance';
    new_balance text := input ->> 'new_encrypted_balance';
    requires_reservation boolean := coalesce((input ->> 'reservation_required')::boolean, false);
    billed public.usage%ROWTYPE := json_populate_record(NULL::public.usage, input -> 'usage_entry');
    recorded public.billing_charge_identities%ROWTYPE;
    reservation public.billing_reservations%ROWTYPE;
    storage_owner public.storage_billing_owner_state%ROWTYPE;
    storage_period public.storage_billing_periods%ROWTYPE;
    storage_charge_prefix text := 'storage:' || owner_hash || ':';
    storage_suffix text;
    legacy_storage_charge boolean := false;
    locked_balance text;
    other_holds bigint;
    charged_at timestamptz := date_trunc('milliseconds', statement_timestamp());
BEGIN
    IF charge_key IS NULL OR account_id IS NULL OR owner_hash IS NULL OR charge_app IS NULL OR charge_skill IS NULL
       OR requested IS NULL OR requested < 0 OR charged IS NULL OR charged < 0
       OR previous_balance IS NULL OR new_balance IS NULL OR billed.id IS NULL
       OR billed.encrypted_credits_costs_total IS NULL OR billed.created_at IS NULL OR billed.updated_at IS NULL
       OR current_credits < -500 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF billed.charge_id IS DISTINCT FROM charge_key OR billed.user_id_hash IS DISTINCT FROM owner_hash
       OR billed.app_id IS DISTINCT FROM charge_app OR billed.skill_id IS DISTINCT FROM charge_skill THEN
        RAISE EXCEPTION 'usage_identity_mismatch' USING ERRCODE = 'OM409';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || owner_hash, 0));
    SELECT * INTO recorded FROM public.billing_charge_identities WHERE charge_id = charge_key FOR UPDATE;
    IF NOT FOUND THEN
        SELECT encrypted_credit_balance INTO locked_balance FROM public.directus_users WHERE id = account_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'billing_user_not_found' USING ERRCODE = 'OM404'; END IF;
        IF charge_app = 'system' AND charge_skill = 'storage' THEN
            SELECT * INTO storage_owner FROM public.storage_billing_owner_state WHERE id = owner_hash;
            IF starts_with(charge_key, storage_charge_prefix) THEN
                storage_suffix := substr(charge_key, length(storage_charge_prefix) + 1);
                IF storage_suffix ~ '^(0|[1-9][0-9]{0,15})$' THEN
                    legacy_storage_charge := storage_suffix::numeric <= floor(extract(epoch FROM charged_at) / 604800) + 1;
                END IF;
            END IF;
            IF storage_owner.closed_at IS NOT NULL OR (storage_owner.id IS NULL AND NOT legacy_storage_charge) THEN
                RAISE EXCEPTION 'storage_owner_closed' USING ERRCODE = 'OM409';
            END IF;
            SELECT * INTO storage_period FROM public.storage_billing_periods
            WHERE charge_id = charge_key AND user_id = account_id AND hashed_user_id = owner_hash FOR UPDATE;
            IF (FOUND AND storage_period.state IS DISTINCT FROM 'unpaid') OR (NOT FOUND AND NOT legacy_storage_charge) THEN
                RAISE EXCEPTION 'storage_period_not_chargeable' USING ERRCODE = 'OM409';
            END IF;
        END IF;
        SELECT * INTO recorded FROM public.billing_charge_identities WHERE charge_id = charge_key;
    END IF;
    IF recorded.id IS NOT NULL THEN
        IF recorded.hashed_user_id IS DISTINCT FROM owner_hash OR recorded.app_id IS DISTINCT FROM charge_app
           OR recorded.skill_id IS DISTINCT FROM charge_skill OR recorded.requested_credits IS DISTINCT FROM requested THEN
            RAISE EXCEPTION 'charge_identity_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN jsonb_build_object('charge_id', charge_key, 'charged_credits', recorded.charged_credits,
            'encrypted_balance_after', recorded.encrypted_balance_after, 'usage_id', recorded.usage_id,
            'state', recorded.state, 'idempotent', true);
    END IF;

    IF nullif(billed.orchestration_id::text, '') IS NOT NULL THEN
        IF (input -> 'usage_entry' ->> 'orchestration_id')
            !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
            RAISE EXCEPTION 'invalid_usage_orchestration_id' USING ERRCODE = 'OM400';
        END IF;
        PERFORM public.openmates_settle_personal_charge_operations(
            billed.orchestration_id::text::uuid, charge_key, owner_hash, charged, charged_at);
    END IF;
    IF locked_balance IS DISTINCT FROM previous_balance THEN
        RAISE EXCEPTION 'stale_credit_balance' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO reservation FROM public.billing_reservations WHERE charge_id = charge_key FOR UPDATE;
    IF FOUND THEN
        IF reservation.subject_kind IS DISTINCT FROM 'personal' OR reservation.subject_hash IS DISTINCT FROM owner_hash
           OR reservation.actor_user_hash IS DISTINCT FROM owner_hash OR reservation.app_id IS DISTINCT FROM charge_app
           OR reservation.skill_id IS DISTINCT FROM charge_skill THEN
            RAISE EXCEPTION 'reservation_identity_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF reservation.state IS DISTINCT FROM 'reserved' OR charged > reservation.quoted_credits THEN
            RAISE EXCEPTION 'reservation_not_chargeable' USING ERRCODE = 'OM409';
        END IF;
    ELSIF requires_reservation THEN
        RAISE EXCEPTION 'billing_reservation_required' USING ERRCODE = 'OM409';
    END IF;
    SELECT coalesce(sum(quoted_credits), 0) INTO other_holds FROM public.billing_reservations
    WHERE subject_kind = 'personal' AND subject_hash = owner_hash AND state = 'reserved' AND charge_id <> charge_key;
    IF (reservation.id IS NOT NULL OR other_holds > 0 OR requires_reservation) AND current_credits IS NULL THEN
        RAISE EXCEPTION 'current_credits_required' USING ERRCODE = 'OM409';
    END IF;
    IF current_credits::bigint - other_holds - charged < -500 THEN
        RAISE EXCEPTION 'personal_credit_floor_exceeded' USING ERRCODE = 'OM402';
    END IF;

    UPDATE public.directus_users SET encrypted_credit_balance = new_balance
    WHERE id = account_id AND encrypted_credit_balance = previous_balance;
    IF NOT FOUND THEN RAISE EXCEPTION 'stale_credit_balance' USING ERRCODE = 'OM409'; END IF;
    INSERT INTO public.usage (
        id, user_id_hash, app_id, skill_id, type, source, created_at, updated_at, encrypted_credits_costs_total,
        chat_id, root_chat_id, actual_chat_id, root_turn_id, orchestration_id, depth, charge_id, operation_id, message_id,
        api_key_hash, device_hash, encrypted_model_used, encrypted_llm_usage_breakdown, encrypted_input_tokens,
        encrypted_output_tokens, encrypted_user_input_tokens, encrypted_system_prompt_tokens, encrypted_credits_costs_system_prompt,
        encrypted_credits_costs_history, encrypted_credits_costs_response, encrypted_server_provider, encrypted_server_region,
        encrypted_code_run_filenames, encrypted_code_run_duration_seconds, tool_inference_iterations
    ) VALUES (
        billed.id, billed.user_id_hash, billed.app_id, billed.skill_id, billed.type, billed.source, billed.created_at,
        billed.updated_at, billed.encrypted_credits_costs_total, billed.chat_id, billed.root_chat_id, billed.actual_chat_id,
        billed.root_turn_id, billed.orchestration_id, billed.depth, billed.charge_id, billed.operation_id, billed.message_id,
        billed.api_key_hash, billed.device_hash, billed.encrypted_model_used, billed.encrypted_llm_usage_breakdown,
        billed.encrypted_input_tokens, billed.encrypted_output_tokens, billed.encrypted_user_input_tokens,
        billed.encrypted_system_prompt_tokens, billed.encrypted_credits_costs_system_prompt, billed.encrypted_credits_costs_history,
        billed.encrypted_credits_costs_response, billed.encrypted_server_provider, billed.encrypted_server_region,
        billed.encrypted_code_run_filenames, billed.encrypted_code_run_duration_seconds, billed.tool_inference_iterations
    );
    INSERT INTO public.billing_charge_identities (
        id, charge_id, hashed_user_id, app_id, skill_id, requested_credits, charged_credits, encrypted_balance_before,
        encrypted_balance_after, usage_id, state, created_at, committed_at
    ) VALUES (gen_random_uuid(), charge_key, owner_hash, charge_app, charge_skill, requested, charged, previous_balance,
              new_balance, billed.id, 'committed', charged_at, charged_at);
    IF reservation.id IS NOT NULL THEN
        UPDATE public.billing_reservations SET state = 'settled', actual_credits = charged,
            updated_at = charged_at, settled_at = charged_at WHERE id = reservation.id;
    END IF;
    RETURN jsonb_build_object('charge_id', charge_key, 'charged_credits', charged, 'encrypted_balance_after', new_balance,
        'usage_id', billed.id, 'state', 'committed', 'idempotent', false);
END;
$charge$;
REVOKE ALL ON FUNCTION public.openmates_commit_personal_charge(json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_commit_personal_charge(json) TO om_data_personal_charge_write;
GRANT USAGE ON SCHEMA public TO om_data_personal_charge_write;
