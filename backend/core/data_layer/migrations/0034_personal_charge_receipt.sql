SET LOCAL search_path TO pg_catalog;

DO $personal_charge_reader$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_personal_charge_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing personal charge reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_personal_charge_read') IS NULL THEN
        CREATE ROLE om_data_personal_charge_read NOLOGIN NOINHERIT;
    END IF;
END;
$personal_charge_reader$;

CREATE FUNCTION public.openmates_read_personal_charge(
    target_charge text, owner_hash text, target_app text, target_skill text, credits_requested integer
) RETURNS TABLE(binding_matches boolean, receipt jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $receipt$
    SELECT binding.same,
        CASE WHEN binding.same THEN jsonb_build_object(
            'found', true, 'charge_id', charge.charge_id, 'charged_credits', charge.charged_credits,
            'encrypted_balance_after', charge.encrypted_balance_after,
            'usage_id', charge.usage_id, 'state', charge.state
        ) END
    FROM public.billing_charge_identities AS charge
    CROSS JOIN LATERAL (VALUES (coalesce(
        charge.hashed_user_id = owner_hash AND charge.app_id = target_app
        AND charge.skill_id = target_skill AND charge.requested_credits = credits_requested, false
    ))) AS binding(same)
    WHERE charge.charge_id = target_charge;
$receipt$;
REVOKE ALL ON FUNCTION public.openmates_read_personal_charge(text, text, text, text, integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO om_data_personal_charge_read;
GRANT EXECUTE ON FUNCTION public.openmates_read_personal_charge(text, text, text, text, integer)
    TO om_data_personal_charge_read;
