SET LOCAL search_path TO pg_catalog;

-- The purchase settlement ledger (one-way settlement hashes and aggregate purchase
-- metadata, written by the payment webhooks before and after crediting) moves to
-- the billing item writer with Directus gone. Add-only: the table keeps its
-- constraints and the API keeps its existing payment authorization; balances,
-- reservations and charges stay in their own transactions.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.credit_purchase_settlements
TO om_data_billing_items_write;
