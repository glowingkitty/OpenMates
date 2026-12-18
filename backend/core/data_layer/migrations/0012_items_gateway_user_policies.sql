SET LOCAL search_path TO pg_catalog;

-- The /users gateway renders Directus' `policies` alias (the o2m
-- directus_access.user -> directus_users.policies, sorted by `sort`), so the
-- read group needs exactly those three columns of the junction table.
GRANT SELECT (id, "user", sort) ON public.directus_access TO om_data_items_read;
