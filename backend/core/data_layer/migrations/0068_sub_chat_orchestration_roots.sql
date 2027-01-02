SET LOCAL search_path TO pg_catalog;

-- Sub-chat orchestration root, batch and child lifecycle, ported from the
-- Directus extension `sub-chat-orchestration-transaction` with the same
-- validation order, row locking, refusal codes and response JSON. Refusals
-- raise the extension's message code with SQLSTATE OM<http status>.
DO $sub_chat_orchestration$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_sub_chat_orchestration'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing sub-chat orchestration role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_sub_chat_orchestration') IS NULL THEN
        CREATE ROLE om_data_sub_chat_orchestration NOLOGIN NOINHERIT;
    END IF;
END;
$sub_chat_orchestration$;

CREATE FUNCTION public.openmates_sco_fail(status integer, code text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = 'OM' || status::text;
END;
$f$;

CREATE FUNCTION public.openmates_sco_body(input jsonb, allowed text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF input IS NULL OR jsonb_typeof(input) <> 'object' THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_request');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(input) AS key WHERE key <> ALL (allowed)) THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_request');
    END IF;
    IF jsonb_typeof(input -> 'protocol_version') IS DISTINCT FROM 'number'
       OR (input ->> 'protocol_version')::numeric <> 1 THEN
        PERFORM public.openmates_sco_fail(426, 'client_update_required');
    END IF;
    RETURN input;
END;
$f$;

CREATE FUNCTION public.openmates_sco_str(value jsonb, code text, max_bytes integer DEFAULT 255) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE result text;
BEGIN
    IF jsonb_typeof(value) IS DISTINCT FROM 'string' THEN
        PERFORM public.openmates_sco_fail(400, code);
    END IF;
    result := value #>> '{}';
    IF result = '' OR octet_length(result) > max_bytes THEN
        PERFORM public.openmates_sco_fail(400, code);
    END IF;
    RETURN result;
END;
$f$;

CREATE FUNCTION public.openmates_sco_int(value jsonb, code text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE number numeric;
BEGIN
    IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN
        PERFORM public.openmates_sco_fail(400, code);
    END IF;
    number := (value #>> '{}')::numeric;
    IF number <> trunc(number) OR number < 0 OR number > 2147483647 THEN
        PERFORM public.openmates_sco_fail(400, code);
    END IF;
    RETURN number::integer;
END;
$f$;

CREATE FUNCTION public.openmates_sco_uuid(value jsonb, code text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE result text;
BEGIN
    result := public.openmates_sco_str(value, code, 36);
    IF result !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        PERFORM public.openmates_sco_fail(400, code);
    END IF;
    RETURN result::uuid;
END;
$f$;

CREATE FUNCTION public.openmates_sco_spawn_kind(value jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF value IS NULL OR jsonb_typeof(value) = 'null' THEN RETURN 'sub_chat'; END IF;
    IF jsonb_typeof(value) <> 'string' OR (value #>> '{}') NOT IN ('sub_chat', 'main_chat') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_spawn_kind');
    END IF;
    RETURN value #>> '{}';
END;
$f$;

CREATE FUNCTION public.openmates_sco_token_hash(value text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex') $f$;

CREATE FUNCTION public.openmates_sco_verifier_id(root public.sub_chat_orchestrations, kind text) RETURNS uuid
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-8' || substr(h, 14, 3) || '-'
            || to_hex((get_byte(decode('0' || substr(h, 17, 1), 'hex'), 0) & 3) | 8)
            || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
    FROM (SELECT substr(public.openmates_sco_token_hash(
              'openmates:research-verifier:' || kind || ':' || root.id::text || ':' || root.root_turn_id::text), 1, 32) AS h) AS digest
$f$;

CREATE FUNCTION public.openmates_sco_root_json(root public.sub_chat_orchestrations) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object(
        'orchestration_id', root.id, 'root_chat_id', root.root_chat_id, 'root_turn_id', root.root_turn_id,
        'max_depth', root.max_depth, 'descendant_limit', root.descendant_limit,
        'descendant_count', root.descendant_count, 'credit_limit', root.credit_limit,
        'reserved_credits', root.reserved_credits, 'spent_credits', root.spent_credits,
        'approved', root.approved, 'status', root.status, 'version', root.version,
        'research_stage', root.research_stage, 'research_batch_id', root.research_batch_id,
        'verifier_batch_id', root.verifier_batch_id)
$f$;

CREATE FUNCTION public.openmates_sco_locked_root(orchestration uuid, owner_hash text)
RETURNS public.sub_chat_orchestrations
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE root public.sub_chat_orchestrations%ROWTYPE;
BEGIN
    SELECT * INTO root FROM public.sub_chat_orchestrations WHERE id = orchestration FOR UPDATE;
    IF NOT FOUND OR root.hashed_user_id IS DISTINCT FROM owner_hash THEN
        PERFORM public.openmates_sco_fail(404, 'orchestration_not_found');
    END IF;
    RETURN root;
END;
$f$;

CREATE FUNCTION public.openmates_sco_health_check(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    PERFORM public.openmates_sco_body(input, ARRAY['protocol_version']);
    PERFORM 1;
    RETURN jsonb_build_object('status', 'ok', 'protocol_version', 1);
END;
$f$;

CREATE FUNCTION public.openmates_sco_create_root(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    body jsonb;
    id uuid; owner_hash text; team_hash text; root_chat uuid; root_turn uuid;
    kind text; auto_limit integer; descendant integer; credit integer;
    existing public.sub_chat_orchestrations%ROWTYPE;
    root public.sub_chat_orchestrations%ROWTYPE;
    chat_parent text; chat_sub boolean;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'hashed_team_id', 'root_chat_id', 'root_turn_id', 'descendant_limit', 'credit_limit', 'deep_research', 'spawn_kind']);
    id := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    IF body -> 'hashed_team_id' IS NOT NULL AND jsonb_typeof(body -> 'hashed_team_id') <> 'null' THEN
        team_hash := public.openmates_sco_str(body -> 'hashed_team_id', 'invalid_team', 64);
    END IF;
    root_chat := public.openmates_sco_uuid(body -> 'root_chat_id', 'invalid_root_chat_id');
    root_turn := public.openmates_sco_uuid(body -> 'root_turn_id', 'invalid_root_turn_id');
    kind := public.openmates_sco_spawn_kind(body -> 'spawn_kind');
    auto_limit := CASE WHEN kind = 'main_chat' THEN 5 ELSE 3 END;
    descendant := CASE WHEN body -> 'descendant_limit' IS NULL OR jsonb_typeof(body -> 'descendant_limit') = 'null'
        THEN auto_limit ELSE public.openmates_sco_int(body -> 'descendant_limit', 'invalid_descendant_limit') END;
    credit := CASE WHEN body -> 'credit_limit' IS NULL OR jsonb_typeof(body -> 'credit_limit') = 'null'
        THEN 2000 ELSE public.openmates_sco_int(body -> 'credit_limit', 'invalid_credit_limit') END;
    IF body -> 'deep_research' IS NOT NULL AND jsonb_typeof(body -> 'deep_research') NOT IN ('null', 'boolean') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_research_mode');
    END IF;
    IF descendant > auto_limit OR credit > 2000 THEN
        PERFORM public.openmates_sco_fail(403, 'root_approval_required');
    END IF;
    SELECT chats.parent_id::text, chats.is_sub_chat INTO chat_parent, chat_sub
      FROM public.chats WHERE chats.id::text = root_chat::text;
    IF coalesce(chat_parent, '') <> '' OR coalesce(chat_sub, false)
       OR EXISTS (SELECT 1 FROM public.sub_chat_orchestration_children AS child
                   WHERE child.child_chat_id = root_chat
                     AND (child.spawn_kind IS NULL OR child.spawn_kind = 'sub_chat')) THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_root_is_sub_chat');
    END IF;
    SELECT * INTO existing FROM public.sub_chat_orchestrations AS entry WHERE entry.id = id FOR UPDATE;
    IF FOUND THEN
        IF existing.hashed_user_id IS DISTINCT FROM owner_hash OR existing.root_chat_id <> root_chat
           OR existing.root_turn_id <> root_turn OR existing.hashed_team_id IS DISTINCT FROM team_hash THEN
            PERFORM public.openmates_sco_fail(409, 'orchestration_identity_mismatch');
        END IF;
        RETURN public.openmates_sco_root_json(existing);
    END IF;
    INSERT INTO public.sub_chat_orchestrations (
        id, hashed_user_id, hashed_team_id, root_chat_id, root_turn_id, max_depth, descendant_limit,
        descendant_count, credit_limit, reserved_credits, spent_credits, approved, status, version,
        research_stage, research_batch_id, verifier_batch_id, created_at, updated_at, expires_at
    ) VALUES (
        id, owner_hash, team_hash, root_chat, root_turn, 2, descendant, 0, credit, 0, 0, false, 'active', 1,
        CASE WHEN body -> 'deep_research' = 'true'::jsonb THEN 'research' ELSE NULL END, NULL, NULL,
        now(), now(), now() + interval '24 hours'
    ) RETURNING * INTO root;
    RETURN public.openmates_sco_root_json(root);
END;
$f$;

CREATE FUNCTION public.openmates_sco_approve_root_limits(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; id uuid; owner_hash text; descendant integer; credit integer;
    root public.sub_chat_orchestrations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'descendant_limit', 'credit_limit']);
    id := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    descendant := public.openmates_sco_int(body -> 'descendant_limit', 'invalid_descendant_limit');
    credit := public.openmates_sco_int(body -> 'credit_limit', 'invalid_credit_limit');
    IF descendant <= 3 OR descendant > 20 OR credit <= 0 THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_approved_limits');
    END IF;
    root := public.openmates_sco_locked_root(id, owner_hash);
    IF root.status <> 'active' THEN PERFORM public.openmates_sco_fail(409, 'orchestration_not_active'); END IF;
    IF descendant < root.descendant_count OR credit < root.spent_credits + root.reserved_credits THEN
        PERFORM public.openmates_sco_fail(409, 'approved_limits_below_usage');
    END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET descendant_limit = descendant, credit_limit = credit, approved = true,
           version = root.version + 1, updated_at = now()
     WHERE entry.id = root.id RETURNING * INTO root;
    RETURN public.openmates_sco_root_json(root);
END;
$f$;

CREATE FUNCTION public.openmates_sco_prepare_batch(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; batch uuid; parent_chat uuid; parent_depth integer;
    verifier boolean; raw jsonb; child jsonb; item record;
    ids uuid[] := ARRAY[]::uuid[]; kinds text[] := ARRAY[]::text[]; budgets integer[] := ARRAY[]::integer[];
    messages text[] := ARRAY[]::text[]; tokens text[] := ARRAY[]::text[];
    child_id uuid; budget integer;
    root public.sub_chat_orchestrations%ROWTYPE;
    parent public.sub_chat_orchestration_children%ROWTYPE;
    research public.sub_chat_orchestration_batches%ROWTYPE;
    requested text; persisted text; existing_ids uuid[];
    depth integer; stamp bigint; total integer; idx integer; extra_slot integer;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'batch_id', 'parent_chat_id', 'parent_depth', 'is_continuation', 'children', 'research_batch_id',
        'continuation_task_id']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    batch := public.openmates_sco_uuid(body -> 'batch_id', 'invalid_batch_id');
    parent_chat := public.openmates_sco_uuid(body -> 'parent_chat_id', 'invalid_parent_chat_id');
    parent_depth := public.openmates_sco_int(body -> 'parent_depth', 'invalid_parent_depth');
    verifier := body -> 'is_continuation' = 'true'::jsonb
        AND body -> 'research_batch_id' IS NOT NULL AND jsonb_typeof(body -> 'research_batch_id') <> 'null';
    IF body -> 'is_continuation' IS DISTINCT FROM 'false'::jsonb AND NOT verifier THEN
        PERFORM public.openmates_sco_fail(409, 'continuation_spawn_forbidden');
    END IF;
    raw := body -> 'children';
    IF jsonb_typeof(raw) IS DISTINCT FROM 'array' OR jsonb_array_length(raw) = 0 OR jsonb_array_length(raw) > 20 THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_children');
    END IF;
    FOR child IN SELECT value FROM jsonb_array_elements(raw) LOOP
        IF jsonb_typeof(child) <> 'object' THEN PERFORM public.openmates_sco_fail(400, 'invalid_request'); END IF;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(child) AS key
                    WHERE key NOT IN ('child_chat_id', 'user_message_id', 'dispatch_token', 'budget_limit', 'spawn_kind')) THEN
            PERFORM public.openmates_sco_fail(400, 'private_child_field_forbidden');
        END IF;
        child_id := public.openmates_sco_uuid(child -> 'child_chat_id', 'invalid_child_chat_id');
        IF child_id = ANY (ids) THEN PERFORM public.openmates_sco_fail(409, 'duplicate_child_chat'); END IF;
        budget := CASE WHEN child -> 'budget_limit' IS NULL OR jsonb_typeof(child -> 'budget_limit') = 'null'
            THEN NULL ELSE public.openmates_sco_int(child -> 'budget_limit', 'invalid_budget_limit') END;
        messages := messages || public.openmates_sco_str(child -> 'user_message_id', 'invalid_message_id');
        tokens := tokens || public.openmates_sco_str(child -> 'dispatch_token', 'invalid_dispatch_token', 255);
        kinds := kinds || public.openmates_sco_spawn_kind(child -> 'spawn_kind');
        ids := ids || child_id;
        budgets := budgets || budget;
    END LOOP;
    total := cardinality(ids);
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    IF root.status <> 'active' OR root.expires_at <= now() THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_not_active');
    END IF;
    IF parent_depth >= 2 OR parent_depth >= root.max_depth THEN
        PERFORM public.openmates_sco_fail(409, 'maximum_depth_reached');
    END IF;
    IF parent_depth = 0 AND parent_chat <> root.root_chat_id THEN
        PERFORM public.openmates_sco_fail(409, 'parent_identity_mismatch');
    END IF;
    IF parent_depth > 0 THEN
        SELECT * INTO parent FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration AND entry.child_chat_id = parent_chat;
        IF NOT FOUND OR parent.depth <> parent_depth OR parent.state NOT IN ('dispatched', 'running') THEN
            PERFORM public.openmates_sco_fail(409, 'parent_not_authorized');
        END IF;
    END IF;
    IF verifier THEN
        SELECT * INTO research FROM public.sub_chat_orchestration_batches AS entry
         WHERE entry.id = (body ->> 'research_batch_id')::uuid AND entry.orchestration_id = orchestration;
        IF parent_depth <> 0 OR root.research_stage IS NULL OR root.research_stage = ''
           OR root.research_stage NOT IN ('verification_due', 'verification_running')
           OR root.research_batch_id::text IS DISTINCT FROM (body ->> 'research_batch_id')
           OR NOT FOUND OR NOT research.continuation_claimed
           OR research.continuation_task_id::text IS DISTINCT FROM (body ->> 'continuation_task_id')
           OR batch <> public.openmates_sco_verifier_id(root, 'batch') OR total <> 1
           OR ids[1] <> public.openmates_sco_verifier_id(root, 'child') THEN
            PERFORM public.openmates_sco_fail(409, 'verification_spawn_forbidden');
        END IF;
    ELSIF coalesce(root.research_stage, '') <> '' THEN
        IF parent_depth <> 0 OR root.research_stage <> 'research'
           OR (root.research_batch_id IS NOT NULL AND root.research_batch_id <> batch) OR total <> 3 THEN
            PERFORM public.openmates_sco_fail(409, 'research_batch_forbidden');
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.sub_chat_orchestration_children AS entry
                WHERE entry.orchestration_id = orchestration AND entry.batch_id = batch) THEN
        SELECT string_agg(ids[n]::text || ':' || messages[n] || ':' || public.openmates_sco_token_hash(tokens[n]), '|'
                          ORDER BY ids[n]::text || ':' || messages[n] || ':' || public.openmates_sco_token_hash(tokens[n]) COLLATE "C")
          INTO requested FROM generate_series(1, total) AS n;
        SELECT string_agg(entry.child_chat_id::text || ':' || entry.user_message_id || ':' || entry.dispatch_token_hash, '|'
                          ORDER BY entry.child_chat_id::text || ':' || entry.user_message_id || ':' || entry.dispatch_token_hash COLLATE "C"),
               array_agg(entry.child_chat_id)
          INTO persisted, existing_ids
          FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration AND entry.batch_id = batch;
        IF requested IS DISTINCT FROM persisted THEN
            PERFORM public.openmates_sco_fail(409, 'batch_identity_mismatch');
        END IF;
        RETURN jsonb_build_object('orchestration_id', orchestration, 'batch_id', batch, 'prepared', false,
                                  'idempotent', true, 'child_chat_ids', to_jsonb(existing_ids));
    END IF;
    extra_slot := CASE WHEN verifier THEN 1 ELSE 0 END;
    IF root.descendant_count + total > root.descendant_limit + extra_slot
       OR root.descendant_count + total > 20 THEN
        PERFORM public.openmates_sco_fail(409, 'descendant_limit_exceeded');
    END IF;
    depth := parent_depth + 1;
    stamp := floor(extract(epoch FROM now()))::bigint;
    INSERT INTO public.sub_chat_orchestration_batches (
        id, orchestration_id, parent_chat_id, parent_depth, child_count, terminal_count,
        continuation_claimed, created_at, updated_at
    ) VALUES (batch, orchestration, parent_chat, parent_depth, total, 0, false, now(), now());
    FOR idx IN 1..total LOOP
        IF kinds[idx] <> 'main_chat' THEN
            IF EXISTS (SELECT 1 FROM public.chats WHERE chats.id::text = ids[idx]::text) THEN
                PERFORM public.openmates_sco_fail(409, 'child_chat_exists');
            END IF;
            INSERT INTO public.chats (
                id, hashed_user_id, hashed_team_id, created_at, updated_at, messages_v, title_v, metadata_v,
                last_edited_overall_timestamp, last_message_timestamp, unread_count, encrypted_title,
                parent_id, is_sub_chat, budget_limit, budget_spent
            ) VALUES (
                ids[idx], root.hashed_user_id, root.hashed_team_id, stamp, stamp, 1, 0, 0,
                stamp, stamp, 0, '', parent_chat, true, budgets[idx], 0
            );
        END IF;
        INSERT INTO public.sub_chat_orchestration_children (
            id, orchestration_id, batch_id, child_chat_id, parent_chat_id, user_message_id, depth,
            dispatch_token_hash, state, spawn_kind, created_at, updated_at
        ) VALUES (
            gen_random_uuid(), orchestration, batch, ids[idx], parent_chat, messages[idx], depth,
            public.openmates_sco_token_hash(tokens[idx]), 'prepared', kinds[idx], now(), now()
        );
    END LOOP;
    UPDATE public.sub_chat_orchestrations AS entry
       SET descendant_count = root.descendant_count + total,
           research_stage = CASE WHEN verifier THEN 'verification_running' ELSE entry.research_stage END,
           verifier_batch_id = CASE WHEN verifier THEN batch ELSE entry.verifier_batch_id END,
           research_batch_id = CASE WHEN NOT verifier AND coalesce(root.research_stage, '') <> ''
                                    THEN batch ELSE entry.research_batch_id END,
           version = root.version + 1, updated_at = now()
     WHERE entry.id = orchestration;
    RETURN jsonb_build_object('orchestration_id', orchestration, 'batch_id', batch, 'prepared', true,
                              'idempotent', false, 'depth', depth, 'child_chat_ids', to_jsonb(ids));
END;
$f$;

CREATE FUNCTION public.openmates_sco_transition_child(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; child_chat uuid; new_state text;
    root public.sub_chat_orchestrations%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    batch public.sub_chat_orchestration_batches%ROWTYPE;
    batch_done boolean := false; terminal integer; released bigint; released_rows integer;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'child_chat_id', 'state']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    child_chat := public.openmates_sco_uuid(body -> 'child_chat_id', 'invalid_child_chat_id');
    new_state := public.openmates_sco_str(body -> 'state', 'invalid_child_state', 24);
    IF new_state NOT IN ('dispatched', 'running', 'completed', 'failed', 'cancelled') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_child_state');
    END IF;
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO child FROM public.sub_chat_orchestration_children AS entry
     WHERE entry.orchestration_id = orchestration AND entry.child_chat_id = child_chat FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(404, 'child_not_found'); END IF;
    IF child.state = new_state THEN
        SELECT * INTO batch FROM public.sub_chat_orchestration_batches AS entry
         WHERE entry.id = child.batch_id AND entry.orchestration_id = orchestration;
        RETURN jsonb_build_object('child_chat_id', child_chat, 'state', new_state, 'transitioned', false,
            'batch_id', child.batch_id, 'batch_complete', FOUND AND batch.terminal_count = batch.child_count);
    END IF;
    IF child.state IN ('completed', 'failed', 'cancelled') THEN
        PERFORM public.openmates_sco_fail(409, 'child_already_terminal');
    END IF;
    UPDATE public.sub_chat_orchestration_children AS entry
       SET state = new_state, updated_at = now(),
           dispatched_at = CASE WHEN new_state = 'dispatched' THEN now() ELSE entry.dispatched_at END,
           terminal_at = CASE WHEN new_state IN ('completed', 'failed', 'cancelled') THEN now() ELSE entry.terminal_at END
     WHERE entry.id = child.id AND entry.state = child.state;
    IF new_state IN ('completed', 'failed', 'cancelled') THEN
        SELECT * INTO batch FROM public.sub_chat_orchestration_batches AS entry
         WHERE entry.id = child.batch_id AND entry.orchestration_id = orchestration FOR UPDATE;
        IF NOT FOUND THEN PERFORM public.openmates_sco_fail(500, 'batch_not_found'); END IF;
        terminal := batch.terminal_count + 1;
        batch_done := terminal = batch.child_count;
        UPDATE public.sub_chat_orchestration_batches AS entry
           SET terminal_count = terminal, updated_at = now() WHERE entry.id = batch.id;
        IF new_state IN ('failed', 'cancelled') THEN
            SELECT coalesce(sum(coalesce(held.actual_credits, held.quoted_credits)), 0), count(*)
              INTO released, released_rows
              FROM (SELECT entry.actual_credits, entry.quoted_credits
                      FROM public.sub_chat_orchestration_operations AS entry
                     WHERE entry.orchestration_id = orchestration AND entry.actual_chat_id = child_chat
                       AND entry.state = 'reserved' FOR UPDATE) AS held;
            IF released_rows > 0 THEN
                UPDATE public.sub_chat_orchestrations AS entry
                   SET reserved_credits = greatest(root.reserved_credits - released, 0),
                       version = root.version + 1, updated_at = now()
                 WHERE entry.id = root.id;
                UPDATE public.sub_chat_orchestration_operations AS entry
                   SET state = 'failed', actual_credits = 0, updated_at = now(), settled_at = now()
                 WHERE entry.orchestration_id = orchestration AND entry.actual_chat_id = child_chat
                   AND entry.state = 'reserved';
            END IF;
        END IF;
    END IF;
    RETURN jsonb_build_object('child_chat_id', child_chat, 'state', new_state, 'transitioned', true,
                              'batch_id', child.batch_id, 'batch_complete', batch_done);
END;
$f$;

CREATE FUNCTION public.openmates_sco_claim_child(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; child_chat uuid; token_hash text; task uuid;
    root public.sub_chat_orchestrations%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'child_chat_id', 'dispatch_token', 'inference_task_id', 'is_continuation']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    child_chat := public.openmates_sco_uuid(body -> 'child_chat_id', 'invalid_child_chat_id');
    token_hash := public.openmates_sco_token_hash(public.openmates_sco_str(body -> 'dispatch_token', 'invalid_dispatch_token', 255));
    task := public.openmates_sco_uuid(body -> 'inference_task_id', 'invalid_inference_task_id');
    IF jsonb_typeof(body -> 'is_continuation') IS DISTINCT FROM 'boolean' THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_continuation_state');
    END IF;
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    IF root.status <> 'active' OR root.expires_at <= now() THEN
        PERFORM public.openmates_sco_fail(409, 'orchestration_not_active');
    END IF;
    SELECT * INTO child FROM public.sub_chat_orchestration_children AS entry
     WHERE entry.orchestration_id = orchestration AND entry.child_chat_id = child_chat FOR UPDATE;
    IF NOT FOUND OR child.dispatch_token_hash IS DISTINCT FROM token_hash THEN
        PERFORM public.openmates_sco_fail(404, 'child_dispatch_not_found');
    END IF;
    IF child.inference_task_id IS NOT NULL THEN
        IF body -> 'is_continuation' = 'true'::jsonb AND child.state = 'running' THEN
            RETURN jsonb_build_object('child_chat_id', child_chat, 'depth', child.depth, 'state', child.state,
                                      'claimed', true, 'continuation', true);
        END IF;
        IF child.inference_task_id <> task THEN PERFORM public.openmates_sco_fail(409, 'child_already_claimed'); END IF;
        RETURN jsonb_build_object('child_chat_id', child_chat, 'depth', child.depth, 'state', child.state, 'claimed', false);
    END IF;
    IF child.state NOT IN ('prepared', 'dispatched') THEN
        PERFORM public.openmates_sco_fail(409, 'child_not_claimable');
    END IF;
    UPDATE public.sub_chat_orchestration_children AS entry
       SET state = 'running', inference_task_id = task,
           dispatched_at = coalesce(entry.dispatched_at, now()), updated_at = now()
     WHERE entry.id = child.id AND entry.state = child.state;
    RETURN jsonb_build_object('child_chat_id', child_chat, 'depth', child.depth, 'state', 'running', 'claimed', true);
END;
$f$;

CREATE FUNCTION public.openmates_sco_transition_root(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; new_state text; released bigint := 0;
    root public.sub_chat_orchestrations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id', 'state']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    new_state := public.openmates_sco_str(body -> 'state', 'invalid_root_state', 24);
    IF new_state NOT IN ('completed', 'failed', 'cancelled', 'expired') THEN
        PERFORM public.openmates_sco_fail(400, 'invalid_root_state');
    END IF;
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    IF root.status = new_state THEN
        RETURN public.openmates_sco_root_json(root) || jsonb_build_object('transitioned', false);
    END IF;
    IF root.status IN ('completed', 'failed', 'cancelled', 'expired') THEN
        PERFORM public.openmates_sco_fail(409, 'root_already_terminal');
    END IF;
    IF new_state IN ('failed', 'cancelled', 'expired') THEN
        SELECT coalesce(sum(coalesce(held.actual_credits, held.quoted_credits)), 0) INTO released
          FROM (SELECT entry.actual_credits, entry.quoted_credits
                  FROM public.sub_chat_orchestration_operations AS entry
                 WHERE entry.orchestration_id = orchestration AND entry.state = 'reserved' FOR UPDATE) AS held;
        UPDATE public.sub_chat_orchestration_operations AS entry
           SET state = 'failed', actual_credits = 0, updated_at = now(), settled_at = now()
         WHERE entry.orchestration_id = orchestration AND entry.state = 'reserved';
    END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET status = new_state, terminal_at = now(), updated_at = now(), version = root.version + 1,
           reserved_credits = greatest(root.reserved_credits - released, 0)
     WHERE entry.id = orchestration RETURNING * INTO root;
    RETURN public.openmates_sco_root_json(root) || jsonb_build_object('transitioned', true);
END;
$f$;

CREATE FUNCTION public.openmates_sco_claim_parent_continuation(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    body jsonb; orchestration uuid; owner_hash text; batch_id uuid; task uuid; stage text; successful boolean;
    root public.sub_chat_orchestrations%ROWTYPE;
    batch public.sub_chat_orchestration_batches%ROWTYPE;
    verifier_child public.sub_chat_orchestration_children%ROWTYPE;
    result jsonb;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id', 'batch_id']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    batch_id := public.openmates_sco_uuid(body -> 'batch_id', 'invalid_batch_id');
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO batch FROM public.sub_chat_orchestration_batches AS entry
     WHERE entry.id = batch_id AND entry.orchestration_id = orchestration FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(404, 'batch_not_found'); END IF;
    IF batch.terminal_count <> batch.child_count THEN PERFORM public.openmates_sco_fail(409, 'batch_not_terminal'); END IF;
    task := coalesce(batch.continuation_task_id, gen_random_uuid());
    IF batch.continuation_task_id IS NULL THEN
        UPDATE public.sub_chat_orchestration_batches AS entry
           SET continuation_claimed = true, continuation_claimed_at = now(),
               continuation_task_id = task, updated_at = now()
         WHERE entry.id = batch.id;
    END IF;
    stage := root.research_stage;
    IF coalesce(stage, '') <> '' AND batch.parent_depth = 0 THEN
        IF root.status <> 'active' OR root.expires_at <= now() THEN
            PERFORM public.openmates_sco_fail(409, 'orchestration_not_active');
        END IF;
        SELECT count(*) = batch.child_count AND bool_and(entry.state = 'completed') INTO successful
          FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration AND entry.batch_id = batch_id;
        successful := coalesce(successful, false);
        IF batch_id = root.research_batch_id AND stage = 'research' THEN
            stage := CASE WHEN successful THEN 'synthesis' ELSE 'failed' END;
        ELSIF batch_id = root.verifier_batch_id AND stage = 'verification_running' THEN
            stage := CASE WHEN successful THEN 'synthesis' ELSE 'failed' END;
        ELSIF batch_id IS DISTINCT FROM root.research_batch_id AND batch_id IS DISTINCT FROM root.verifier_batch_id THEN
            PERFORM public.openmates_sco_fail(409, 'research_batch_mismatch');
        END IF;
        IF stage IS DISTINCT FROM root.research_stage THEN
            UPDATE public.sub_chat_orchestrations AS entry
               SET research_stage = stage, updated_at = now(), version = root.version + 1
             WHERE entry.id = root.id;
        END IF;
    END IF;
    IF stage = 'verification_running' THEN
        SELECT * INTO verifier_child FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration
           AND entry.child_chat_id = public.openmates_sco_verifier_id(root, 'child');
    END IF;
    result := jsonb_build_object(
        'batch_id', batch_id, 'continuation_task_id', task,
        'dispatch_required', batch.continuation_dispatched_at IS NULL
            AND NOT (stage = 'synthesis' AND root.verifier_batch_id IS NOT NULL AND batch_id = root.research_batch_id),
        'research_stage', stage, 'verifier_batch_id', root.verifier_batch_id,
        'verifier_child_state', CASE WHEN stage = 'verification_running' AND verifier_child.id IS NOT NULL
                                     THEN verifier_child.state ELSE NULL END,
        'research_batch_id', root.research_batch_id,
        'root_chat_id', root.root_chat_id, 'root_turn_id', root.root_turn_id);
    IF stage IN ('verification_due', 'verification_running') THEN
        result := result || jsonb_build_object('verifier_batch_id', public.openmates_sco_verifier_id(root, 'batch'),
                                               'verifier_child_id', public.openmates_sco_verifier_id(root, 'child'));
    END IF;
    RETURN result;
END;
$f$;

CREATE FUNCTION public.openmates_sco_fail_research_verification(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; batch_id uuid; task uuid;
    root public.sub_chat_orchestrations%ROWTYPE;
    batch public.sub_chat_orchestration_batches%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'batch_id', 'continuation_task_id']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    batch_id := public.openmates_sco_uuid(body -> 'batch_id', 'invalid_batch_id');
    task := public.openmates_sco_uuid(body -> 'continuation_task_id', 'invalid_continuation_task_id');
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO batch FROM public.sub_chat_orchestration_batches AS entry
     WHERE entry.id = batch_id AND entry.orchestration_id = orchestration;
    IF coalesce(root.research_stage, '') = '' OR NOT FOUND OR NOT batch.continuation_claimed
       OR batch.continuation_task_id IS DISTINCT FROM task
       OR (batch_id IS DISTINCT FROM root.research_batch_id AND batch_id IS DISTINCT FROM root.verifier_batch_id) THEN
        PERFORM public.openmates_sco_fail(409, 'verification_claim_required');
    END IF;
    IF root.verifier_batch_id IS NOT NULL AND batch_id = root.research_batch_id THEN
        SELECT * INTO child FROM public.sub_chat_orchestration_children AS entry
         WHERE entry.orchestration_id = orchestration
           AND entry.child_chat_id = public.openmates_sco_verifier_id(root, 'child');
        IF FOUND AND child.state IN ('running', 'completed') THEN
            PERFORM public.openmates_sco_fail(409, 'verification_already_running');
        END IF;
        IF FOUND AND child.state NOT IN ('failed', 'cancelled') THEN
            UPDATE public.sub_chat_orchestration_children AS entry
               SET state = 'failed', terminal_at = now(), updated_at = now() WHERE entry.id = child.id;
            UPDATE public.sub_chat_orchestration_batches AS entry
               SET terminal_count = 1, updated_at = now() WHERE entry.id = root.verifier_batch_id;
        END IF;
    END IF;
    UPDATE public.sub_chat_orchestrations AS entry
       SET research_stage = 'failed', updated_at = now(), version = root.version + 1 WHERE entry.id = orchestration;
    RETURN jsonb_build_object('research_stage', 'failed');
END;
$f$;

CREATE FUNCTION public.openmates_sco_mark_parent_continuation_dispatched(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text; batch_id uuid; task uuid;
    root public.sub_chat_orchestrations%ROWTYPE;
    batch public.sub_chat_orchestration_batches%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id',
        'batch_id', 'continuation_task_id']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    batch_id := public.openmates_sco_uuid(body -> 'batch_id', 'invalid_batch_id');
    task := public.openmates_sco_uuid(body -> 'continuation_task_id', 'invalid_continuation_task_id');
    root := public.openmates_sco_locked_root(orchestration, owner_hash);
    SELECT * INTO batch FROM public.sub_chat_orchestration_batches AS entry
     WHERE entry.id = batch_id AND entry.orchestration_id = orchestration FOR UPDATE;
    IF NOT FOUND OR batch.continuation_task_id IS DISTINCT FROM task THEN
        PERFORM public.openmates_sco_fail(404, 'continuation_claim_not_found');
    END IF;
    IF batch.continuation_dispatched_at IS NOT NULL THEN
        RETURN jsonb_build_object('batch_id', batch_id, 'dispatched', false, 'idempotent', true);
    END IF;
    UPDATE public.sub_chat_orchestration_batches AS entry
       SET continuation_dispatched_at = now(), updated_at = now() WHERE entry.id = batch.id;
    RETURN jsonb_build_object('batch_id', batch_id, 'dispatched', true, 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_sco_get_root_state(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    body jsonb; orchestration uuid; owner_hash text;
    root public.sub_chat_orchestrations%ROWTYPE;
BEGIN
    body := public.openmates_sco_body(input, ARRAY['protocol_version', 'orchestration_id', 'hashed_user_id']);
    orchestration := public.openmates_sco_uuid(body -> 'orchestration_id', 'invalid_orchestration_id');
    owner_hash := public.openmates_sco_str(body -> 'hashed_user_id', 'invalid_owner', 128);
    SELECT * INTO root FROM public.sub_chat_orchestrations AS entry
     WHERE entry.id = orchestration AND entry.hashed_user_id = owner_hash;
    IF NOT FOUND THEN PERFORM public.openmates_sco_fail(404, 'orchestration_not_found'); END IF;
    RETURN public.openmates_sco_root_json(root);
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_sco_fail(integer, text), public.openmates_sco_body(jsonb, text[]),
    public.openmates_sco_str(jsonb, text, integer), public.openmates_sco_int(jsonb, text),
    public.openmates_sco_uuid(jsonb, text), public.openmates_sco_spawn_kind(jsonb),
    public.openmates_sco_token_hash(text),
    public.openmates_sco_verifier_id(public.sub_chat_orchestrations, text),
    public.openmates_sco_root_json(public.sub_chat_orchestrations),
    public.openmates_sco_locked_root(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION
    public.openmates_sco_health_check(jsonb), public.openmates_sco_create_root(jsonb),
    public.openmates_sco_approve_root_limits(jsonb), public.openmates_sco_prepare_batch(jsonb),
    public.openmates_sco_transition_child(jsonb), public.openmates_sco_claim_child(jsonb),
    public.openmates_sco_transition_root(jsonb), public.openmates_sco_claim_parent_continuation(jsonb),
    public.openmates_sco_fail_research_verification(jsonb),
    public.openmates_sco_mark_parent_continuation_dispatched(jsonb), public.openmates_sco_get_root_state(jsonb)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    public.openmates_sco_health_check(jsonb), public.openmates_sco_create_root(jsonb),
    public.openmates_sco_approve_root_limits(jsonb), public.openmates_sco_prepare_batch(jsonb),
    public.openmates_sco_transition_child(jsonb), public.openmates_sco_claim_child(jsonb),
    public.openmates_sco_transition_root(jsonb), public.openmates_sco_claim_parent_continuation(jsonb),
    public.openmates_sco_fail_research_verification(jsonb),
    public.openmates_sco_mark_parent_continuation_dispatched(jsonb), public.openmates_sco_get_root_state(jsonb)
    TO om_data_sub_chat_orchestration;
GRANT USAGE ON SCHEMA public TO om_data_sub_chat_orchestration;
