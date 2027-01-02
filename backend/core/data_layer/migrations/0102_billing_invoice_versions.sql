-- Re-encrypted invoice copies are billing records like the invoices they
-- belong to: the billing item writer publishes a verified version and removes
-- them with the invoices on account deletion. Same privileges Directus' admin
-- token used for these rows. A missing table is skipped, as in 0097.
SET LOCAL search_path TO pg_catalog;

DO $openmates_billing_invoice_versions$
BEGIN
    IF to_regclass('public.invoice_ciphertext_versions') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.invoice_ciphertext_versions
            TO om_data_billing_items_write;
    END IF;
END
$openmates_billing_invoice_versions$;
