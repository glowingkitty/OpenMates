SET LOCAL search_path TO pg_catalog;

-- Storage warning units and storage expiry, personal and Team, ported from the
-- sub-chat orchestration Directus extension (src/operations.js:
-- freezeStorageWarningUnits, listStorageWarningUnits, applyStorageExpiry,
-- freezeTeamStorageWarningUnits, applyTeamStorageExpiry and their helpers
-- discoverStorageUnits, storageObjectReferences, independentlyReferenced,
-- blockedStorageWriters, currentStorageQuote, lockExpiryReferences, unitFingerprint).
-- Reuses the helpers and the workload role of 0070 and 0071. Every function
-- raises OMxxx errors whose message is the extension's error code.
--
-- Hash compatibility: unit_id, fingerprint, selection_hash and tombstone
-- idempotency keys are SHA-256 over the same text the extension hashes. The
-- extension hashes JSON.stringify output, which is compact and keeps the key
-- order PostgreSQL's jsonb gives the parsed JSON, so openmates_storage_json_compact
-- reproduces exactly that text. A tombstone identity contains a NUL separator,
-- which text cannot hold, so it is hashed as bytea.

-- JSON.stringify of a parsed jsonb value: no whitespace, jsonb key order.
CREATE FUNCTION public.openmates_storage_json_compact(j jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    IF jsonb_typeof(j) = 'object' THEN
        RETURN '{' || coalesce((SELECT string_agg(to_jsonb(e.key)::text || ':'
                   || public.openmates_storage_json_compact(e.value), ',' ORDER BY e.ord)
                 FROM jsonb_each(j) WITH ORDINALITY AS e(key, value, ord)), '') || '}';
    ELSIF jsonb_typeof(j) = 'array' THEN
        RETURN '[' || coalesce((SELECT string_agg(public.openmates_storage_json_compact(e.value), ',' ORDER BY e.ord)
                 FROM jsonb_array_elements(j) WITH ORDINALITY AS e(value, ord)), '') || ']';
    END IF;
    RETURN j::text;
END;
$fn$;

-- unitFingerprint: hash of the unit's canonical JSON.
CREATE FUNCTION public.openmates_storage_unit_fingerprint(
    k text, rid text, oldest bigint, b bigint, rws jsonb, objs jsonb
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT public.openmates_storage_hash('{"kind":' || to_jsonb(k)::text
        || ',"resource_id":' || to_jsonb(rid)::text || ',"oldest_at":' || oldest::text
        || ',"bytes":' || b::text || ',"rows":' || public.openmates_storage_json_compact(rws)
        || ',"objects":' || public.openmates_storage_json_compact(objs) || '}')
$fn$;

-- tokenHash(`${bucket}\0${key}`): the identity of one object, NUL separated.
CREATE FUNCTION public.openmates_storage_object_identity_hash(bucket text, okey text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT encode(sha256(convert_to(bucket, 'UTF8') || '\x00'::bytea || convert_to(okey, 'UTF8')), 'hex')
$fn$;

-- safeUnit: the unit as clients see it (fingerprint kept, rows and objects dropped).
CREATE FUNCTION public.openmates_storage_safe_unit(
    uid text, k text, rid text, oldest bigint, b bigint, fp text
) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT jsonb_strip_nulls(jsonb_build_object('unit_id', uid,
        'kind', CASE k WHEN 'independent_upload' THEN 'upload' WHEN 'archived_chat_graph' THEN 'cold_chat'
                       WHEN 'artifact_history_prefix' THEN 'artifact_history' END,
        'resource_id', rid, 'oldest_at', oldest, 'bytes', b, 'fingerprint', fp))
$fn$;

-- lockExpiryReferences: coarse locks so no reference, publication, ownership move
-- or writer lease can race the final validation. Table order is the extension's
-- (code-unit sorted) order; waits are transaction scoped.
CREATE FUNCTION public.openmates_storage_lock_expiry_references() RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    SET LOCAL lock_timeout = '2s';
    LOCK TABLE public.chat_compression_checkpoints, public.chat_key_wrappers,
        public.chat_message_archive_pages, public.chat_message_archive_segments,
        public.chat_recovery_outputs, public.chats, public.code_run_outputs,
        public.cold_archive_manifests, public.cold_archive_parts, public.drafts,
        public.embed_diffs, public.embed_keys, public.embeds, public.message_highlights,
        public.messages, public.notebook_run_outputs, public.project_items,
        public.storage_deletion_tombstones, public.storage_replication_jobs,
        public.sub_chat_orchestration_children, public.sub_chat_orchestrations,
        public.upload_files, public.workspace_change_archives
        IN SHARE ROW EXCLUSIVE MODE;
END;
$fn$;

-- currentStorageQuote: total bytes of one owner under the warned source version,
-- validated like parseQuoteRows (exactly one complete row, known categories,
-- safe integer sizes).
CREATE FUNCTION public.openmates_storage_current_total(uid text, source_version text, team_hash text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    v_rows jsonb; v_row jsonb; v_total numeric := 0; v_cat record; v_measured numeric;
    c_max constant numeric := 9007199254740991;
BEGIN
    IF source_version IS NULL OR source_version NOT IN ('legacy-upload-files-v1', 'logical-s3-v1') THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_policy_unknown');
    END IF;
    IF team_hash IS NOT NULL AND source_version <> 'logical-s3-v1' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_policy_unknown');
    END IF;
    IF team_hash IS NOT NULL THEN
        SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) INTO v_rows
          FROM public.openmates_storage_quote(ARRAY[]::text[], ARRAY[team_hash]) AS q;
    ELSIF source_version = 'legacy-upload-files-v1' THEN
        SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) INTO v_rows
          FROM public.openmates_legacy_storage_quote(ARRAY[uid]) AS q;
    ELSE
        SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) INTO v_rows
          FROM public.openmates_storage_quote(ARRAY[uid], ARRAY[]::text[]) AS q;
    END IF;
    IF jsonb_array_length(v_rows) <> 1 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete');
    END IF;
    v_row := v_rows -> 0;
    IF (v_row -> 'incomplete') IS DISTINCT FROM 'false'::jsonb THEN
        PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete');
    END IF;
    IF jsonb_typeof(coalesce(v_row -> 'categories', '{}'::jsonb)) <> 'object' THEN
        PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete');
    END IF;
    FOR v_cat IN SELECT e.key AS k, e.value AS v FROM jsonb_each(coalesce(v_row -> 'categories', '{}'::jsonb)) AS e LOOP
        IF v_cat.k NOT IN ('legacy_uploads', 'chat_pages', 'chat_oversized', 'cold_chat_graphs',
                           'sealed_recovery', 'embed_versions')
           OR (v_cat.v #>> '{}') !~ '^[0-9]+$' OR length(v_cat.v #>> '{}') > 16
           OR (v_cat.v #>> '{}')::numeric > c_max THEN
            PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete');
        END IF;
        v_total := v_total + (v_cat.v #>> '{}')::numeric;
        IF v_total > c_max THEN PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete'); END IF;
    END LOOP;
    v_measured := CASE WHEN (v_row ->> 'measurement_at') ~ '^[0-9]+$' THEN (v_row ->> 'measurement_at')::numeric END;
    IF v_measured IS NULL OR v_measured = 0 OR v_measured > c_max THEN
        PERFORM public.openmates_storage_fail(409, 'storage_usage_incomplete');
    END IF;
    RETURN v_total::bigint;
END;
$fn$;

-- independentlyReferenced: a unit object that a live row outside the unit still references.
CREATE FUNCTION public.openmates_storage_independently_referenced(rws jsonb, objs jsonb, refs jsonb) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(objs) AS o
          JOIN jsonb_array_elements(refs) AS r
            ON r.value ->> 'bucket' = o.value ->> 'logical_bucket'
           AND r.value ->> 'object_key' = o.value ->> 'object_key'
         WHERE NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(rws) AS rw
             WHERE rw.value ->> 'collection' = r.value ->> 'collection'
               AND rw.value ->> 'id' = r.value ->> 'id'))
$fn$;

-- blockedStorageWriters: objects with an unfinished replication job, as a jsonb
-- array of {logical_bucket, object_key}.
CREATE FUNCTION public.openmates_storage_blocked_writers(objs jsonb) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE v_blocked jsonb;
BEGIN
    SELECT coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) INTO v_blocked FROM (
        SELECT DISTINCT j.logical_bucket, j.object_key FROM public.storage_replication_jobs AS j
          JOIN (SELECT * FROM jsonb_to_recordset(objs) AS x(logical_bucket text, object_key text)) AS o
            ON o.logical_bucket = j.logical_bucket AND o.object_key = j.object_key
         WHERE j.state IS NULL OR j.state NOT IN ('verified', 'completed', 'cancelled') LIMIT 2001) AS b;
    IF jsonb_array_length(v_blocked) > 2000 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_writer_inventory_incomplete');
    END IF;
    RETURN v_blocked;
END;
$fn$;

-- regions: 1..8 distinct short lowercase region names.
CREATE FUNCTION public.openmates_storage_regions(v jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
    IF v IS NULL OR jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) = 0 OR jsonb_array_length(v) > 8
       OR (SELECT count(DISTINCT e.value) FROM jsonb_array_elements(v) AS e) <> jsonb_array_length(v)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) AS e
                   WHERE jsonb_typeof(e.value) <> 'string' OR (e.value #>> '{}') !~ '^[a-z0-9_-]{1,16}$') THEN
        PERFORM public.openmates_storage_fail(400, 'invalid_storage_regions');
    END IF;
    RETURN v;
END;
$fn$;

-- discoverStorageUnits: complete, bounded deletion units of one owner (personal when
-- uid is set, Team otherwise), oldest first, with their canonical id and fingerprint.
-- ord numbers the extension's result order.
CREATE FUNCTION public.openmates_storage_discover_units(uid text, ohash text, now_at bigint)
RETURNS TABLE (ord bigint, kind text, resource_id text, oldest_at bigint, bytes bigint,
               rows jsonb, objects jsonb, unit_id text, fingerprint text)
LANGUAGE sql
SET search_path = pg_catalog, public, pg_temp
AS $disc$
SELECT row_number() OVER (ORDER BY d.oldest_at, d.kind, d.resource_id), d.kind, d.resource_id,
       d.oldest_at::bigint, d.bytes::bigint, d.rows, d.objects,
       public.openmates_storage_hash(d.kind || ':' || d.resource_id),
       public.openmates_storage_unit_fingerprint(d.kind, d.resource_id, d.oldest_at::bigint, d.bytes::bigint, d.rows, d.objects)
FROM (
WITH scope AS (SELECT $1::text AS user_id, $2::text AS owner_hash, $3::integer AS now_at),
independent_uploads AS (
  SELECT 'independent_upload'::text AS kind, u.id::text AS resource_id,
    u.created_at AS oldest_at, u.file_size_bytes::bigint AS bytes,
    jsonb_build_array(jsonb_build_object('collection','upload_files','id',u.id,
      'fingerprint',encode(digest(to_jsonb(u)::text,'sha256'),'hex'))) AS rows,
    (SELECT jsonb_agg(jsonb_build_object('logical_bucket','chatfiles','object_key',v.value->>'s3_key')
      ORDER BY v.value->>'s3_key') FROM jsonb_each(u.files_metadata::jsonb) v) AS objects
  FROM upload_files u, scope s
  WHERE u.user_id=s.user_id AND coalesce(u.embed_id,'')<>'' AND u.created_at IS NOT NULL AND u.file_size_bytes>0
    AND jsonb_typeof(u.files_metadata::jsonb)='object' AND u.files_metadata::jsonb<>'{}'::jsonb
    AND NOT EXISTS (SELECT 1 FROM jsonb_each(u.files_metadata::jsonb) v
      WHERE jsonb_typeof(v.value)<>'object' OR coalesce(v.value->>'s3_key','')='')
    AND NOT EXISTS (SELECT 1 FROM embeds e WHERE e.embed_id=u.embed_id
      OR e.parent_embed_id=u.embed_id OR coalesce(e.embed_ids::text,'') LIKE '%'||u.embed_id||'%')
    AND NOT EXISTS (SELECT 1 FROM embed_keys k
      WHERE k.hashed_embed_id=encode(digest(u.embed_id,'sha256'),'hex'))
    AND NOT EXISTS (SELECT 1 FROM project_items p WHERE p.target_id_hash IN
      (encode(digest(u.id::text,'sha256'),'hex'),encode(digest(u.embed_id,'sha256'),'hex')))
),
standalone_cold AS (
 SELECT 'archived_chat_graph'::text AS kind,c.id::text AS resource_id,
   m.archived_at AS oldest_at,sum(p.size_bytes)::bigint AS bytes,
   jsonb_build_array(jsonb_build_object('collection','chats','id',c.id,
     'fingerprint',encode(digest(to_jsonb(c)::text,'sha256'),'hex')),
     jsonb_build_object('collection','cold_archive_manifests','id',m.id,
     'fingerprint',encode(digest(to_jsonb(m)::text,'sha256'),'hex')))
   ||jsonb_agg(jsonb_build_object('collection','cold_archive_parts','id',p.id,
     'fingerprint',encode(digest(to_jsonb(p)::text,'sha256'),'hex')) ORDER BY p.id) AS rows,
   jsonb_agg(jsonb_build_object('logical_bucket',p.logical_bucket,'object_key',p.object_key)
     ORDER BY p.logical_bucket,p.object_key) AS objects
 FROM chats c JOIN cold_archive_manifests m ON m.resource_id=c.id::text
 JOIN cold_archive_parts p ON p.archive_id=m.archive_id,scope s
 WHERE ((s.user_id IS NULL AND c.hashed_team_id=s.owner_hash AND m.hashed_team_id=s.owner_hash)
     OR (s.user_id IS NOT NULL AND c.hashed_user_id=s.owner_hash AND c.hashed_team_id IS NULL
       AND m.hashed_user_id=s.owner_hash AND m.hashed_team_id IS NULL)) AND c.storage_state='cold'
   AND c.parent_id IS NULL AND NOT coalesce(c.is_shared,false) AND NOT coalesce(c.shared_public,false)
   AND NOT coalesce(c.share_with_community,false) AND coalesce(c.shared_with_user_hashes::text,'[]') IN ('[]','null')
   AND m.state='cold' AND m.resource_type='chat'
   AND m.hashed_resource_id=encode(digest(c.id::text,'sha256'),'hex')
   AND m.archive_id=c.cold_archive_id AND m.active_generation=c.cold_generation
   AND m.file_references::jsonb='[]'::jsonb AND m.promotion_intent IS NULL
   AND NOT EXISTS (SELECT 1 FROM chats child WHERE child.parent_id=c.id)
   AND NOT EXISTS (SELECT 1 FROM cold_archive_manifests other
     WHERE other.resource_id=c.id::text AND other.id<>m.id)
   AND NOT EXISTS (SELECT 1 FROM chat_key_wrappers k
     WHERE k.hashed_chat_id=encode(digest(c.id::text,'sha256'),'hex'))
   AND NOT EXISTS (SELECT 1 FROM project_items pi
     WHERE pi.target_id_hash=encode(digest(c.id::text,'sha256'),'hex'))
   AND NOT EXISTS (SELECT 1 FROM embeds e WHERE e.hashed_chat_id=encode(digest(c.id::text,'sha256'),'hex'))
   AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM chat_message_archive_pages x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM chat_message_archive_segments x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM chat_recovery_outputs x WHERE x.root_chat_id=c.id OR x.target_chat_id=c.id)
   AND NOT EXISTS (SELECT 1 FROM sub_chat_orchestrations x WHERE x.root_chat_id=c.id AND x.status='active')
   AND NOT EXISTS (SELECT 1 FROM sub_chat_orchestration_children x WHERE x.child_chat_id=c.id AND x.state IN ('prepared','dispatched','running'))
   AND NOT EXISTS (SELECT 1 FROM drafts x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM chat_compression_checkpoints x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM code_run_outputs x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM notebook_run_outputs x WHERE x.chat_id=c.id::text)
   AND NOT EXISTS (SELECT 1 FROM message_highlights x WHERE x.chat_id=c.id::text)
 GROUP BY c.id,m.id
 HAVING count(*)=m.part_count AND count(DISTINCT p.logical_bucket||':'||p.object_key)=count(*) AND bool_and(p.generation=m.active_generation
   AND p.size_bytes>0 AND p.object_key<>'' AND p.logical_bucket='cold_archives'
   AND p.checksum<>'' AND jsonb_typeof(p.regional_states::jsonb)='object'
   AND p.regional_states::jsonb<>'{}'::jsonb
   AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(p.regional_states::jsonb) region WHERE region.value<>'verified'))
),
version_boundaries AS (
 SELECT e.embed_id,e.id,c.id AS chat_id,max(d.version_number) FILTER
   (WHERE d.version_number<e.version_number AND coalesce(d.has_snapshot,false)
     AND (coalesce(d.encrypted_snapshot,'')<>'' OR (d.archive_state IN ('reader_active','pruned')
       AND d.archive_object_key<>'' AND d.archive_checksum<>'' AND d.archive_reader_activated_at IS NOT NULL))) AS boundary
 FROM embeds e JOIN chats c ON e.hashed_chat_id=encode(digest(c.id::text,'sha256'),'hex')
 JOIN embed_diffs d ON d.embed_id=e.embed_id AND d.hashed_user_id=e.hashed_user_id,scope s
 WHERE s.user_id IS NOT NULL AND e.hashed_user_id=s.owner_hash AND c.hashed_user_id=s.owner_hash AND c.hashed_team_id IS NULL
   AND coalesce(c.storage_state,'hot') IN ('hot','cold')
   AND coalesce(c.updated_at,c.last_message_timestamp,c.created_at)>0
   AND coalesce(c.updated_at,c.last_message_timestamp,c.created_at)<=s.now_at-28*86400
   AND coalesce(e.updated_at,e.created_at)>0 AND coalesce(e.updated_at,e.created_at)<=s.now_at-28*86400
   AND NOT coalesce(e.is_shared,false)
   AND NOT coalesce(c.is_shared,false) AND NOT coalesce(c.shared_public,false)
   AND NOT coalesce(c.share_with_community,false)
   AND coalesce(c.shared_with_user_hashes::text,'[]') IN ('[]','null')
   AND NOT EXISTS (SELECT 1 FROM project_items pi WHERE pi.target_id_hash IN
     (encode(digest(e.embed_id,'sha256'),'hex'),encode(digest(c.id::text,'sha256'),'hex')))
   AND NOT EXISTS (SELECT 1 FROM embed_keys k WHERE k.hashed_embed_id=encode(digest(e.embed_id,'sha256'),'hex')
     AND (k.hashed_user_id<>s.owner_hash OR k.key_type NOT IN ('master','chat')
       OR k.hashed_project_id IS NOT NULL OR k.hashed_plan_id IS NOT NULL OR k.hashed_team_id IS NOT NULL
       OR (k.key_type='chat' AND k.hashed_chat_id IS DISTINCT FROM e.hashed_chat_id)))
   AND NOT EXISTS (SELECT 1 FROM chat_recovery_outputs recovery
     WHERE (recovery.root_chat_id=c.id OR recovery.target_chat_id=c.id) AND recovery.deleted_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM sub_chat_orchestrations active WHERE active.root_chat_id=c.id AND active.status='active')
   AND NOT EXISTS (SELECT 1 FROM sub_chat_orchestration_children active WHERE active.child_chat_id=c.id
     AND active.state IN ('prepared','dispatched','running'))
   AND NOT EXISTS (SELECT 1 FROM chat_key_wrappers k WHERE k.hashed_chat_id=e.hashed_chat_id
     AND (k.hashed_user_id<>s.owner_hash OR k.key_type<>'master' OR k.hashed_team_id IS NOT NULL
       OR k.hashed_project_id IS NOT NULL OR k.hashed_plan_id IS NOT NULL))
   AND NOT EXISTS (SELECT 1 FROM embeds other WHERE other.embed_id=e.embed_id AND other.id<>e.id)
 GROUP BY e.embed_id,e.id,c.id
),
old_prefixes AS (
 SELECT 'artifact_history_prefix'::text AS kind,b.embed_id AS resource_id,min(d.created_at) AS oldest_at,
   sum(d.archive_size_bytes)::bigint AS bytes,
   jsonb_agg(jsonb_build_object('collection','embed_diffs','id',d.id,
     'fingerprint',encode(digest(to_jsonb(d)::text,'sha256'),'hex')) ORDER BY d.id) AS rows,
   jsonb_agg(jsonb_build_object('logical_bucket','chatfiles','object_key',d.archive_object_key)
     ORDER BY d.archive_object_key) AS objects
 FROM version_boundaries b JOIN embed_diffs d ON d.embed_id=b.embed_id,scope s
 WHERE b.boundary>2 AND d.archive_hashed_chat_id=encode(digest(b.chat_id::text,'sha256'),'hex') AND d.version_number>1 AND d.version_number<b.boundary
 GROUP BY b.embed_id,b.boundary
 HAVING count(*)=b.boundary-2 AND count(DISTINCT d.archive_object_key)=count(*) AND bool_and(d.hashed_user_id=(SELECT owner_hash FROM scope)
   AND d.archive_state IN ('reader_active','pruned') AND d.archive_owner_kind='personal'
   AND d.archive_owner_hash=(SELECT owner_hash FROM scope) AND d.archive_object_key<>''
   AND d.archive_checksum<>'' AND d.archive_size_bytes>0 AND d.archive_reader_activated_at IS NOT NULL
   AND d.archive_pending_object_key IS NULL AND d.archive_superseded_object_key IS NULL
   AND d.archive_copy_lease_until IS NULL)
)
, candidates AS (
 SELECT * FROM independent_uploads UNION ALL SELECT * FROM standalone_cold UNION ALL SELECT * FROM old_prefixes
), bounded AS (
 SELECT candidates.*,sum(jsonb_array_length(objects)) OVER (ORDER BY oldest_at,kind,resource_id) AS object_count
 FROM candidates WHERE jsonb_array_length(rows)<=2000 AND jsonb_array_length(objects)<=2000
)
SELECT kind,resource_id,oldest_at,bytes,rows,objects FROM bounded WHERE object_count<=2000
 ORDER BY oldest_at,kind,resource_id LIMIT 100
) AS d
ORDER BY 1
$disc$;

-- storageObjectReferences inventory: matching live references and whether any
-- reference shape is unknown (ambiguous).
CREATE FUNCTION public.openmates_storage_ref_inventory(objs jsonb) RETURNS TABLE (refs jsonb, ambiguous boolean)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $ref$
WITH requested_objects AS (SELECT DISTINCT * FROM jsonb_to_recordset($1) AS x(logical_bucket text,object_key text)), refs AS (
 SELECT 'upload_files'::text AS collection,u.id::text AS id,'chatfiles'::text AS bucket,
   v.value->>'s3_key' AS object_key FROM upload_files u CROSS JOIN LATERAL jsonb_each(
     CASE WHEN jsonb_typeof(u.files_metadata::jsonb)='object' THEN u.files_metadata::jsonb ELSE '{}'::jsonb END) v
 UNION ALL SELECT 'embeds',e.id::text,v.value->>'bucket',v.value->>'key'
   FROM embeds e CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.s3_file_keys::jsonb)='array'
     THEN e.s3_file_keys::jsonb ELSE '[]'::jsonb END) v
 UNION ALL SELECT 'embed_diffs',id::text,'chatfiles',archive_object_key FROM embed_diffs WHERE archive_object_key IS NOT NULL
 UNION ALL SELECT 'embed_diffs',id::text,'chatfiles',archive_pending_object_key FROM embed_diffs WHERE archive_pending_object_key IS NOT NULL
 UNION ALL SELECT 'embed_diffs',id::text,'chatfiles',archive_superseded_object_key FROM embed_diffs WHERE archive_superseded_object_key IS NOT NULL
 UNION ALL SELECT 'cold_archive_parts',id::text,logical_bucket,object_key FROM cold_archive_parts
 UNION ALL SELECT 'cold_archive_manifests',m.id::text,v.value->>'logical_bucket',v.value->>'object_key'
   FROM cold_archive_manifests m CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.file_references::jsonb)='array'
     THEN m.file_references::jsonb ELSE '[]'::jsonb END) v
 UNION ALL SELECT 'chat_message_archive_pages',id::text,'cold_archives',object_key FROM chat_message_archive_pages
 UNION ALL SELECT 'chat_message_archive_pages',p.id::text,'cold_archives',v.value->>'object_key'
   FROM chat_message_archive_pages p CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.large_objects::jsonb)='array'
     THEN p.large_objects::jsonb ELSE '[]'::jsonb END) v
 UNION ALL SELECT 'chat_recovery_outputs',id::text,'cold_archives',payload_s3_key FROM chat_recovery_outputs WHERE payload_s3_key IS NOT NULL
 UNION ALL SELECT 'workspace_change_archives',id::text,s3_bucket_key,s3_object_key FROM workspace_change_archives WHERE s3_object_key IS NOT NULL
)
SELECT coalesce(jsonb_agg(to_jsonb(matching)),'[]'::jsonb) AS refs,
 EXISTS(SELECT 1 FROM embeds WHERE s3_file_keys IS NOT NULL AND jsonb_typeof(s3_file_keys::jsonb)<>'array')
 OR EXISTS(SELECT 1 FROM upload_files WHERE files_metadata IS NULL OR jsonb_typeof(files_metadata::jsonb)<>'object')
 OR EXISTS(SELECT 1 FROM cold_archive_manifests WHERE file_references IS NULL OR jsonb_typeof(file_references::jsonb)<>'array')
 OR EXISTS(SELECT 1 FROM chat_message_archive_pages WHERE large_objects IS NULL OR jsonb_typeof(large_objects::jsonb)<>'array')
 OR EXISTS(SELECT 1 FROM embed_diffs WHERE
   (archive_state IS NOT NULL AND archive_state NOT IN ('hot','preparing','stale','copied','ready','reader_active','pruned'))
   OR (archive_state IN ('copied','ready','reader_active','pruned') AND coalesce(btrim(archive_object_key),'')='')
   OR (archive_state='preparing' AND coalesce(btrim(archive_pending_object_key),'')=''))
 OR EXISTS(SELECT 1 FROM chat_recovery_outputs WHERE
   (payload_storage IS NOT NULL AND payload_storage NOT IN ('inline','s3'))
   OR (payload_storage='s3' AND coalesce(btrim(payload_s3_key),'')=''))
 OR EXISTS(SELECT 1 FROM refs WHERE coalesce(btrim(bucket),'')='' OR coalesce(btrim(object_key),'')='') AS ambiguous
FROM (SELECT refs.* FROM refs JOIN requested_objects o ON o.logical_bucket=refs.bucket AND o.object_key=refs.object_key LIMIT 2001) matching
$ref$;

-- storageObjectReferences: every live reference to the requested objects; an
-- unknown reference shape or more than 2000 matches aborts instead of guessing.
CREATE FUNCTION public.openmates_storage_object_refs(objs jsonb) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE v_refs jsonb; v_ambiguous boolean;
BEGIN
    SELECT i.refs, i.ambiguous INTO v_refs, v_ambiguous FROM public.openmates_storage_ref_inventory(objs) AS i;
    IF v_ambiguous IS DISTINCT FROM false OR jsonb_array_length(v_refs) > 2000 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_reference_inventory_incomplete');
    END IF;
    RETURN v_refs;
END;
$fn$;

-- All objects of a jsonb array of units (rows of openmates_storage_discover_units as jsonb).
CREATE FUNCTION public.openmates_storage_unit_objects(units jsonb) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $fn$
    SELECT coalesce(jsonb_agg(o.value ORDER BY u.ord, o.ord), '[]'::jsonb)
      FROM jsonb_array_elements(units) WITH ORDINALITY AS u(value, ord)
      CROSS JOIN LATERAL jsonb_array_elements(u.value -> 'objects') WITH ORDINALITY AS o(value, ord)
$fn$;

-- Shared body of apply_storage_expiry and apply_team_storage_expiry after the
-- owner specific checks: frozen selection check, tombstones, row removal, after
-- quote, waiver. Returns either a held reply (no writes) or the audit. Only the
-- collections discoverStorageUnits can produce are ever deleted from.
CREATE FUNCTION public.openmates_storage_expiry_core(
    is_team boolean, uid text, ohash text, episode text, selection_hash text,
    source_version text, now_at bigint, regions jsonb, period_ids jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    c_free constant bigint := 1073741824;
    v_frozen jsonb; v_current jsonb; v_refs jsonb; v_eligible jsonb; v_units jsonb := '[]'::jsonb;
    v_before bigint; v_after bigint; v_planned bigint := 0; v_sel text; v_u record;
    v_tombs jsonb := '[]'::jsonb; v_seen jsonb := '[]'::jsonb; v_identity text; v_idem text;
    v_obj record; v_jobs jsonb; v_gens integer[]; v_all jsonb; v_job record; v_region jsonb;
    v_purge jsonb; v_genkeys jsonb; v_tomb jsonb; v_ids uuid[] := ARRAY[]::uuid[];
    v_removed jsonb := '[]'::jsonb; v_row record; v_deleted integer; v_pids text[];
    v_audit jsonb; v_surviving jsonb; v_unit_ids jsonb;
BEGIN
    PERFORM public.openmates_storage_lock_expiry_references();
    IF is_team THEN
        SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.unit_id COLLATE "C"), '[]'::jsonb) INTO v_frozen FROM (
            SELECT * FROM public.team_storage_billing_warning_units
             WHERE hashed_team_id = ohash AND episode_id = episode::uuid ORDER BY unit_id ASC FOR UPDATE) AS w;
    ELSE
        SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.unit_id COLLATE "C"), '[]'::jsonb) INTO v_frozen FROM (
            SELECT * FROM public.storage_billing_warning_units
             WHERE hashed_user_id = ohash AND episode_id = episode::uuid ORDER BY unit_id ASC FOR UPDATE) AS w;
    END IF;
    IF jsonb_array_length(v_frozen) = 0 OR jsonb_array_length(v_frozen) > 100 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_units_missing');
    END IF;
    v_before := public.openmates_storage_current_total(uid, source_version, CASE WHEN is_team THEN ohash END);
    IF v_before <= c_free THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'within_free_storage');
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.ord), '[]'::jsonb) INTO v_current
      FROM public.openmates_storage_discover_units(CASE WHEN is_team THEN NULL ELSE uid END, ohash, now_at) AS d;
    SELECT public.openmates_storage_object_refs(coalesce(jsonb_agg(o.value), '[]'::jsonb)) INTO v_refs
      FROM jsonb_array_elements(v_frozen) AS f
      CROSS JOIN LATERAL jsonb_array_elements(f.value -> 'object_references') AS o(value);
    -- The frozen selection must still hash to the one the warning notices carried.
    SELECT public.openmates_storage_hash('[' || coalesce(string_agg('[' || to_jsonb(f.value ->> 'unit_id')::text
               || ',' || to_jsonb(f.value ->> 'fingerprint')::text || ']', ','
               ORDER BY (f.value ->> 'oldest_at')::bigint, (f.value ->> 'kind') COLLATE "C",
                        (f.value ->> 'resource_id') COLLATE "C"), '') || ']')
      INTO v_sel FROM jsonb_array_elements(v_frozen) AS f;
    IF v_sel IS DISTINCT FROM selection_hash THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_selection_mismatch');
    END IF;
    SELECT coalesce(jsonb_agg(c.value ORDER BY (c.value ->> 'oldest_at')::bigint,
               (c.value ->> 'kind') COLLATE "C", (c.value ->> 'resource_id') COLLATE "C"), '[]'::jsonb)
      INTO v_eligible
      FROM jsonb_array_elements(v_frozen) AS f
      JOIN jsonb_array_elements(v_current) AS c ON c.value ->> 'unit_id' = f.value ->> 'unit_id'
     WHERE c.value ->> 'fingerprint' = f.value ->> 'fingerprint'
       AND NOT public.openmates_storage_independently_referenced(c.value -> 'rows', c.value -> 'objects', v_refs);
    FOR v_u IN SELECT e.value AS unit FROM jsonb_array_elements(v_eligible) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        v_units := v_units || jsonb_build_array(v_u.unit);
        v_planned := v_planned + (v_u.unit ->> 'bytes')::bigint;
        EXIT WHEN v_before - v_planned <= c_free;
    END LOOP;
    IF jsonb_array_length(v_units) = 0 OR v_before - v_planned > c_free THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'no_complete_safe_set');
    END IF;

    -- Tombstones first: every object identity is fenced and its writers checked.
    FOR v_obj IN SELECT o.value ->> 'logical_bucket' AS bucket, o.value ->> 'object_key' AS okey
                   FROM jsonb_array_elements(v_units) WITH ORDINALITY AS u(value, ord)
                   CROSS JOIN LATERAL jsonb_array_elements(u.value -> 'objects') WITH ORDINALITY AS o(value, ord)
                  ORDER BY u.ord, o.ord LOOP
        v_identity := jsonb_build_array(v_obj.bucket, v_obj.okey)::text;
        IF v_seen @> jsonb_build_array(v_identity) THEN CONTINUE; END IF;
        v_seen := v_seen || jsonb_build_array(v_identity);
        v_idem := public.openmates_storage_object_identity_hash(v_obj.bucket, v_obj.okey);
        PERFORM 1 FROM public.storage_deletion_tombstones AS t WHERE t.idempotency_key = v_idem FOR UPDATE;
        IF FOUND THEN
            RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'object_already_tombstoned');
        END IF;
        SELECT coalesce(jsonb_agg(to_jsonb(j)), '[]'::jsonb) INTO v_jobs FROM (
            SELECT * FROM public.storage_replication_jobs AS r
             WHERE r.logical_bucket = v_obj.bucket AND r.object_key = v_obj.okey FOR UPDATE) AS j;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_jobs) AS j
                    WHERE (j.value ->> 'state') IS NULL
                       OR (j.value ->> 'state') NOT IN ('verified', 'completed', 'cancelled')) THEN
            RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'object_writer_active');
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_jobs) AS j
                    WHERE (j.value ->> 'generation') IS NULL OR (j.value ->> 'generation')::integer < 1) THEN
            PERFORM public.openmates_storage_fail(409, 'storage_generation_ambiguous');
        END IF;
        SELECT array_agg(DISTINCT g ORDER BY g) INTO v_gens FROM (
            SELECT 1 AS g UNION SELECT (j.value ->> 'generation')::integer FROM jsonb_array_elements(v_jobs) AS j) AS x;
        v_all := regions;
        FOR v_job IN SELECT j.value AS job FROM jsonb_array_elements(v_jobs) WITH ORDINALITY AS j(value, ord) ORDER BY j.ord LOOP
            IF jsonb_typeof(v_job.job -> 'desired_regions') IS DISTINCT FROM 'array'
               OR jsonb_typeof(v_job.job -> 'region_states') IS DISTINCT FROM 'object' THEN
                PERFORM public.openmates_storage_fail(409, 'storage_region_inventory_ambiguous');
            END IF;
            FOR v_region IN
                SELECT x.value FROM (
                    SELECT e.value, e.ord FROM jsonb_array_elements(v_job.job -> 'desired_regions') WITH ORDINALITY AS e(value, ord)
                    UNION ALL SELECT coalesce(v_job.job -> 'active_region', 'null'::jsonb), 1000000
                    UNION ALL SELECT to_jsonb(k.key), 2000000 + k.ord
                      FROM jsonb_object_keys(v_job.job -> 'region_states') WITH ORDINALITY AS k(key, ord)) AS x
                 ORDER BY x.ord LOOP
                IF NOT v_all @> jsonb_build_array(v_region) THEN v_all := v_all || jsonb_build_array(v_region); END IF;
            END LOOP;
        END LOOP;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_all) AS r
                    WHERE jsonb_typeof(r.value) <> 'string' OR (r.value #>> '{}') !~ '^[a-z0-9_-]{1,16}$') THEN
            PERFORM public.openmates_storage_fail(409, 'storage_region_inventory_ambiguous');
        END IF;
        SELECT jsonb_object_agg(g::text, (SELECT jsonb_object_agg(r.value #>> '{}', 'pending') FROM jsonb_array_elements(v_all) AS r)),
               jsonb_object_agg(g::text, to_jsonb(v_obj.okey))
          INTO v_purge, v_genkeys FROM unnest(v_gens) AS g;
        v_tombs := v_tombs || jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text,
            'idempotency_key', v_idem, 'logical_bucket', v_obj.bucket, 'object_key', v_obj.okey,
            'generations', to_jsonb(v_gens), 'generation_keys', v_genkeys, 'purge_states', v_purge));
    END LOOP;
    FOR v_tomb IN SELECT e.value FROM jsonb_array_elements(v_tombs) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        INSERT INTO public.storage_deletion_tombstones (id, idempotency_key, logical_bucket, object_key,
            generations, generation_keys, purge_states, state, version, attempts, next_attempt_at, created_at, updated_at)
        VALUES ((v_tomb ->> 'id')::uuid, v_tomb ->> 'idempotency_key', v_tomb ->> 'logical_bucket',
            v_tomb ->> 'object_key', (v_tomb -> 'generations')::json, (v_tomb -> 'generation_keys')::json,
            (v_tomb -> 'purge_states')::json, 'prepared', 1, 0, now(), now(), now());
        v_ids := v_ids || (v_tomb ->> 'id')::uuid;
    END LOOP;

    -- Parts precede manifest and root; other units contain independent rows.
    FOR v_row IN SELECT r.value ->> 'collection' AS coll, r.value ->> 'id' AS rid
                   FROM jsonb_array_elements(v_units) WITH ORDINALITY AS u(value, ord)
                   CROSS JOIN LATERAL jsonb_array_elements(u.value -> 'rows') WITH ORDINALITY AS r(value, ord)
                  ORDER BY u.ord, CASE r.value ->> 'collection' WHEN 'cold_archive_parts' THEN 0
                      WHEN 'cold_archive_manifests' THEN 1 WHEN 'chats' THEN 2 ELSE -1 END, r.ord LOOP
        IF v_row.coll IS NULL OR v_row.coll NOT IN ('upload_files', 'chats', 'cold_archive_manifests',
                                                    'cold_archive_parts', 'embed_diffs') THEN
            PERFORM public.openmates_storage_fail(409, 'storage_unit_collection_unsupported');
        END IF;
        EXECUTE format('DELETE FROM public.%I WHERE id = $1::uuid', v_row.coll) USING v_row.rid;
        GET DIAGNOSTICS v_deleted = ROW_COUNT;
        IF v_deleted <> 1 THEN PERFORM public.openmates_storage_fail(409, 'storage_selected_row_changed'); END IF;
        v_removed := v_removed || jsonb_build_array(jsonb_build_object('collection', v_row.coll, 'id', v_row.rid));
    END LOOP;
    v_after := public.openmates_storage_current_total(uid, source_version, CASE WHEN is_team THEN ohash END);
    IF v_after > c_free THEN PERFORM public.openmates_storage_fail(409, 'storage_expiry_after_quote_above_free'); END IF;
    v_surviving := public.openmates_storage_object_refs(public.openmates_storage_unit_objects(v_units));
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.openmates_storage_unit_objects(v_units)) AS o
                 JOIN jsonb_array_elements(v_surviving) AS s
                   ON s.value ->> 'bucket' = o.value ->> 'logical_bucket'
                  AND s.value ->> 'object_key' = o.value ->> 'object_key') THEN
        PERFORM public.openmates_storage_fail(409, 'storage_expiry_surviving_reference');
    END IF;
    UPDATE public.storage_deletion_tombstones SET state = 'pending', version = 2,
        next_attempt_at = now(), updated_at = now() WHERE id = ANY (v_ids);
    SELECT array_agg(p.value) INTO v_pids FROM jsonb_array_elements_text(period_ids) AS p(value);
    SELECT coalesce(jsonb_agg(u.value ->> 'unit_id' ORDER BY u.ord), '[]'::jsonb) INTO v_unit_ids
      FROM jsonb_array_elements(v_units) WITH ORDINALITY AS u(value, ord);
    IF is_team THEN
        UPDATE public.team_storage_billing_periods SET state = 'waived_on_expiry', waived_at = now(),
            waived_episode_id = episode::uuid
         WHERE id = ANY (v_pids) AND state = 'unpaid' AND hashed_team_id = ohash;
    ELSE
        UPDATE public.storage_billing_periods SET state = 'waived_on_expiry', waived_at = now(),
            waived_episode_id = episode::uuid
         WHERE id = ANY (v_pids) AND state = 'unpaid' AND hashed_user_id = ohash;
    END IF;
    v_audit := jsonb_build_object('applied', true, 'held', false, 'episode_id', episode,
        'removed_unit_ids', v_unit_ids, 'removed_row_ids', v_removed, 'removed_bytes', v_before - v_after,
        'before_bytes', v_before, 'after_bytes', v_after, 'waived_period_ids', period_ids,
        'tombstone_ids', to_jsonb(v_ids), 'applied_at', now_at);
    IF is_team THEN
        UPDATE public.team_storage_billing_periods SET waiver_audit = v_audit::json
         WHERE id = ANY (v_pids) AND waived_episode_id = episode::uuid;
    ELSE
        UPDATE public.storage_billing_periods SET waiver_audit = v_audit::json
         WHERE id = ANY (v_pids) AND waived_episode_id = episode::uuid;
    END IF;
    RETURN v_audit;
END;
$fn$;

CREATE FUNCTION public.openmates_freeze_storage_warning_units(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    c_free constant bigint := 1073741824;
    req record; v_now bigint; v_supplied text; o public.storage_billing_owner_state%ROWTYPE;
    v_units jsonb; v_periods jsonb; v_source text; v_policy text; v_total bigint;
    v_cands jsonb; v_refs jsonb; v_blocked jsonb; v_sel jsonb := '[]'::jsonb; v_selected bigint := 0;
    v_objects integer := 0; v_seen text[] := ARRAY[]::text[]; v_u record; v_bad boolean;
    v_episode uuid; v_hash text; v_ids jsonb;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id','episode_id','now_at']);
    v_now := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    IF input -> 'episode_id' IS NOT NULL AND jsonb_typeof(input -> 'episode_id') <> 'null' THEN
        v_supplied := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    END IF;
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    IF o.closed_at IS NOT NULL OR o.warning_manual_review_at IS NOT NULL THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'owner_held');
    END IF;
    IF v_supplied IS NOT NULL AND o.episode_id::text IS DISTINCT FROM v_supplied THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF coalesce(o.selection_hash, '') <> '' THEN
        SELECT coalesce(jsonb_agg(public.openmates_storage_safe_unit(w.unit_id, w.kind, w.resource_id,
                   w.oldest_at, w.bytes::bigint, w.fingerprint) ORDER BY w.unit_id COLLATE "C"), '[]'::jsonb)
          INTO v_units FROM public.storage_billing_warning_units AS w
         WHERE w.hashed_user_id = req.owner_hash AND w.episode_id = o.episode_id;
        RETURN jsonb_build_object('frozen', true, 'held', false, 'idempotent', true,
            'episode_id', o.episode_id, 'unit_selection_hash', o.selection_hash, 'units', v_units,
            'period_ids', o.warned_period_ids::jsonb, 'selected_bytes', coalesce(o.selected_bytes::numeric, 0));
    END IF;
    IF o.warning_count > 0 THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'warning_selection_missing');
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.period_start_at ASC), '[]'::jsonb) INTO v_periods FROM (
        SELECT * FROM public.storage_billing_periods WHERE hashed_user_id = req.owner_hash AND state = 'unpaid'
         ORDER BY period_start_at ASC LIMIT 101) AS p;
    IF jsonb_array_length(v_periods) = 0 THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'no_debt');
    END IF;
    IF jsonb_array_length(v_periods) > 100 THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'warning_debt_limit');
    END IF;
    v_source := v_periods -> 0 ->> 'source_version';
    v_policy := v_periods -> 0 ->> 'policy_version';
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_periods) AS p
                WHERE (p.value ->> 'source_version') IS DISTINCT FROM v_source
                   OR (p.value ->> 'policy_version') IS DISTINCT FROM v_policy) THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'mixed_storage_policy');
    END IF;
    PERFORM public.openmates_storage_lock_expiry_references();
    v_total := public.openmates_storage_current_total(req.user_id, v_source);
    IF v_total <= c_free THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'within_free_storage');
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.ord), '[]'::jsonb) INTO v_cands
      FROM public.openmates_storage_discover_units(req.user_id, req.owner_hash, v_now) AS d
     WHERE v_source <> 'legacy-upload-files-v1' OR d.kind = 'independent_upload';
    v_refs := public.openmates_storage_object_refs(public.openmates_storage_unit_objects(v_cands));
    v_blocked := public.openmates_storage_blocked_writers(public.openmates_storage_unit_objects(v_cands));
    FOR v_u IN SELECT e.value AS unit FROM jsonb_array_elements(v_cands) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        IF jsonb_array_length(v_sel) >= 100
           OR v_objects + jsonb_array_length(v_u.unit -> 'objects') > 2000 THEN EXIT; END IF;
        IF (v_u.unit ->> 'bytes')::bigint <= 0 OR (v_u.unit ->> 'bytes')::bigint > 9007199254740991
           OR jsonb_array_length(v_u.unit -> 'rows') > 2000
           OR public.openmates_storage_independently_referenced(v_u.unit -> 'rows', v_u.unit -> 'objects', v_refs)
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2
                       JOIN jsonb_array_elements(v_blocked) AS b
                         ON b.value ->> 'logical_bucket' = o2.value ->> 'logical_bucket'
                        AND b.value ->> 'object_key' = o2.value ->> 'object_key') THEN
            CONTINUE;
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2
                    WHERE (o2.value ->> 'logical_bucket') || ':' || (o2.value ->> 'object_key') = ANY (v_seen)) THEN
            CONTINUE;
        END IF;
        v_sel := v_sel || jsonb_build_array(v_u.unit);
        v_selected := v_selected + (v_u.unit ->> 'bytes')::bigint;
        v_objects := v_objects + jsonb_array_length(v_u.unit -> 'objects');
        SELECT v_seen || array_agg((o2.value ->> 'logical_bucket') || ':' || (o2.value ->> 'object_key'))
          INTO v_seen FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2;
        EXIT WHEN v_total - v_selected <= c_free;
    END LOOP;
    IF jsonb_array_length(v_sel) = 0 OR v_total - v_selected > c_free THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'no_complete_safe_set',
            'total_bytes', v_total);
    END IF;
    v_episode := coalesce(o.episode_id, gen_random_uuid());
    v_hash := public.openmates_storage_hash('[' || (SELECT string_agg('[' || to_jsonb(u.value ->> 'unit_id')::text || ','
        || to_jsonb(u.value ->> 'fingerprint')::text || ']', ',' ORDER BY u.ord)
        FROM jsonb_array_elements(v_sel) WITH ORDINALITY AS u(value, ord)) || ']');
    INSERT INTO public.storage_billing_warning_units (id, hashed_user_id, episode_id, unit_id, kind,
        resource_id, oldest_at, bytes, fingerprint, membership, object_references, created_at)
    SELECT public.openmates_storage_hash(v_episode::text || ':' || (u.value ->> 'unit_id')), req.owner_hash,
           v_episode, u.value ->> 'unit_id', u.value ->> 'kind', u.value ->> 'resource_id',
           (u.value ->> 'oldest_at')::integer, u.value ->> 'bytes', u.value ->> 'fingerprint',
           (u.value -> 'rows')::json, (u.value -> 'objects')::json, now()
      FROM jsonb_array_elements(v_sel) WITH ORDINALITY AS u(value, ord) ORDER BY u.ord;
    SELECT coalesce(jsonb_agg(p.value ->> 'id' ORDER BY p.ord), '[]'::jsonb) INTO v_ids
      FROM jsonb_array_elements(v_periods) WITH ORDINALITY AS p(value, ord);
    UPDATE public.storage_billing_owner_state SET episode_id = v_episode, selection_hash = v_hash,
        selection_at = v_now, selected_bytes = v_selected::text, selection_source_version = v_source,
        selection_policy_version = v_policy, warned_period_ids = v_ids::json, updated_at = now()
     WHERE id = req.owner_hash;
    RETURN jsonb_build_object('frozen', true, 'held', false, 'idempotent', false, 'episode_id', v_episode,
        'unit_selection_hash', v_hash,
        'units', (SELECT coalesce(jsonb_agg(public.openmates_storage_safe_unit(u.value ->> 'unit_id',
                   u.value ->> 'kind', u.value ->> 'resource_id', (u.value ->> 'oldest_at')::bigint,
                   (u.value ->> 'bytes')::bigint, u.value ->> 'fingerprint') ORDER BY (u.value ->> 'unit_id') COLLATE "C"),
                   '[]'::jsonb) FROM jsonb_array_elements(v_sel) AS u),
        'period_ids', v_ids, 'total_bytes', v_total, 'selected_bytes', v_selected,
        'expected_after_bytes', v_total - v_selected);
END;
$fn$;

CREATE FUNCTION public.openmates_list_storage_warning_units(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; v_episode text; v_limit bigint; v_after text; o public.storage_billing_owner_state%ROWTYPE;
    v_rows jsonb := '[]'::jsonb; v_units jsonb; v_more boolean;
BEGIN
    req := public.openmates_storage_owner_request(input,
        ARRAY['protocol_version','user_id','hashed_user_id','episode_id','after_unit_id','limit']);
    IF input -> 'episode_id' IS NOT NULL AND jsonb_typeof(input -> 'episode_id') <> 'null' THEN
        v_episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    END IF;
    IF input -> 'limit' IS NULL OR jsonb_typeof(input -> 'limit') = 'null' THEN v_limit := 100;
    ELSE v_limit := public.openmates_storage_int(input -> 'limit', 'invalid_storage_unit_limit'); END IF;
    IF v_limit < 1 OR v_limit > 100 THEN PERFORM public.openmates_storage_fail(400, 'invalid_storage_unit_limit'); END IF;
    IF input -> 'after_unit_id' IS NOT NULL AND jsonb_typeof(input -> 'after_unit_id') <> 'null' THEN
        v_after := public.openmates_storage_str(input -> 'after_unit_id', 'invalid_storage_unit_cursor', 64);
    END IF;
    SELECT * INTO o FROM public.storage_billing_owner_state AS s
     WHERE s.id = req.owner_hash AND s.user_id = req.user_id::uuid;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('episode_id', NULL, 'warning_count', 0, 'deadline_at', NULL,
            'manual_review', false, 'unit_selection_hash', NULL, 'units', '[]'::jsonb,
            'has_more', false, 'next_after_unit_id', NULL);
    END IF;
    IF v_episode IS NOT NULL AND v_episode IS DISTINCT FROM o.episode_id::text THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF o.episode_id IS NOT NULL THEN
        SELECT coalesce(jsonb_agg(public.openmates_storage_safe_unit(q.unit_id, q.kind, q.resource_id,
                   q.oldest_at, q.bytes::bigint, q.fingerprint) ORDER BY q.unit_id COLLATE "C"), '[]'::jsonb)
          INTO v_rows
          FROM (SELECT * FROM public.storage_billing_warning_units AS w
                 WHERE w.hashed_user_id = req.owner_hash AND w.episode_id = o.episode_id
                   AND (v_after IS NULL OR w.unit_id > v_after)
                 ORDER BY w.unit_id ASC LIMIT v_limit + 1) AS q;
    END IF;
    v_more := jsonb_array_length(v_rows) > v_limit;
    SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb) INTO v_units
      FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ord) WHERE e.ord <= v_limit;
    RETURN jsonb_build_object('episode_id', o.episode_id, 'warning_count', o.warning_count,
        'deadline_at', o.deadline_at, 'manual_review', o.warning_manual_review_at IS NOT NULL,
        'unit_selection_hash', o.selection_hash, 'units', v_units, 'has_more', v_more,
        'next_after_unit_id', CASE WHEN v_more THEN v_units -> (jsonb_array_length(v_units) - 1) -> 'unit_id' END);
END;
$fn$;

CREATE FUNCTION public.openmates_apply_storage_expiry(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    req record; v_episode text; v_now bigint; v_expected text; v_regions jsonb;
    o public.storage_billing_owner_state%ROWTYPE; per public.storage_billing_periods%ROWTYPE;
    v_audit jsonb; v_balance text; v_period_ids jsonb; v_pids text[]; v_count bigint; v_changed boolean;
    v_charges text[]; v_since timestamp; v_result jsonb;
BEGIN
    req := public.openmates_storage_owner_request(input, ARRAY['protocol_version','user_id','hashed_user_id',
        'episode_id','expected_encrypted_balance','regions','now_at']);
    v_episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    v_now := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    v_expected := public.openmates_storage_str(input -> 'expected_encrypted_balance', 'invalid_expected_balance', 16384);
    v_regions := public.openmates_storage_regions(input -> 'regions');
    o := public.openmates_storage_locked_owner(req.user_id, req.owner_hash);
    SELECT * INTO per FROM public.storage_billing_periods AS p
     WHERE p.hashed_user_id = req.owner_hash AND p.waived_episode_id = v_episode::uuid LIMIT 1;
    IF FOUND AND per.waiver_audit IS NOT NULL THEN
        RETURN per.waiver_audit::jsonb || jsonb_build_object('idempotent', true);
    END IF;
    IF o.expiry_audit IS NOT NULL AND (o.expiry_audit::jsonb ->> 'episode_id') = v_episode THEN
        RETURN o.expiry_audit::jsonb || jsonb_build_object('idempotent', true);
    END IF;
    IF o.episode_id::text IS DISTINCT FROM v_episode THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    SELECT u.encrypted_credit_balance INTO v_balance FROM public.directus_users AS u
     WHERE u.id = req.user_id::uuid FOR UPDATE;
    IF NOT FOUND OR v_balance IS DISTINCT FROM v_expected THEN
        PERFORM public.openmates_storage_fail(409, 'stale_credit_balance');
    END IF;
    IF NOT public.openmates_storage_expiry_gate(o, req.user_id, v_now) THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warning_gate');
    END IF;
    v_period_ids := o.warned_period_ids::jsonb;
    IF v_period_ids IS NULL OR jsonb_typeof(v_period_ids) <> 'array' OR jsonb_array_length(v_period_ids) = 0
       OR jsonb_array_length(v_period_ids) > 100 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_periods_missing');
    END IF;
    SELECT array_agg(p.value) INTO v_pids FROM jsonb_array_elements_text(v_period_ids) AS p(value);
    SELECT count(*), coalesce(bool_or(w.state IS DISTINCT FROM 'unpaid'), false), array_agg(w.charge_id)
      INTO v_count, v_changed, v_charges FROM (
        SELECT * FROM public.storage_billing_periods AS p
         WHERE p.id = ANY (v_pids) AND p.hashed_user_id = req.owner_hash FOR UPDATE) AS w;
    IF v_count <> jsonb_array_length(v_period_ids) OR v_changed THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warned_debt_changed');
    END IF;
    IF (SELECT coalesce(bool_or(c.state = 'committed'), false) FROM (
            SELECT ci.state FROM public.billing_charge_identities AS ci WHERE ci.charge_id = ANY (v_charges) FOR SHARE) AS c) THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warned_payment_committed');
    END IF;
    v_since := to_timestamp(coalesce(o.selection_at, 0)) AT TIME ZONE 'UTC';
    IF EXISTS (SELECT 1 FROM public.storage_billing_periods AS p
                WHERE p.hashed_user_id = req.owner_hash AND p.state = 'paid' AND p.created_at >= v_since)
       OR EXISTS (SELECT 1 FROM public.storage_billing_periods AS p
                    JOIN public.billing_charge_identities AS c ON c.charge_id = p.charge_id
                   WHERE p.hashed_user_id = req.owner_hash AND p.created_at >= v_since AND c.state = 'committed') THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'later_paid_storage');
    END IF;
    IF EXISTS (SELECT 1 FROM public.billing_settlement_outbox AS s
                 JOIN public.storage_billing_periods AS p ON p.charge_id = s.charge_id
                WHERE p.hashed_user_id = req.owner_hash AND s.hashed_user_id = req.owner_hash
                  AND s.state IN ('pending', 'retry_scheduled', 'manual_review')) THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'storage_settlement_unresolved');
    END IF;
    v_result := public.openmates_storage_expiry_core(false, req.user_id, req.owner_hash, v_episode,
        o.selection_hash, o.selection_source_version, v_now, v_regions, v_period_ids);
    IF (v_result ->> 'applied')::boolean IS NOT TRUE THEN RETURN v_result; END IF;
    UPDATE public.storage_billing_owner_state SET expiry_audit = v_result::json, episode_id = NULL,
        warning_count = 0, first_warning_at = NULL, last_warning_at = NULL, deadline_at = NULL,
        advertised_not_before_at = NULL, selection_hash = NULL, selection_at = NULL, selected_bytes = NULL,
        selection_source_version = NULL, selection_policy_version = NULL, warned_period_ids = NULL,
        updated_at = now()
     WHERE id = req.owner_hash;
    RETURN v_result || jsonb_build_object('idempotent', false);
END;
$fn$;

CREATE FUNCTION public.openmates_freeze_team_storage_warning_units(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    c_free constant bigint := 1073741824;
    th text; v_episode uuid; v_now bigint; o public.team_storage_billing_owner_state%ROWTYPE;
    v_units jsonb; v_periods jsonb; v_total bigint; v_cands jsonb; v_refs jsonb; v_blocked jsonb;
    v_sel jsonb := '[]'::jsonb; v_selected bigint := 0; v_objects integer := 0;
    v_seen text[] := ARRAY[]::text[]; v_u record; v_hash text; v_ids jsonb;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id','episode_id','now_at']);
    v_episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode')::uuid;
    v_now := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    o := public.openmates_team_storage_locked_owner(th);
    IF o.episode_id IS DISTINCT FROM v_episode OR o.warning_manual_review_at IS NOT NULL THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    IF to_jsonb(public.openmates_team_storage_recipients(th))
       IS DISTINCT FROM public.openmates_team_storage_jv(o.warned_recipient_hashes::jsonb) THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'team_recipients_changed');
    END IF;
    IF coalesce(o.selection_hash, '') <> '' THEN
        SELECT coalesce(jsonb_agg(public.openmates_storage_safe_unit(w.unit_id, w.kind, w.resource_id,
                   w.oldest_at, w.bytes::bigint, w.fingerprint) ORDER BY w.unit_id COLLATE "C"), '[]'::jsonb)
          INTO v_units FROM public.team_storage_billing_warning_units AS w
         WHERE w.hashed_team_id = th AND w.episode_id = v_episode;
        RETURN jsonb_build_object('frozen', true, 'held', false, 'idempotent', true,
            'episode_id', v_episode, 'unit_selection_hash', o.selection_hash, 'units', v_units,
            'period_ids', o.warned_period_ids::jsonb, 'selected_bytes', coalesce(o.selected_bytes::numeric, 0));
    END IF;
    IF o.warning_count > 0 THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'warning_selection_missing');
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.period_start_at ASC), '[]'::jsonb) INTO v_periods FROM (
        SELECT * FROM public.team_storage_billing_periods WHERE hashed_team_id = th AND state = 'unpaid'
         ORDER BY period_start_at ASC LIMIT 101) AS p;
    IF jsonb_array_length(v_periods) = 0 OR jsonb_array_length(v_periods) > 100 THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'warning_debt_limit');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_periods) AS p
                WHERE (p.value ->> 'source_version') IS DISTINCT FROM 'logical-s3-v1'
                   OR (p.value ->> 'policy_version') IS DISTINCT FROM 'team-storage-1gb-3credits-week-v1') THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'mixed_storage_policy');
    END IF;
    PERFORM public.openmates_storage_lock_expiry_references();
    v_total := public.openmates_storage_current_total(NULL, 'logical-s3-v1', th);
    IF v_total <= c_free THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'within_free_storage');
    END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.ord), '[]'::jsonb) INTO v_cands
      FROM public.openmates_storage_discover_units(NULL, th, v_now) AS d;
    v_refs := public.openmates_storage_object_refs(public.openmates_storage_unit_objects(v_cands));
    v_blocked := public.openmates_storage_blocked_writers(public.openmates_storage_unit_objects(v_cands));
    FOR v_u IN SELECT e.value AS unit FROM jsonb_array_elements(v_cands) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        IF jsonb_array_length(v_sel) >= 100
           OR v_objects + jsonb_array_length(v_u.unit -> 'objects') > 2000 THEN EXIT; END IF;
        IF (v_u.unit ->> 'bytes')::bigint <= 0 OR (v_u.unit ->> 'bytes')::bigint > 9007199254740991
           OR jsonb_array_length(v_u.unit -> 'rows') > 2000
           OR public.openmates_storage_independently_referenced(v_u.unit -> 'rows', v_u.unit -> 'objects', v_refs)
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2
                       JOIN jsonb_array_elements(v_blocked) AS b
                         ON b.value ->> 'logical_bucket' = o2.value ->> 'logical_bucket'
                        AND b.value ->> 'object_key' = o2.value ->> 'object_key')
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2
                       WHERE (o2.value ->> 'logical_bucket') || ':' || (o2.value ->> 'object_key') = ANY (v_seen)) THEN
            CONTINUE;
        END IF;
        v_sel := v_sel || jsonb_build_array(v_u.unit);
        v_selected := v_selected + (v_u.unit ->> 'bytes')::bigint;
        v_objects := v_objects + jsonb_array_length(v_u.unit -> 'objects');
        SELECT v_seen || array_agg((o2.value ->> 'logical_bucket') || ':' || (o2.value ->> 'object_key'))
          INTO v_seen FROM jsonb_array_elements(v_u.unit -> 'objects') AS o2;
        EXIT WHEN v_total - v_selected <= c_free;
    END LOOP;
    IF jsonb_array_length(v_sel) = 0 OR v_total - v_selected > c_free THEN
        RETURN jsonb_build_object('frozen', false, 'held', true, 'reason', 'no_complete_safe_set',
            'total_bytes', v_total);
    END IF;
    v_hash := public.openmates_storage_hash('[' || (SELECT string_agg('[' || to_jsonb(u.value ->> 'unit_id')::text || ','
        || to_jsonb(u.value ->> 'fingerprint')::text || ']', ',' ORDER BY u.ord)
        FROM jsonb_array_elements(v_sel) WITH ORDINALITY AS u(value, ord)) || ']');
    INSERT INTO public.team_storage_billing_warning_units (id, owner_kind, hashed_team_id, episode_id, unit_id,
        kind, resource_id, oldest_at, bytes, fingerprint, membership, object_references, created_at)
    SELECT public.openmates_storage_hash(v_episode::text || ':' || (u.value ->> 'unit_id')), 'team', th,
           v_episode, u.value ->> 'unit_id', u.value ->> 'kind', u.value ->> 'resource_id',
           (u.value ->> 'oldest_at')::integer, u.value ->> 'bytes', u.value ->> 'fingerprint',
           (u.value -> 'rows')::json, (u.value -> 'objects')::json, now()
      FROM jsonb_array_elements(v_sel) WITH ORDINALITY AS u(value, ord) ORDER BY u.ord;
    SELECT coalesce(jsonb_agg(p.value ->> 'id' ORDER BY p.ord), '[]'::jsonb) INTO v_ids
      FROM jsonb_array_elements(v_periods) WITH ORDINALITY AS p(value, ord);
    UPDATE public.team_storage_billing_owner_state SET selection_hash = v_hash, selection_at = v_now,
        selected_bytes = v_selected::text, selection_source_version = 'logical-s3-v1',
        selection_policy_version = 'team-storage-1gb-3credits-week-v1', warned_period_ids = v_ids::json,
        updated_at = now()
     WHERE id = th;
    RETURN jsonb_build_object('frozen', true, 'held', false, 'idempotent', false, 'episode_id', v_episode,
        'unit_selection_hash', v_hash,
        'units', (SELECT coalesce(jsonb_agg(public.openmates_storage_safe_unit(u.value ->> 'unit_id',
                   u.value ->> 'kind', u.value ->> 'resource_id', (u.value ->> 'oldest_at')::bigint,
                   (u.value ->> 'bytes')::bigint, u.value ->> 'fingerprint') ORDER BY (u.value ->> 'unit_id') COLLATE "C"),
                   '[]'::jsonb) FROM jsonb_array_elements(v_sel) AS u),
        'period_ids', v_ids, 'total_bytes', v_total, 'selected_bytes', v_selected,
        'expected_after_bytes', v_total - v_selected);
END;
$fn$;

CREATE FUNCTION public.openmates_apply_team_storage_expiry(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
    th text; v_episode text; v_version bigint; v_now bigint; v_regions jsonb;
    o public.team_storage_billing_owner_state%ROWTYPE; per public.team_storage_billing_periods%ROWTYPE;
    account public.team_credit_accounts%ROWTYPE; v_period_ids jsonb; v_pids text[]; v_count bigint;
    v_changed boolean; v_charges text[]; v_first_due bigint; v_since timestamp; v_result jsonb;
BEGIN
    th := public.openmates_team_storage_request(input, ARRAY['protocol_version','hashed_team_id','episode_id',
        'expected_version','now_at','regions']);
    v_episode := public.openmates_storage_uuid(input -> 'episode_id', 'invalid_storage_episode');
    v_version := public.openmates_storage_int(input -> 'expected_version', 'invalid_account_version');
    v_now := public.openmates_storage_int(input -> 'now_at', 'invalid_storage_now');
    v_regions := public.openmates_storage_regions(input -> 'regions');
    o := public.openmates_team_storage_locked_owner(th);
    SELECT * INTO per FROM public.team_storage_billing_periods AS p
     WHERE p.hashed_team_id = th AND p.waived_episode_id = v_episode::uuid LIMIT 1;
    IF FOUND AND per.waiver_audit IS NOT NULL THEN
        RETURN per.waiver_audit::jsonb || jsonb_build_object('idempotent', true);
    END IF;
    IF o.expiry_audit IS NOT NULL AND (o.expiry_audit::jsonb ->> 'episode_id') = v_episode THEN
        RETURN o.expiry_audit::jsonb || jsonb_build_object('idempotent', true);
    END IF;
    IF o.episode_id::text IS DISTINCT FROM v_episode THEN
        PERFORM public.openmates_storage_fail(409, 'storage_episode_mismatch');
    END IF;
    account := public.openmates_sco_team_account(th);
    IF account.version IS DISTINCT FROM v_version THEN
        PERFORM public.openmates_storage_fail(409, 'stale_team_credit_balance');
    END IF;
    -- Role changes are concurrent writes: hold membership and Team status through
    -- the final receipt check and removal.
    LOCK TABLE public.team_memberships, public.teams IN SHARE ROW EXCLUSIVE MODE;
    IF NOT EXISTS (SELECT 1 FROM public.teams AS t WHERE t.hashed_team_id = th AND t.status = 'active') THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'team_inactive');
    END IF;
    IF NOT public.openmates_team_storage_expiry_gate(o, th, v_now) THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warning_gate');
    END IF;
    v_period_ids := o.warned_period_ids::jsonb;
    IF v_period_ids IS NULL OR jsonb_typeof(v_period_ids) <> 'array' OR jsonb_array_length(v_period_ids) = 0
       OR jsonb_array_length(v_period_ids) > 100 THEN
        PERFORM public.openmates_storage_fail(409, 'storage_warning_periods_missing');
    END IF;
    SELECT array_agg(p.value) INTO v_pids FROM jsonb_array_elements_text(v_period_ids) AS p(value);
    SELECT count(*), coalesce(bool_or(w.state IS DISTINCT FROM 'unpaid'), false), array_agg(w.charge_id),
           (array_agg(w.credits_due ORDER BY w.period_start_at))[1]
      INTO v_count, v_changed, v_charges, v_first_due FROM (
        SELECT * FROM public.team_storage_billing_periods AS p
         WHERE p.id = ANY (v_pids) AND p.hashed_team_id = th ORDER BY p.period_start_at ASC FOR UPDATE) AS w;
    IF v_count <> jsonb_array_length(v_period_ids) OR v_changed THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warned_debt_changed');
    END IF;
    IF account.balance_credits IS NULL OR account.balance_credits >= v_first_due THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'payment_available');
    END IF;
    IF (SELECT count(*) FROM (SELECT 1 FROM public.team_credit_events AS e
                               WHERE e.event_id = ANY (v_charges) FOR SHARE) AS c) > 0 THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'warned_payment_committed');
    END IF;
    v_since := to_timestamp(coalesce(o.selection_at, 0)) AT TIME ZONE 'UTC';
    IF EXISTS (SELECT 1 FROM public.team_storage_billing_periods AS p
                WHERE p.hashed_team_id = th AND p.state = 'paid' AND p.created_at >= v_since)
       OR EXISTS (SELECT 1 FROM public.team_storage_billing_periods AS p
                    JOIN public.team_credit_events AS e ON e.event_id = p.charge_id
                   WHERE p.hashed_team_id = th AND p.created_at >= v_since) THEN
        RETURN jsonb_build_object('applied', false, 'held', true, 'reason', 'later_paid_storage');
    END IF;
    v_result := public.openmates_storage_expiry_core(true, NULL, th, v_episode,
        o.selection_hash, o.selection_source_version, v_now, v_regions, v_period_ids);
    IF (v_result ->> 'applied')::boolean IS NOT TRUE THEN RETURN v_result; END IF;
    PERFORM public.openmates_team_storage_reset_warning(th);
    UPDATE public.team_storage_billing_owner_state SET expiry_audit = v_result::json WHERE id = th;
    RETURN v_result || jsonb_build_object('idempotent', false);
END;
$fn$;

DO $grants$
DECLARE f text;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'openmates_freeze_storage_warning_units', 'openmates_list_storage_warning_units',
        'openmates_apply_storage_expiry', 'openmates_freeze_team_storage_warning_units',
        'openmates_apply_team_storage_expiry'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%I(jsonb) FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(jsonb) TO om_data_storage_billing', f);
    END LOOP;
    FOREACH f IN ARRAY ARRAY[
        'openmates_storage_json_compact(jsonb)',
        'openmates_storage_unit_fingerprint(text, text, bigint, bigint, jsonb, jsonb)',
        'openmates_storage_object_identity_hash(text, text)',
        'openmates_storage_safe_unit(text, text, text, bigint, bigint, text)',
        'openmates_storage_lock_expiry_references()',
        'openmates_storage_current_total(text, text, text)',
        'openmates_storage_independently_referenced(jsonb, jsonb, jsonb)',
        'openmates_storage_blocked_writers(jsonb)', 'openmates_storage_regions(jsonb)',
        'openmates_storage_discover_units(text, text, bigint)',
        'openmates_storage_ref_inventory(jsonb)', 'openmates_storage_object_refs(jsonb)',
        'openmates_storage_unit_objects(jsonb)',
        'openmates_storage_expiry_core(boolean, text, text, text, text, text, bigint, jsonb, jsonb)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    END LOOP;
END;
$grants$;
