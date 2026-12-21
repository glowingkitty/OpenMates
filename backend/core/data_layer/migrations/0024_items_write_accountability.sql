SET LOCAL search_path TO pg_catalog;

-- Only the operator provisions this identity. Workload logins can append a
-- compatible audit entry through a function, but cannot read or alter history.
CREATE TABLE public.openmates_data_audit_identity (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    actor uuid REFERENCES public.directus_users(id) ON DELETE SET NULL
);
REVOKE ALL ON public.openmates_data_audit_identity FROM PUBLIC;
GRANT SELECT (granted_at, is_active, revoked_at)
    ON public.server_admins TO om_data_server_admin_write;

CREATE FUNCTION public.openmates_data_audit_mode(collection_name text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $audit_mode$
    SELECT accountability
    FROM public.directus_collections
    WHERE collection = collection_name;
$audit_mode$;
REVOKE ALL ON FUNCTION public.openmates_data_audit_mode(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_data_audit_mode(text)
    TO om_data_items_write, om_data_server_admin_write;

CREATE FUNCTION public.openmates_data_append_audit(
    collection_name text, item_key text, action_name text, snapshot json, delta json
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $append$
DECLARE
    configured_mode text;
    collection_table regclass;
    actor_id uuid;
    audit_id integer;
BEGIN
    collection_table := to_regclass(format('public.%I', collection_name));
    IF collection_table IS NULL OR left(collection_name, 9) = 'directus_'
       OR NOT (
           (action_name = 'create' AND has_any_column_privilege(session_user, collection_table, 'INSERT'))
           OR (action_name = 'update' AND has_any_column_privilege(session_user, collection_table, 'UPDATE'))
           OR (action_name = 'delete' AND has_table_privilege(session_user, collection_table, 'DELETE'))
       ) THEN
        RAISE EXCEPTION 'Data workload cannot record this mutation' USING ERRCODE = '42501';
    END IF;
    configured_mode := public.openmates_data_audit_mode(collection_name);
    IF configured_mode IS NULL THEN
        RETURN;
    END IF;
    SELECT identity.actor INTO actor_id
    FROM public.openmates_data_audit_identity AS identity
    JOIN public.directus_users AS service_actor ON service_actor.id = identity.actor
    WHERE identity.singleton AND service_actor.status = 'active';
    IF actor_id IS NULL THEN
        RAISE EXCEPTION 'Data workload audit identity is missing';
    END IF;
    INSERT INTO public.directus_activity (action, "user", collection, item, user_agent)
    VALUES (action_name, actor_id, collection_name, item_key, 'openmates-data-layer')
    RETURNING id INTO audit_id;
    IF configured_mode = 'all' AND delta IS NOT NULL AND action_name IN ('create', 'update') THEN
        INSERT INTO public.directus_revisions (activity, collection, item, data, delta)
        VALUES (audit_id, collection_name, item_key, snapshot, delta);
    END IF;
END;
$append$;
REVOKE ALL ON FUNCTION public.openmates_data_append_audit(text, text, text, json, json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_data_append_audit(text, text, text, json, json)
    TO om_data_items_write, om_data_server_admin_write;
