// Supplier accounting uses integer microdollars. Row locks serialize all
// mutations of one pool, including when several keys share its credits.
const POOLS = 'provider_credit_pools';
const KEYS = 'provider_credit_keys';
const ATTEMPTS = 'provider_credit_attempts';
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_AMOUNT = 1_000_000_000_000;

export class ProviderSpendError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function requireValue(test, code, status = 400) {
  if (!test) throw new ProviderSpendError(status, code);
}

function identifier(value, pattern = ID) {
  requireValue(typeof value === 'string' && pattern.test(value), 'invalid_identifier');
  return value;
}

function amount(value, minimum = 0) {
  requireValue(Number.isSafeInteger(value) && value >= minimum && value <= MAX_AMOUNT, 'invalid_amount');
  return value;
}

function timestamp(value) {
  const date = new Date(value);
  requireValue(typeof value === 'string' && Number.isFinite(date.getTime())
    && date.toISOString() === value, 'invalid_timestamp');
  return date;
}

/** Calculate the next UTC boundary, retaining the original day in short months. */
export function nextMonthlyExpiry(previous, anchorDay) {
  const next = new Date(previous);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(anchorDay, lastDay));
  return next;
}

/** Project a pool into the current period without reviving a one-off grant. */
export function currentPool(row, now) {
  let expiresAt = new Date(row.expires_at);
  let balance = Number(row.remaining_microusd);
  let grant = Number(row.grant_microusd);
  let commitment = Number(row.tracked_commitment_microusd ?? 0);
  if (row.monthly_grant_microusd != null && expiresAt <= now) {
    do {
      expiresAt = nextMonthlyExpiry(expiresAt, row.renewal_day);
    } while (expiresAt <= now);
    grant = Number(row.monthly_grant_microusd);
    balance = grant;
    commitment = 0;
  }
  return {
    id: row.id,
    balance_source: row.balance_source ?? null,
    grant_microusd: grant,
    remaining_microusd: balance,
    tracked_commitment_microusd: commitment,
    budget_microusd: row.budget_microusd == null ? null : Number(row.budget_microusd),
    expires_at: expiresAt.toISOString(),
    monthly_grant_microusd: row.monthly_grant_microusd == null ? null : Number(row.monthly_grant_microusd),
    allow_paid: row.allow_paid,
    expired: expiresAt <= now,
  };
}

async function lockPool(trx, id, now) {
  const row = await trx(POOLS).where({ id }).forUpdate().first();
  requireValue(row, 'pool_not_found', 404);
  const pool = currentPool(row, now);
  if (pool.expires_at !== new Date(row.expires_at).toISOString()) {
    await trx(POOLS).where({ id }).update({
      expires_at: pool.expires_at,
      grant_microusd: pool.grant_microusd,
      remaining_microusd: pool.remaining_microusd,
      tracked_commitment_microusd: pool.tracked_commitment_microusd,
    });
  }
  return pool;
}

async function createPool(database, data, now) {
  const id = identifier(data.pool_id);
  const expiresAt = timestamp(data.expires_at);
  const grant = amount(data.grant_microusd);
  const remaining = amount(data.remaining_microusd);
  const monthlyGrant = data.monthly_grant_microusd == null ? null : amount(data.monthly_grant_microusd, 1);
  requireValue(data.balance_source == null || data.balance_source === 'openrouter', 'invalid_balance_source');
  requireValue(expiresAt > now && remaining <= grant && typeof data.allow_paid === 'boolean', 'invalid_pool');
  const row = {
    id,
    balance_source: data.balance_source ?? null,
    grant_microusd: grant,
    remaining_microusd: remaining,
    expires_at: expiresAt.toISOString(),
    renewal_day: expiresAt.getUTCDate(),
    monthly_grant_microusd: monthlyGrant,
    tracked_commitment_microusd: 0,
    budget_microusd: data.budget_microusd == null ? null : amount(data.budget_microusd),
    allow_paid: data.allow_paid,
  };
  const inserted = await database(POOLS).insert(row).onConflict('id').ignore().returning('id');
  requireValue(inserted.length === 1, 'pool_already_exists', 409);
  return currentPool(row, now);
}

async function reconcilePool(database, data, now) {
  const id = identifier(data.pool_id);
  const observed = amount(data.remaining_microusd);
  return database.transaction(async (trx) => {
    const pool = await lockPool(trx, id, now);
    requireValue(!pool.expired && observed <= pool.grant_microusd, 'invalid_pool_balance');
    if (data.expected_commitment_microusd !== undefined) {
      requireValue(data.expected_commitment_microusd === pool.tracked_commitment_microusd
        && data.expected_period_end === pool.expires_at
        && data.expected_balance_microusd === pool.remaining_microusd, 'balance_changed_during_refresh', 409);
    }
    const pending = await trx(ATTEMPTS)
      .where({ pool_id: id, period_end: pool.expires_at })
      .where('finish_by', '>', now).whereNull('settled_microusd')
      .select(trx.raw('SUM(reserved_microusd::bigint) AS total')).first();
    // A provider snapshot can lag an in-flight call. Retain all unresolved
    // holds. Reconcile again once their final cost is known.
    const remaining = observed - Number(pending.total ?? 0);
    await trx(POOLS).where({ id }).update({ remaining_microusd: remaining });
    return { ...pool, remaining_microusd: remaining };
  });
}

async function setPaid(database, data, now) {
  const id = identifier(data.pool_id);
  requireValue(typeof data.allow_paid === 'boolean', 'invalid_paid_policy');
  return database.transaction(async (trx) => {
    const pool = await lockPool(trx, id, now);
    await trx(POOLS).where({ id }).update({ allow_paid: data.allow_paid });
    return { ...pool, allow_paid: data.allow_paid };
  });
}

async function setBudget(database, data, now) {
  const id = identifier(data.pool_id);
  const budget = data.budget_microusd === null ? null : amount(data.budget_microusd);
  return database.transaction(async (trx) => {
    const pool = await lockPool(trx, id, now);
    await trx(POOLS).where({ id }).update({ budget_microusd: budget });
    return { ...pool, budget_microusd: budget };
  });
}

async function bindKey(database, data, now) {
  const id = identifier(data.key_id);
  const poolId = identifier(data.pool_id);
  const expiresAt = data.expires_at == null ? null : timestamp(data.expires_at).toISOString();
  return database.transaction(async (trx) => {
    const row = { id, pool_id: poolId, expires_at: expiresAt };
    // Both enrollment and reservation acquire the key row before the pool.
    // Previously dispatched attempts keep their original pool identifier.
    const [bound] = await trx(KEYS).insert(row).onConflict('id')
      .merge({ pool_id: poolId, expires_at: expiresAt }).returning('*');
    await lockPool(trx, poolId, now);
    return bound;
  });
}

/** Calculate the prospective admission outcome before starting supplier work. */
export function admissionOutcome(pool, keyExpiry, upperBound, finishBy, now) {
  if (keyExpiry && new Date(keyExpiry) <= finishBy) return 'key_expiring';
  if (pool.budget_microusd != null
      && pool.budget_microusd - pool.tracked_commitment_microusd < upperBound) {
    return 'budget_exhausted';
  }
  if (!pool.expired && new Date(pool.expires_at) > finishBy && pool.remaining_microusd >= upperBound) {
    return 'covered';
  }
  if (!pool.allow_paid) return 'credit_unavailable';
  if (!pool.expired && new Date(pool.expires_at) <= finishBy && new Date(pool.expires_at) > now) {
    return 'period_ending';
  }
  return 'paid_allowed';
}

async function reserve(database, data, now) {
  const keyId = identifier(data.key_id);
  const id = identifier(data.attempt_id, UUID);
  const upperBound = amount(data.upper_bound_microusd, 1);
  const finishBy = timestamp(data.finish_by);
  requireValue(finishBy > now, 'invalid_dispatch_deadline');
  requireValue(data.credit_only === undefined || typeof data.credit_only === 'boolean', 'invalid_credit_policy');
  return database.transaction(async (trx) => {
    const key = await trx(KEYS).where({ id: keyId }).forUpdate().first();
    requireValue(key, 'key_not_managed', 404);
    const pool = await lockPool(trx, key.pool_id, now);
    // A repeated reservation can be an ambiguous retry after dispatch. Never
    // grant it permission to send another provider request.
    const prior = await trx(ATTEMPTS).where({ id }).first();
    if (prior) return { admitted: false, reason: 'duplicate_attempt' };
    const routePool = data.credit_only === true ? { ...pool, allow_paid: false } : pool;
    const outcome = admissionOutcome(routePool, key.expires_at, upperBound, finishBy, now);
    if (!['covered', 'paid_allowed'].includes(outcome)) return { admitted: false, reason: outcome };
    const inserted = await trx(ATTEMPTS).insert({
      id, key_id: keyId, pool_id: pool.id, period_end: pool.expires_at,
      reserved_microusd: upperBound, settled_microusd: null, created_at: now, finish_by: finishBy,
    }).onConflict('id').ignore().returning('id');
    if (!inserted.length) return { admitted: false, reason: 'duplicate_attempt' };
    await trx(POOLS).where({ id: pool.id }).update({
      remaining_microusd: pool.remaining_microusd - upperBound,
      tracked_commitment_microusd: pool.tracked_commitment_microusd + upperBound,
    });
    return { admitted: true, reason: outcome };
  });
}

async function settle(database, data, now) {
  const id = identifier(data.attempt_id, UUID);
  const actual = amount(data.actual_microusd);
  return database.transaction(async (trx) => {
    const attempt = await trx(ATTEMPTS).where({ id }).first();
    requireValue(attempt, 'attempt_not_found', 404);
    const pool = await lockPool(trx, attempt.pool_id, now);
    const row = await trx(ATTEMPTS).where({ id }).first();
    if (row.settled_microusd != null) {
      requireValue(Number(row.settled_microusd) === actual, 'settlement_conflict', 409);
      return { settled: true };
    }
    const refund = Number(row.reserved_microusd) - actual;
    if (pool.expires_at === new Date(row.period_end).toISOString()) {
      await trx(POOLS).where({ id: pool.id }).update({
        remaining_microusd: pool.remaining_microusd + refund,
        tracked_commitment_microusd: pool.tracked_commitment_microusd - refund,
      });
    }
    await trx(ATTEMPTS).where({ id }).update({ settled_microusd: actual });
    return { settled: true };
  });
}

async function spendHistory(database, now) {
  const end = new Date(now.toISOString().slice(0, 10) + 'T00:00:00.000Z');
  const start = new Date(end.getTime() - 8 * 86_400_000);
  const data = await database(ATTEMPTS).select('pool_id')
    .select(database.raw("to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day"))
    .select(database.raw('COALESCE(SUM(settled_microusd::bigint), 0) AS settled'))
    .select(database.raw('COALESCE(SUM(reserved_microusd::bigint) FILTER (WHERE settled_microusd IS NULL), 0) AS held'))
    .where('created_at', '>=', start).where('created_at', '<', end)
    .groupBy('pool_id', database.raw('2')).orderBy('day').orderBy('pool_id');
  return { daily: data.map((row) => ({
    pool_id: row.pool_id, day: row.day, settled_microusd: Number(row.settled), held_microusd: Number(row.held),
  })) };
}

async function list(database, now) {
  const pools = (await database(POOLS).orderBy('id')).map((row) => currentPool(row, now));
  return { pools, keys: await database(KEYS).orderBy('id') };
}

/** Run exactly one versioned internal transaction. */
export async function executeOperation(database, operation, data, now = new Date()) {
  requireValue(data?.protocol_version === 1, 'unsupported_protocol');
  switch (operation) {
    case 'create_pool': return createPool(database, data, now);
    case 'reconcile_pool': return reconcilePool(database, data, now);
    case 'set_paid': return setPaid(database, data, now);
    case 'set_budget': return setBudget(database, data, now);
    case 'spend_history': return spendHistory(database, now);
    case 'bind_key': return bindKey(database, data, now);
    case 'reserve': return reserve(database, data, now);
    case 'settle': return settle(database, data, now);
    case 'list': return list(database, now);
    default: throw new ProviderSpendError(400, 'invalid_operation');
  }
}
