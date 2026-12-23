SET LOCAL search_path TO pg_catalog;

DO $account_safety$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_safety'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account safety role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_safety') IS NULL THEN
        CREATE ROLE om_data_account_safety NOLOGIN NOINHERIT;
    END IF;
END;
$account_safety$;

-- Safety-strike suspension state and the account status. The role has no table
-- privileges: the definer function below is its only door. Its allow-list holds the
-- safety_* columns, last_opened and status, and status accepts only 'suspended', the
-- one value callers write (fail-closed signup rollback, retired test accounts). It
-- excludes credentials, wrappers, roles, vault keys, the admin flag, email and billing.
GRANT USAGE ON SCHEMA public TO om_data_account_safety;
CREATE FUNCTION public.openmates_patch_account_safety(target uuid, supplied json)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $patch$
DECLARE
    fields text[];
    assignments text;
    saved uuid;
    json_field text;
    changes jsonb := supplied::jsonb;
    delta_overrides jsonb := '{}'::jsonb;
BEGIN
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' OR changes = '{}'::jsonb THEN
        RAISE EXCEPTION 'Account safety patch must contain fields' USING ERRCODE = '22023';
    END IF;
    -- JSON has no integer type: Directus reads 3.0 as 3, so integral numbers store as integers.
    changes := public.openmates_json_integral_numbers(changes);
    SELECT array_agg(field ORDER BY field), string_agg(format('%1$I = patch.%1$I', field), ', ' ORDER BY field)
    INTO fields, assignments
    FROM jsonb_object_keys(changes) AS field;
    IF EXISTS (
        SELECT 1 FROM unnest(fields) AS field
        WHERE NOT EXISTS (
            SELECT 1 FROM pg_attribute AS column_info
            WHERE column_info.attrelid = 'public.directus_users'::regclass
              AND column_info.attname = field AND column_info.attnum > 0 AND NOT column_info.attisdropped
        )
    ) THEN
        RAISE EXCEPTION 'Unknown account field' USING ERRCODE = '22023';
    END IF;
    IF NOT fields <@ ARRAY[
        'safety_suspension_state', 'safety_suspended_until', 'safety_suspension_category',
        'safety_suspension_started_at', 'safety_flagged_message_ids', 'safety_decision',
        'safety_review_reminded_at', 'safety_suspension_closed_at', 'status', 'last_opened'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    IF changes ? 'status' AND changes -> 'status' IS DISTINCT FROM '"suspended"'::jsonb THEN
        RAISE EXCEPTION 'This workload may only suspend an account' USING ERRCODE = '42501';
    END IF;
    -- Callers may serialize these JSON fields before calling Directus. Keep the
    -- database JSON value and the audit delta shape the Directus path produces.
    FOREACH json_field IN ARRAY ARRAY['safety_flagged_message_ids', 'safety_decision']
    LOOP
        IF changes ? json_field AND NOT EXISTS (
            SELECT 1 FROM public.directus_fields
            WHERE collection = 'directus_users' AND field = json_field
              AND 'cast-json' = ANY(string_to_array(special, ','))
        ) THEN
            CASE json_typeof(supplied -> json_field)
            WHEN 'object', 'array' THEN
                delta_overrides := delta_overrides || jsonb_build_object(
                    json_field, public.openmates_compact_account_delta_json(supplied -> json_field)
                );
            WHEN 'string' THEN
                delta_overrides := delta_overrides || jsonb_build_object(json_field, supplied ->> json_field);
            ELSE NULL;
            END CASE;
        END IF;
        IF jsonb_typeof(changes -> json_field) = 'string' THEN
            changes := jsonb_set(changes, ARRAY[json_field], (changes ->> json_field)::jsonb);
        END IF;
    END LOOP;
    -- Directus records the request value in the revision delta. A number written
    -- to a text column (storage_used_bytes) is stored as text, so the delta keeps
    -- the number the caller sent instead of the stored text form.
    FOR json_field IN
        SELECT change.key FROM jsonb_each(changes) AS change
        JOIN information_schema.columns AS col
          ON col.table_schema = 'public' AND col.table_name = 'directus_users' AND col.column_name = change.key
        WHERE jsonb_typeof(change.value) = 'number'
          AND col.data_type IN ('character varying', 'text', 'character')
          AND NOT delta_overrides ? change.key
    LOOP
        delta_overrides := delta_overrides || jsonb_build_object(json_field, changes -> json_field);
    END LOOP;
    EXECUTE format(
        'UPDATE public.directus_users AS account SET %s
         FROM jsonb_populate_record(NULL::public.directus_users, $2) AS patch
         WHERE account.id = $1 RETURNING account.id',
        assignments
    ) INTO saved USING target, changes;
    IF saved IS NULL THEN RETURN false; END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, delta_overrides);
    RETURN true;
END;
$patch$;
REVOKE ALL ON FUNCTION public.openmates_patch_account_safety(uuid, json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_patch_account_safety(uuid, json)
    TO om_data_account_safety;
