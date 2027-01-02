SET LOCAL search_path TO pg_catalog;

-- The preferred model for voice calls gets its own nullable column.
ALTER TABLE public.directus_users
    ADD COLUMN IF NOT EXISTS default_ai_model_voice_call character varying(256);

-- default_ai_model_voice_call (null = automatic) joins the account allow-lists next to the
-- other default model preferences. Same function bodies as 0105 plus the one field.

CREATE OR REPLACE FUNCTION public.openmates_patch_account_security_metadata(target uuid, supplied json)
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
        RAISE EXCEPTION 'Account security metadata patch must contain fields' USING ERRCODE = '22023';
    END IF;
    -- JSON has no integer type: Directus reads 3.0 as 3, so integral numbers store as integers.
    changes := public.openmates_json_integral_numbers(changes);
    SELECT array_agg(field ORDER BY field), string_agg(format('%1$I = patch.%1$I', field), ', ' ORDER BY field)
    INTO fields, assignments
    FROM jsonb_object_keys(changes) AS field;
    IF NOT fields <@ ARRAY[
        'hashed_email', 'user_email_salt', 'encrypted_email_address', 'encrypted_email_with_master_key',
        'encrypted_notification_email', 'encrypted_settings', 'lookup_hashes', 'credential_lookup_hashes',
        'encrypted_tfa_secret', 'encrypted_tfa_app_name', 'tfa_backup_codes_hashes', 'tfa_last_used',
        'consent_tfa_safely_stored_timestamp', 'consent_recovery_key_stored_timestamp', 'connected_devices',
        'last_opened', 'signup_completed', 'learning_mode_enabled', 'learning_mode_failed_attempts',
        'email_notifications_enabled', 'email_notification_preferences',
        'email_notification_preference_choices', 'backup_reminder_interval_days',
        'e2b_upload_consent_v1', 'e2b_upload_consent_v1_at', 'e2b_upload_consent_v2',
        'e2b_upload_consent_v2_at', 'voice_processing_ack_v3_at', 'last_export_at',
        'push_notification_enabled', 'push_notification_subscription',
        'push_notification_preferences', 'push_notification_banner_shown', 'storage_used_bytes',
        'default_ai_model_simple', 'default_ai_model_complex', 'default_ai_model_most_demanding',
        'default_ai_model_voice_call',
        'consent_withdrawal_waiver_timestamp',
        'consent_mates_default_settings', 'consent_privacy_and_apps_default_settings', 'default_app_skill_models',
        'ui_font',
        'backup_reminder_dismissed_at', 'learning_mode_activated_at', 'learning_mode_age_group',
        'learning_mode_collaborative_build', 'learning_mode_passcode_hash',
        'learning_mode_deactivation_blocked_until', 'storage_last_billed_at', 'storage_billing_failures',
        'voice_processing_ack_v2_at', 'voice_google_processing_ack_v1_at', 'debug_logging_opted_in',
        'console_log_forwarding_opted_out',
        'language', 'darkmode', 'timezone', 'last_online_timestamp', 'encrypted_username', 'hashed_username',
        'encrypted_profileimage_url', 'profile_image_s3_key', 'encrypted_profile_image_aes_key',
        'profile_image_aes_nonce', 'recommendations_enabled', 'follow_up_suggestions_enabled',
        'encrypted_hidden_demo_chats', 'encrypted_top_recommended_apps', 'auto_delete_chats_after_days'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    -- Callers may serialize these JSON fields before calling Directus. Keep the
    -- database JSON value and the audit delta shape the Directus path produces.
    FOREACH json_field IN ARRAY ARRAY[
        'lookup_hashes', 'credential_lookup_hashes', 'connected_devices',
        'email_notification_preferences', 'email_notification_preference_choices',
        'push_notification_preferences', 'default_app_skill_models'
    ]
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
    IF changes ? 'learning_mode_passcode_hash' THEN
        delta_overrides := delta_overrides || jsonb_build_object('learning_mode_passcode_hash', '**********');
    END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, delta_overrides);
    RETURN true;
END;
$patch$;


CREATE OR REPLACE FUNCTION public.openmates_patch_account_settings(target uuid, supplied json)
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
        RAISE EXCEPTION 'Account settings patch must contain fields' USING ERRCODE = '22023';
    END IF;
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
        'last_opened', 'signup_completed', 'learning_mode_enabled', 'learning_mode_failed_attempts',
        'email_notifications_enabled', 'email_notification_preferences',
        'email_notification_preference_choices', 'backup_reminder_interval_days',
        'e2b_upload_consent_v1', 'e2b_upload_consent_v1_at', 'e2b_upload_consent_v2',
        'e2b_upload_consent_v2_at', 'voice_processing_ack_v3_at', 'last_export_at',
        'push_notification_enabled', 'push_notification_subscription',
        'push_notification_preferences', 'push_notification_banner_shown', 'storage_used_bytes',
        'default_ai_model_simple', 'default_ai_model_complex', 'default_ai_model_most_demanding',
        'default_ai_model_voice_call',
        'consent_withdrawal_waiver_timestamp',
        'consent_mates_default_settings', 'consent_privacy_and_apps_default_settings', 'default_app_skill_models',
        'ui_font',
        'backup_reminder_dismissed_at', 'learning_mode_activated_at', 'learning_mode_age_group',
        'learning_mode_collaborative_build', 'learning_mode_passcode_hash',
        'learning_mode_deactivation_blocked_until', 'storage_last_billed_at', 'storage_billing_failures',
        'voice_processing_ack_v2_at', 'voice_google_processing_ack_v1_at', 'debug_logging_opted_in',
        'console_log_forwarding_opted_out',
        'language', 'darkmode', 'timezone', 'last_online_timestamp', 'encrypted_username', 'hashed_username',
        'encrypted_profileimage_url', 'profile_image_s3_key', 'encrypted_profile_image_aes_key',
        'profile_image_aes_nonce', 'recommendations_enabled', 'follow_up_suggestions_enabled',
        'encrypted_hidden_demo_chats', 'encrypted_top_recommended_apps', 'auto_delete_chats_after_days'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    -- Callers may serialize these JSON fields before calling Directus. Keep the
    -- database JSON value and the audit delta shape the Directus path produces.
    FOREACH json_field IN ARRAY ARRAY[
        'email_notification_preferences', 'email_notification_preference_choices',
        'push_notification_preferences', 'default_app_skill_models'
    ]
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
    IF changes ? 'learning_mode_passcode_hash' THEN
        delta_overrides := delta_overrides || jsonb_build_object('learning_mode_passcode_hash', '**********');
    END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, delta_overrides);
    RETURN true;
END;
$patch$;


CREATE OR REPLACE FUNCTION public.openmates_patch_account_billing(target uuid, supplied json)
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
        RAISE EXCEPTION 'Account billing patch must contain fields' USING ERRCODE = '22023';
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
        'encrypted_credit_balance', 'encrypted_gifted_credits_for_signup', 'gifted_credits_for_signup',
        'stripe_customer_id', 'stripe_subscription_id', 'subscription_status', 'subscription_credits',
        'subscription_currency', 'next_billing_date', 'encrypted_payment_method_id',
        'auto_topup_low_balance_enabled', 'auto_topup_low_balance_threshold',
        'auto_topup_low_balance_amount', 'auto_topup_low_balance_currency', 'encrypted_email_auto_topup',
        'encrypted_auto_topup_last_triggered', 'payment_tier', 'encrypted_current_month_spending_eur',
        'current_month_start_timestamp', 'chargeback_count', 'last_chargeback_date',
        'consecutive_months_without_chargeback', 'last_successful_payment_date',
        'encrypted_invoice_counter', 'is_test_account',
        'subscription_billing_day_preference',
        'last_opened', 'signup_completed', 'learning_mode_enabled', 'learning_mode_failed_attempts',
        'email_notifications_enabled', 'email_notification_preferences',
        'email_notification_preference_choices', 'backup_reminder_interval_days',
        'e2b_upload_consent_v1', 'e2b_upload_consent_v1_at', 'e2b_upload_consent_v2',
        'e2b_upload_consent_v2_at', 'voice_processing_ack_v3_at', 'last_export_at',
        'push_notification_enabled', 'push_notification_subscription',
        'push_notification_preferences', 'push_notification_banner_shown', 'storage_used_bytes',
        'default_ai_model_simple', 'default_ai_model_complex', 'default_ai_model_most_demanding',
        'default_ai_model_voice_call',
        'consent_withdrawal_waiver_timestamp',
        'consent_mates_default_settings', 'consent_privacy_and_apps_default_settings', 'default_app_skill_models',
        'ui_font',
        'backup_reminder_dismissed_at', 'learning_mode_activated_at', 'learning_mode_age_group',
        'learning_mode_collaborative_build', 'learning_mode_passcode_hash',
        'learning_mode_deactivation_blocked_until', 'storage_last_billed_at', 'storage_billing_failures',
        'voice_processing_ack_v2_at', 'voice_google_processing_ack_v1_at', 'debug_logging_opted_in',
        'console_log_forwarding_opted_out',
        'language', 'darkmode', 'timezone', 'last_online_timestamp', 'encrypted_username', 'hashed_username',
        'encrypted_profileimage_url', 'profile_image_s3_key', 'encrypted_profile_image_aes_key',
        'profile_image_aes_nonce', 'recommendations_enabled', 'follow_up_suggestions_enabled',
        'encrypted_hidden_demo_chats', 'encrypted_top_recommended_apps', 'auto_delete_chats_after_days'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    -- Callers may serialize these JSON fields before calling Directus. Keep the
    -- database JSON value and the audit delta shape the Directus path produces.
    FOREACH json_field IN ARRAY ARRAY[
        'email_notification_preferences', 'email_notification_preference_choices',
        'push_notification_preferences', 'default_app_skill_models'
    ]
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
    IF changes ? 'learning_mode_passcode_hash' THEN
        delta_overrides := delta_overrides || jsonb_build_object('learning_mode_passcode_hash', '**********');
    END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, delta_overrides);
    RETURN true;
END;
$patch$;

