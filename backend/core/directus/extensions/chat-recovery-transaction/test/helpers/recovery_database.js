/* Transactional in-memory Directus double for the recovery extension tests. */
export function fakeDatabase(seed, injectedFailure = null, routingSchema = false) {
  const rows = structuredClone(seed);
  const storedValue = (table, field, value) => {
    if (table === 'messages' && field === 'queue_aborted_stage_tokens' && value != null) {
      // node-postgres sends a bare JS array as a PostgreSQL array literal. A JSON
      // column accepts the empty literal '{}' as an object; nonempty literals fail.
      return JSON.parse(Array.isArray(value) ? `{${value.join(',')}}` : value);
    }
    return structuredClone(value);
  };
  let transactions = 0;
  let transactionTail = Promise.resolve();
  const shareLocks = [];
  const rawStatements = [];
  const lockEvents = [];
  const firstReads = [];
  const failureCounts = new Map();
  const compare = (left, operator, right) => {
    const a = left instanceof Date ? left.getTime() : left;
    const b = right instanceof Date ? right.getTime() : right;
    if (operator === '>') return a > b;
    if (operator === '>=') return a >= b;
    if (operator === '<') return a < b;
    if (operator === '<=') return a <= b;
    return a === b;
  };
  const maybeFail = (operation, table) => {
    const key = `${operation}:${table}`;
    const count = (failureCounts.get(key) ?? 0) + 1;
    failureCounts.set(key, count);
    if (injectedFailure?.operation === operation && injectedFailure.table === table
      && (injectedFailure.occurrence ?? 1) === count) throw new Error(`injected ${key} failure`);
  };
  const makeClient = (store) => {
    const client = (table) => {
      const predicates = [];
      const orders = [];
      let limitCount = Infinity;
      const matching = () => (store[table] ?? [])
        .filter((row) => predicates.every((predicate) => predicate(row)))
        .sort((left, right) => {
          for (const [field, direction] of orders) {
            if (left[field] === right[field]) continue;
            return (left[field] < right[field] ? -1 : 1) * (direction === 'desc' ? -1 : 1);
          }
          return 0;
        })
        .slice(0, limitCount);
      const addWhere = (args) => {
        if (typeof args[0] === 'function') {
          let matches = () => true;
          const clause = (nested) => {
            const checks = [];
            const nestedQuery = {
              where(...values) { checks.push(values); return nestedQuery; },
              andWhere(...values) { checks.push(values); return nestedQuery; },
            };
            if (typeof nested[0] === 'function') nested[0].call(nestedQuery);
            else checks.push(nested);
            return (row) => checks.every((values) => {
              if (typeof values[0] === 'object') return Object.entries(values[0]).every(([key, value]) => compare(row[key], '=', value));
              const [field, operator, value] = values.length === 2 ? [values[0], '=', values[1]] : values;
              return compare(row[field], operator, value);
            });
          };
          const group = {
            where(...values) { const before = matches, next = clause(values); matches = row => before(row) && next(row); return group; },
            andWhere(...values) { return group.where(...values); },
            orWhere(...values) { const before = matches, next = clause(values); matches = row => before(row) || next(row); return group; },
          };
          args[0].call(group);
          predicates.push(row => matches(row));
        } else if (typeof args[0] === 'object') {
          predicates.push((row) => Object.entries(args[0]).every(([key, value]) => compare(row[key], '=', value)));
        } else {
          const [field, operator, value] = args.length === 2 ? [args[0], '=', args[1]] : args;
          predicates.push((row) => compare(row[field], operator, value));
        }
      };
      const query = {
        where(...args) { addWhere(args); return query; },
        andWhere(...args) { addWhere(args); return query; },
        whereRaw(sql, bindings) {
          if (sql === "coalesce(scope,'chat') = 'chat'") {
            predicates.push(row => (row.scope ?? 'chat') === 'chat');
          } else if (sql === '(created_at, id) > (?, ?::uuid)') {
            predicates.push((row) => compare(row.created_at, '>', bindings[0])
              || (compare(row.created_at, '=', bindings[0]) && compare(row.id, '>', bindings[1])));
          } else if (sql === `EXISTS (SELECT 1 FROM chats c WHERE c.id = ${table}.chat_id AND c.hashed_team_id IS NOT NULL)`) {
            predicates.push((row) => (store.chats ?? []).some((chat) => chat.id === row.chat_id && chat.hashed_team_id != null));
          } else if (sql === 'NOT EXISTS (SELECT 1 FROM chat_recovery_outputs o WHERE o.preflight_id = chat_turn_preflights.id AND o.deleted_at IS NULL)') {
            predicates.push((row) => !(store.chat_recovery_outputs ?? []).some((output) => output.preflight_id === row.id && output.deleted_at == null));
          } else if (sql === "(output_asset_references::jsonb @> ?::jsonb OR (output_asset_references IS NOT NULL AND jsonb_typeof(output_asset_references::jsonb) <> 'array'))") {
            rawStatements.push({ sql, bindings: structuredClone(bindings) });
            const identity = JSON.parse(bindings[0])[0];
            predicates.push((row) => {
              if (row.output_asset_references == null) return false;
              let entries = row.output_asset_references;
              try { if (typeof entries === 'string') entries = JSON.parse(entries); } catch { return true; }
              return !Array.isArray(entries) || entries.some(entry => entry && Object.entries(identity)
                .every(([key, value]) => entry[key] === value));
            });
          } else if (["(EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(output_asset_references::jsonb) = 'array' THEN output_asset_references::jsonb ELSE '[]'::jsonb END) asset WHERE asset->> ? = ANY(?::text[])) OR jsonb_typeof(output_asset_references::jsonb) <> 'array')",
            "(EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(output_asset_references::jsonb) = 'array' THEN output_asset_references::jsonb ELSE '[]'::jsonb END) asset WHERE asset->> ? = ANY(?::text[]) AND asset->>'hashed_message_id' = ?) OR jsonb_typeof(output_asset_references::jsonb) <> 'array')"].includes(sql)) {
            const [field, ids, messageHash] = bindings;
            predicates.push(row => {
              let entries = row.output_asset_references;
              if (entries == null) return false;
              try { if (typeof entries === 'string') entries = JSON.parse(entries); } catch { return true; }
              return !Array.isArray(entries) || entries.some(entry => entry && ids.includes(entry[field])
                && (messageHash == null || entry.hashed_message_id === messageHash));
            });
          } else {
            throw new Error(`unsupported fake whereRaw: ${sql}`);
          }
          return query;
        },
        whereNull(field) { predicates.push((row) => row[field] == null); return query; },
        whereNotNull(field) { predicates.push((row) => row[field] != null); return query; },
        whereIn(field, values) { predicates.push((row) => values.includes(row[field])); return query; },
        whereNotIn(field, values) { predicates.push((row) => !values.includes(row[field])); return query; },
        forUpdate() { lockEvents.push(`row:${table}`); return query; },
        forShare() { shareLocks.push(table); return query; },
        orderBy(field, direction = 'asc') { orders.push([field, direction]); return query; },
        limit(value) { limitCount = value; return query; },
        async first() {
          const row = matching()[0];
          firstReads.push({ table, id: row?.id });
          return row;
        },
        async select(fields) {
          return matching().map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])));
        },
        async pluck(field) { return matching().map((row) => row[field]); },
        async insert(value) {
          maybeFail('insert', table);
          store[table] ??= [];
          for (const row of Array.isArray(value) ? value : [value]) {
            const stored = Object.fromEntries(Object.entries(row)
              .map(([field, value]) => [field, storedValue(table, field, value)]));
            if (table === 'chat_recovery_protocol_state') {
              for (const field of ['active_legacy_tasks', 'legacy_task_lifecycle']) {
                if (typeof stored[field] === 'string') stored[field] = JSON.parse(stored[field]);
              }
            }
            store[table].push(stored);
          }
          return 1;
        },
        async update(values) {
          maybeFail('update', table);
          const found = matching();
          for (const row of found) {
            for (const [field, value] of Object.entries(values)) {
              if (table === 'chat_recovery_protocol_state'
                && ['active_legacy_tasks', 'legacy_task_lifecycle'].includes(field)
                && typeof value === 'string') {
                row[field] = JSON.parse(value);
              } else {
                row[field] = value?.rawExpression === `${field} + 1`
                  ? row[field] + 1 : storedValue(table, field, value);
              }
            }
          }
          return found.length;
        },
        async delete() {
          maybeFail('delete', table);
          const found = new Set(matching());
          store[table] = (store[table] ?? []).filter((row) => !found.has(row));
          return found.size;
        },
      };
      return query;
    };
    if (routingSchema) client.schema = {
      hasTable: async (table) => table === 'chat_routing_proofs',
      hasColumn: async (table, column) => table === 'chat_turn_preflights' && column === 'routing_message_digest',
    };
    client.raw = (value, bindings) => {
      rawStatements.push({ sql: value, bindings: structuredClone(bindings) });
      if (typeof value === 'string' && value.includes('pg_advisory_xact_lock')) {
        lockEvents.push(`advisory:${bindings?.[0]}`);
      }
      return typeof value === 'string' && /\w+ \+ 1/.test(value) ? { rawExpression: value } : value;
    };
    return client;
  };
  const database = makeClient(rows);
  database.rows = rows;
  Object.defineProperty(database, 'transactions', { get: () => transactions });
  Object.defineProperty(database, 'shareLocks', { get: () => [...shareLocks] });
  Object.defineProperty(database, 'rawStatements', { get: () => [...rawStatements] });
  Object.defineProperty(database, 'lockEvents', { get: () => [...lockEvents] });
  Object.defineProperty(database, 'firstReads', { get: () => [...firstReads] });
  database.transaction = async (callback) => {
    const run = transactionTail.then(async () => {
      transactions += 1;
      const working = structuredClone(rows);
      const result = await callback(makeClient(working));
      for (const key of new Set([...Object.keys(rows), ...Object.keys(working)])) rows[key] = working[key] ?? [];
      return result;
    });
    transactionTail = run.catch(() => undefined);
    return run;
  };
  return database;
}
