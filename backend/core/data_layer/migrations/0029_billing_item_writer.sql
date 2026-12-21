SET LOCAL search_path TO pg_catalog;

DO $openmates_billing_item_writer$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_billing_items_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing billing item writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_billing_items_write') IS NULL THEN
        CREATE ROLE om_data_billing_items_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_billing_item_writer$;

-- Ordinary billing records retain their constraints, audit history and
-- existing API authorization. Balances, reservations, charge and refund
-- identities, and settlement work belong to separate transactions.
GRANT USAGE ON SCHEMA public TO om_data_billing_items_write;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.apple_iap_transactions,
    public.billing_order_contexts,
    public.billing_profiles,
    public.creator_income,
    public.credit_notes,
    public.gift_cards,
    public.invoices,
    public.pending_bank_transfers,
    public.redeemed_gift_cards,
    public.referral_attributions,
    public.referral_campaigns,
    public.referral_profiles,
    public.referral_rewards
TO om_data_billing_items_write;
GRANT EXECUTE ON FUNCTION public.openmates_data_audit_mode(text),
    public.openmates_data_append_audit(text, text, text, json, json) TO om_data_billing_items_write;
