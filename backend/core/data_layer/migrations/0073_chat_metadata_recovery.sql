SET LOCAL search_path TO pg_catalog;

-- Sealed generated chat metadata jobs (create, list, admitted, claim, persist).
-- Reproduces chat-recovery-transaction metadataOperations. Sealed payloads and
-- encrypted metadata stay opaque; request shape and clock checks run in Rust.
DO $metadata_recovery$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_metadata_recovery'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing metadata recovery role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_metadata_recovery') IS NULL THEN
        CREATE ROLE om_data_chat_metadata_recovery NOLOGIN NOINHERIT;
    END IF;
END;
$metadata_recovery$;

CREATE FUNCTION public.openmates_metadata_job_summary(job public.chat_metadata_recovery_jobs)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $summary$
    SELECT jsonb_build_object('job_id', job.id, 'chat_id', job.chat_id, 'task_id', job.task_id,
        'stage', job.stage, 'chat_key_version', job.chat_key_version, 'state', job.state);
$summary$;
REVOKE ALL ON FUNCTION public.openmates_metadata_job_summary(public.chat_metadata_recovery_jobs) FROM PUBLIC;

-- Mirrors owned(): job owner, chat lock, job lock, key binding and expiry.
CREATE FUNCTION public.openmates_lock_metadata_job(
    job_key uuid, actor_hash text, OUT job public.chat_metadata_recovery_jobs,
    OUT chat public.chats, OUT preflight public.chat_turn_preflights
) RETURNS record
LANGUAGE plpgsql SET search_path = pg_catalog
AS $lock$
BEGIN
    SELECT * INTO job FROM public.chat_metadata_recovery_jobs WHERE id = job_key;
    IF NOT FOUND OR job.hashed_user_id IS DISTINCT FROM actor_hash THEN
        RAISE EXCEPTION 'metadata_job_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO chat FROM public.chats WHERE id = job.chat_id FOR UPDATE;
    IF NOT FOUND OR chat.hashed_user_id IS DISTINCT FROM job.hashed_user_id THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO job FROM public.chat_metadata_recovery_jobs WHERE id = job_key FOR UPDATE;
    IF NOT FOUND OR nullif(chat.hashed_team_id, '') IS NOT NULL THEN
        RAISE EXCEPTION 'metadata_job_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = job.preflight_id;
    IF NOT FOUND OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.hashed_user_id IS DISTINCT FROM job.hashed_user_id
       OR preflight.chat_id IS DISTINCT FROM job.chat_id
       OR preflight.chat_key_version IS DISTINCT FROM job.chat_key_version
       OR chat.encrypted_chat_key IS DISTINCT FROM preflight.wrapped_chat_key THEN
        RAISE EXCEPTION 'metadata_key_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF job.state = 'AVAILABLE' AND job.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'metadata_job_expired' USING ERRCODE = 'OM410';
    END IF;
END;
$lock$;
REVOKE ALL ON FUNCTION public.openmates_lock_metadata_job(uuid,text) FROM PUBLIC;

CREATE FUNCTION public.openmates_write_chat_metadata_recovery(operation text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
DECLARE
    actor_hash text := input ->> 'hashed_user_id';
    job_key uuid := (input ->> 'job_id')::uuid;
    chat_key uuid := (input ->> 'chat_id')::uuid;
    task_key uuid := (input ->> 'task_id')::uuid;
    job public.chat_metadata_recovery_jobs%ROWTYPE;
    existing public.chat_metadata_recovery_jobs%ROWTYPE;
    first_sibling public.chat_metadata_recovery_jobs%ROWTYPE;
    chat public.chats%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    locked record;
    fields jsonb;
    generated timestamptz;
    now_ts timestamptz := statement_timestamp();
    now_seconds integer := floor(extract(epoch FROM statement_timestamp()));
    updates jsonb := '{}'::jsonb;
    encrypted jsonb;
    field text;
    required_field text;
    baseline jsonb;
    prior jsonb[];
    sibling public.chat_metadata_recovery_jobs;
    later_committed boolean := false;
    newer_turn boolean;
    applied boolean;
    metadata_version integer;
    title_version integer;
    next_state text;
    current_value text;
    matches_prior boolean;
BEGIN
    IF operation NOT IN ('create_metadata_job','list_metadata_jobs','metadata_job_admitted',
                         'claim_metadata_job','persist_metadata_job')
       OR actor_hash IS NULL OR octet_length(actor_hash) NOT BETWEEN 1 AND 64 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;

    IF operation = 'list_metadata_jobs' THEN
        RETURN jsonb_build_object('jobs', (SELECT coalesce(jsonb_agg(public.openmates_metadata_job_summary(listed)
            ORDER BY listed.created_at, listed.id), '[]'::jsonb)
            FROM (SELECT * FROM public.chat_metadata_recovery_jobs AS row
                  WHERE row.hashed_user_id = actor_hash AND row.state = 'AVAILABLE' AND row.expires_at > clock_timestamp()
                  ORDER BY row.created_at, row.id LIMIT 100) AS listed));
    END IF;

    IF operation = 'metadata_job_admitted' THEN
        RETURN jsonb_build_object('admitted', EXISTS (SELECT 1 FROM public.chat_metadata_recovery_jobs AS row
            WHERE row.hashed_user_id = actor_hash AND row.chat_id = chat_key AND row.task_id = task_key
              AND row.expires_at > clock_timestamp()));
    END IF;

    IF operation = 'claim_metadata_job' THEN
        locked := public.openmates_lock_metadata_job(job_key, actor_hash);
        job := locked.job;
        RETURN public.openmates_metadata_job_summary(job) || CASE WHEN job.state = 'AVAILABLE'
            THEN jsonb_build_object('sealed_payload', job.sealed_payload, 'encrypted_fields', job.encrypted_fields::jsonb)
            ELSE '{}'::jsonb END;
    END IF;

    IF operation = 'persist_metadata_job' THEN
        encrypted := input -> 'encrypted_metadata';
        locked := public.openmates_lock_metadata_job(job_key, actor_hash);
        job := locked.job; chat := locked.chat; preflight := locked.preflight;
        IF (input ->> 'chat_key_version')::integer IS DISTINCT FROM job.chat_key_version
           OR input ->> 'wrapped_chat_key' IS DISTINCT FROM preflight.wrapped_chat_key THEN
            RAISE EXCEPTION 'metadata_key_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF job.state <> 'AVAILABLE' THEN
            RETURN public.openmates_metadata_job_summary(job) || jsonb_build_object(
                'versions', jsonb_build_object('metadata_v', coalesce(job.committed_metadata_v, chat.metadata_v, 0),
                    'title_v', coalesce(job.committed_title_v, chat.title_v, 0)),
                'encrypted_metadata', coalesce(job.committed_fields::jsonb, '{}'::jsonb));
        END IF;
        IF jsonb_array_length(job.encrypted_fields::jsonb) <> (SELECT count(*) FROM jsonb_object_keys(encrypted)) THEN
            RAISE EXCEPTION 'invalid_metadata_fields' USING ERRCODE = 'OM400';
        END IF;
        FOR required_field IN SELECT jsonb_array_elements_text(job.encrypted_fields::jsonb) LOOP
            IF NOT encrypted ? required_field THEN
                RAISE EXCEPTION 'invalid_metadata_fields' USING ERRCODE = 'OM400';
            END IF;
        END LOOP;
        SELECT EXISTS (SELECT 1 FROM public.chat_turn_preflights AS other
            WHERE other.chat_id = job.chat_id AND other.hashed_user_id = job.hashed_user_id
              AND other.deletion_invalidated_at IS NULL AND other.committed_messages_v > preflight.committed_messages_v)
        INTO newer_turn;
        baseline := job.baseline_fields::jsonb;
        prior := '{}';
        FOR sibling IN SELECT * FROM public.chat_metadata_recovery_jobs AS row
            WHERE row.chat_id = job.chat_id AND row.preflight_id = job.preflight_id AND row.hashed_user_id = job.hashed_user_id LOOP
            IF sibling.state <> 'TERMINAL' THEN CONTINUE; END IF;
            IF sibling.generated_at > job.generated_at
               OR (sibling.generated_at = job.generated_at AND sibling.sequence > job.sequence) THEN
                later_committed := true;
            ELSIF job.stage = 'initial' AND sibling.stage = 'postprocessing' THEN
                later_committed := true;
            ELSE
                prior := prior || coalesce(sibling.committed_fields::jsonb, '{}'::jsonb);
            END IF;
        END LOOP;
        IF NOT newer_turn AND NOT later_committed AND job.baseline_metadata_v <= job.source_metadata_v THEN
            FOR field IN SELECT jsonb_object_keys(encrypted) LOOP
                current_value := to_jsonb(chat) ->> field;
                matches_prior := EXISTS (SELECT 1 FROM unnest(prior) AS prior_set(fields_row)
                    WHERE prior_set.fields_row ? field AND prior_set.fields_row ->> field IS NOT DISTINCT FROM current_value);
                IF (baseline ? field AND baseline ->> field IS NOT DISTINCT FROM current_value) OR matches_prior THEN
                    updates := updates || jsonb_build_object(field, encrypted -> field);
                END IF;
            END LOOP;
        END IF;
        applied := updates <> '{}'::jsonb;
        metadata_version := greatest(coalesce(chat.metadata_v, 0), coalesce(chat.title_v, 0)) + CASE WHEN applied THEN 1 ELSE 0 END;
        title_version := coalesce(chat.title_v, 0) + CASE WHEN updates ? 'encrypted_title' THEN 1 ELSE 0 END;
        IF applied THEN
            UPDATE public.chats SET
                encrypted_title = CASE WHEN updates ? 'encrypted_title' THEN updates ->> 'encrypted_title' ELSE encrypted_title END,
                encrypted_chat_summary = CASE WHEN updates ? 'encrypted_chat_summary' THEN updates ->> 'encrypted_chat_summary' ELSE encrypted_chat_summary END,
                encrypted_category = CASE WHEN updates ? 'encrypted_category' THEN updates ->> 'encrypted_category' ELSE encrypted_category END,
                encrypted_icon = CASE WHEN updates ? 'encrypted_icon' THEN updates ->> 'encrypted_icon' ELSE encrypted_icon END,
                metadata_v = metadata_version, title_v = title_version, updated_at = now_seconds
            WHERE id = chat.id AND hashed_user_id = job.hashed_user_id;
        END IF;
        next_state := CASE WHEN applied THEN 'TERMINAL' ELSE 'SUPERSEDED' END;
        UPDATE public.chat_metadata_recovery_jobs SET state = next_state, sealed_payload = NULL,
            sealed_payload_digest = NULL, committed_fields = updates, committed_metadata_v = metadata_version,
            committed_title_v = title_version, completed_at = now_ts,
            tombstone_expires_at = now_ts + interval '24 hours'
        WHERE id = job.id AND state = 'AVAILABLE';
        job.state := next_state;
        RETURN public.openmates_metadata_job_summary(job) || jsonb_build_object(
            'versions', jsonb_build_object('metadata_v', metadata_version, 'title_v', title_version),
            'encrypted_metadata', updates);
    END IF;

    -- create_metadata_job: fields were validated, sorted and de-duplicated by the caller.
    fields := input -> 'encrypted_fields';
    generated := (input ->> 'generated_at')::timestamptz;
    SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
    IF NOT FOUND OR chat.hashed_user_id IS DISTINCT FROM actor_hash OR nullif(chat.hashed_team_id, '') IS NOT NULL THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = (input ->> 'preflight_id')::uuid;
    IF NOT FOUND OR preflight.state NOT IN ('RUNNING','TERMINAL') OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.hashed_user_id IS DISTINCT FROM actor_hash OR preflight.chat_id IS DISTINCT FROM chat_key
       OR preflight.inference_task_id IS DISTINCT FROM (input ->> 'inference_task_id')::uuid
       OR preflight.chat_key_version IS DISTINCT FROM (input ->> 'chat_key_version')::integer
       OR chat.encrypted_chat_key IS DISTINCT FROM preflight.wrapped_chat_key THEN
        RAISE EXCEPTION 'metadata_inference_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF preflight.prepared_at IS NOT NULL AND generated < preflight.prepared_at THEN
        RAISE EXCEPTION 'invalid_metadata_generation' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO existing FROM public.chat_metadata_recovery_jobs WHERE id = job_key;
    IF FOUND THEN
        IF existing.hashed_user_id IS DISTINCT FROM actor_hash OR existing.chat_id IS DISTINCT FROM chat_key
           OR existing.task_id IS DISTINCT FROM task_key
           OR existing.inference_task_id IS DISTINCT FROM (input ->> 'inference_task_id')::uuid
           OR existing.preflight_id IS DISTINCT FROM (input ->> 'preflight_id')::uuid
           OR existing.chat_key_version IS DISTINCT FROM (input ->> 'chat_key_version')::integer
           OR existing.stage IS DISTINCT FROM input ->> 'stage'
           OR existing.generated_at IS DISTINCT FROM generated
           OR existing.encrypted_fields::jsonb IS DISTINCT FROM fields THEN
            RAISE EXCEPTION 'metadata_job_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN public.openmates_metadata_job_summary(existing);
    END IF;
    SELECT * INTO first_sibling FROM public.chat_metadata_recovery_jobs AS row
    WHERE row.preflight_id = (input ->> 'preflight_id')::uuid AND row.chat_id = chat_key AND row.hashed_user_id = actor_hash
    ORDER BY row.created_at, row.id LIMIT 1;
    INSERT INTO public.chat_metadata_recovery_jobs (id, hashed_user_id, chat_id, task_id, inference_task_id,
        preflight_id, chat_key_version, sequence, stage, encrypted_fields, sealed_payload, sealed_payload_digest,
        baseline_fields, baseline_metadata_v, source_metadata_v, state, generated_at, created_at, expires_at)
    VALUES (job_key, actor_hash, chat_key, task_key, (input ->> 'inference_task_id')::uuid,
        (input ->> 'preflight_id')::uuid, (input ->> 'chat_key_version')::integer,
        coalesce((SELECT max(row.sequence) FROM public.chat_metadata_recovery_jobs AS row
                  WHERE row.preflight_id = (input ->> 'preflight_id')::uuid AND row.chat_id = chat_key
                    AND row.hashed_user_id = actor_hash), 0) + 1,
        input ->> 'stage', fields, input ->> 'sealed_payload',
        encode(public.digest(convert_to(input ->> 'sealed_payload', 'UTF8'), 'sha256'), 'hex'),
        CASE WHEN first_sibling.id IS NOT NULL THEN first_sibling.baseline_fields::jsonb
             ELSE jsonb_build_object('encrypted_title', chat.encrypted_title,
                'encrypted_chat_summary', chat.encrypted_chat_summary,
                'encrypted_category', chat.encrypted_category, 'encrypted_icon', chat.encrypted_icon) END,
        coalesce(first_sibling.baseline_metadata_v, greatest(coalesce(chat.metadata_v, 0), coalesce(chat.title_v, 0))),
        coalesce(first_sibling.source_metadata_v, (input ->> 'source_metadata_v')::integer),
        'AVAILABLE', generated, now_ts, generated + interval '7 days')
    RETURNING * INTO job;
    RETURN public.openmates_metadata_job_summary(job);
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_metadata_recovery(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_metadata_recovery(text,jsonb) TO om_data_chat_metadata_recovery;
GRANT USAGE ON SCHEMA public TO om_data_chat_metadata_recovery;
