-- Schema-only snapshot from an isolated Directus installation. No application values are read.
WITH relations AS (
    SELECT class.oid, class.relname, class.relkind, class.relrowsecurity,
           class.relforcerowsecurity, class.relacl
      FROM pg_class AS class
      JOIN pg_namespace AS namespace ON namespace.oid = class.relnamespace
     WHERE namespace.nspname = 'public'
       AND class.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
)
SELECT jsonb_build_object(
    'relations', (SELECT jsonb_object_agg(relname, jsonb_build_object(
                            'kind', relkind,
                            'row_security', relrowsecurity,
                            'force_row_security', relforcerowsecurity,
                            'acl', relacl
                        )) FROM relations),
    'columns', (SELECT jsonb_agg(jsonb_build_object(
                            'relation', relname,
                            'position', attnum,
                            'name', attname,
                            'type', format_type(atttypid, atttypmod),
                            'not_null', attnotnull,
                            'default', pg_get_expr(adbin, adrelid),
                            'identity', attidentity,
                            'generated', attgenerated,
                            'collation', collname,
                            'acl', attacl
                        ) ORDER BY relname, attnum)
                 FROM (
                     SELECT relname, row_number() OVER (PARTITION BY relname ORDER BY attnum) AS attnum,
                            attname, atttypid, atttypmod, attnotnull, adbin, adrelid,
                            attidentity, attgenerated, collname, attacl
                       FROM relations
                       JOIN pg_attribute ON attrelid = relations.oid
                       LEFT JOIN pg_attrdef ON adrelid = relations.oid AND adnum = attnum
                       LEFT JOIN pg_collation ON pg_collation.oid = attcollation
                      WHERE attnum > 0 AND NOT attisdropped
                 ) AS visible_columns),
    'constraints', (SELECT jsonb_agg(jsonb_build_object(
                                'relation', relname, 'name', conname,
                                'definition', pg_get_constraintdef(pg_constraint.oid),
                                'validated', convalidated
                            ) ORDER BY relname, conname)
                     FROM relations JOIN pg_constraint ON conrelid = relations.oid),
    'indexes', (SELECT jsonb_agg(jsonb_build_object(
                            'relation', relations.relname, 'name', index_class.relname,
                            'definition', pg_get_indexdef(indexrelid),
                            'valid', indisvalid
                        ) ORDER BY relations.relname, index_class.relname)
                 FROM relations JOIN pg_index ON indrelid = relations.oid
                 JOIN pg_class AS index_class ON index_class.oid = indexrelid),
    'triggers', (SELECT jsonb_agg(jsonb_build_object(
                            'relation', relname, 'name', tgname,
                            'definition', pg_get_triggerdef(pg_trigger.oid),
                            'enabled', tgenabled
                        ) ORDER BY relname, tgname)
                   FROM relations JOIN pg_trigger ON tgrelid = relations.oid
                  WHERE NOT tgisinternal),
    'row_policies', (SELECT jsonb_agg(jsonb_build_object(
                                'table', tablename, 'name', policyname,
                                'command', cmd, 'roles', roles, 'permissive', permissive,
                                'using', qual, 'check', with_check
                            ) ORDER BY tablename, policyname)
                       FROM pg_policies WHERE schemaname = 'public'),
    'functions', (SELECT jsonb_agg(jsonb_build_object(
                              'name', proname,
                              'arguments', pg_get_function_identity_arguments(proc.oid),
                              'definition', pg_get_functiondef(proc.oid), 'acl', proacl
                          ) ORDER BY proname, pg_get_function_identity_arguments(proc.oid))
                   FROM pg_proc AS proc JOIN pg_namespace ON pg_namespace.oid = pronamespace
                  WHERE nspname = 'public' AND prokind IN ('f', 'p')),
    'extensions', (SELECT jsonb_object_agg(extname, extversion) FROM pg_extension)
);
