SET LOCAL search_path TO pg_catalog;

DO $personal_refund$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_personal_refund'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing personal refund role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_personal_refund') IS NULL THEN
        CREATE ROLE om_data_personal_refund NOLOGIN NOINHERIT;
    END IF;
END;
$personal_refund$;

CREATE FUNCTION public.openmates_commit_personal_refund(
    refund_key text, account_id uuid, owner_hash text, refund_app text, refund_skill text,
    credits integer, expected_balance text, new_balance text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $refund$
DECLARE
    existing public.billing_refund_identities%ROWTYPE;
    balance text;
    refunded_at timestamptz;
BEGIN
    IF account_id IS NULL OR coalesce(octet_length(refund_key), 0) NOT BETWEEN 1 AND 255
       OR coalesce(octet_length(owner_hash), 0) NOT BETWEEN 1 AND 128
       OR coalesce(octet_length(refund_app), 0) NOT BETWEEN 1 AND 100
       OR coalesce(octet_length(refund_skill), 0) NOT BETWEEN 1 AND 100
       OR coalesce(octet_length(expected_balance), 0) NOT BETWEEN 1 AND 16384
       OR coalesce(octet_length(new_balance), 0) NOT BETWEEN 1 AND 16384
       OR credits IS NULL OR credits <= 0 THEN
        RAISE EXCEPTION 'Invalid personal refund' USING ERRCODE = '22023';
    END IF;

    -- Retain the exact old lock order. Recheck the refund after acquiring
    -- the user's balance lock in case another caller committed while we waited.
    SELECT * INTO existing FROM public.billing_refund_identities
        WHERE refund_id = refund_key FOR UPDATE;
    IF NOT FOUND THEN
        SELECT encrypted_credit_balance INTO balance FROM public.directus_users
            WHERE id = account_id FOR UPDATE;
        IF NOT FOUND THEN RETURN jsonb_build_object('error', 'billing_user_not_found'); END IF;
        SELECT * INTO existing FROM public.billing_refund_identities WHERE refund_id = refund_key;
        IF NOT FOUND THEN
            IF balance IS DISTINCT FROM expected_balance THEN
                RETURN jsonb_build_object('error', 'stale_credit_balance');
            END IF;
            UPDATE public.directus_users SET encrypted_credit_balance = new_balance
                WHERE id = account_id AND encrypted_credit_balance = expected_balance;
            IF NOT FOUND THEN RETURN jsonb_build_object('error', 'stale_credit_balance'); END IF;
            refunded_at := date_trunc('milliseconds', statement_timestamp());
            INSERT INTO public.billing_refund_identities (
                id, refund_id, hashed_user_id, app_id, skill_id, refunded_credits,
                encrypted_balance_before, encrypted_balance_after, state, created_at, committed_at
            ) VALUES (
                gen_random_uuid(), refund_key, owner_hash, refund_app, refund_skill, credits,
                expected_balance, new_balance, 'committed', refunded_at, refunded_at
            );
            RETURN jsonb_build_object(
                'refund_id', refund_key, 'state', 'committed', 'idempotent', false,
                'refunded_credits', credits, 'encrypted_balance_after', new_balance
            );
        END IF;
    END IF;

    IF existing.hashed_user_id IS DISTINCT FROM owner_hash OR existing.app_id IS DISTINCT FROM refund_app
       OR existing.skill_id IS DISTINCT FROM refund_skill OR existing.refunded_credits IS DISTINCT FROM credits THEN
        RETURN jsonb_build_object('error', 'refund_identity_mismatch');
    END IF;
    RETURN jsonb_build_object(
        'refund_id', refund_key, 'state', existing.state, 'idempotent', true,
        'refunded_credits', existing.refunded_credits, 'encrypted_balance_after', existing.encrypted_balance_after
    );
END;
$refund$;
REVOKE ALL ON FUNCTION public.openmates_commit_personal_refund(text, uuid, text, text, text, integer, text, text)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_commit_personal_refund(text, uuid, text, text, text, integer, text, text)
    TO om_data_personal_refund;
GRANT USAGE ON SCHEMA public TO om_data_personal_refund;
