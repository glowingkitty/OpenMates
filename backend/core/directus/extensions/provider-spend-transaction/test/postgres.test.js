// contract-test-file: infrastructure
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { executeOperation } from '../src/operations.js';

const connection = process.env.PROVIDER_SPEND_TEST_DATABASE;
const knexPath = process.env.PROVIDER_SPEND_TEST_KNEX;

test('a shared PostgreSQL pool serializes concurrent holds and reconciles each attempt once', {
  skip: !connection || !knexPath,
}, async () => {
  const knex = createRequire(import.meta.url)(knexPath);
  const schema = 'provider_spend_' + randomUUID().replaceAll('-', '');
  const database = knex({ client: 'pg', connection, searchPath: [schema], pool: { min: 0, max: 4 } });
  try {
    await database.schema.createSchema(schema);
    await database.raw(`
      CREATE TABLE provider_credit_pools (
        id text PRIMARY KEY, balance_source text, grant_microusd bigint NOT NULL, remaining_microusd bigint NOT NULL,
        expires_at timestamptz NOT NULL, renewal_day integer NOT NULL,
        budget_microusd bigint, tracked_commitment_microusd bigint NOT NULL,
        monthly_grant_microusd bigint, allow_paid boolean NOT NULL
      );
      CREATE TABLE provider_credit_keys (
        id text PRIMARY KEY, pool_id text NOT NULL, expires_at timestamptz
      );
      CREATE TABLE provider_credit_attempts (
        id uuid PRIMARY KEY, key_id text NOT NULL, pool_id text NOT NULL,
        period_end timestamptz NOT NULL, reserved_microusd bigint NOT NULL,
        settled_microusd bigint, created_at timestamptz NOT NULL, finish_by timestamptz NOT NULL
      );
    `);
    const now = new Date('2027-01-20T13:00:00.000Z');
    const send = (operation, data = {}) => (
      executeOperation(database, operation, { protocol_version: 1, ...data }, now)
    );
    await send('create_pool', {
      pool_id: 'shared', grant_microusd: 100, remaining_microusd: 100, allow_paid: false,
      expires_at: '2027-01-31T12:15:00.000Z', monthly_grant_microusd: 100,
    });
    const keyIds = ['first', 'second'];
    for (const key_id of keyIds) await send('bind_key', { pool_id: 'shared', key_id });
    const holds = keyIds.map((key_id) => ({
      key_id, attempt_id: randomUUID(), upper_bound_microusd: 60,
      finish_by: '2027-01-20T13:01:00.000Z',
    }));
    const admissions = await Promise.all(holds.map((hold) => send('reserve', hold)));
    assert.deepEqual(admissions.map((result) => result.reason).sort(), ['covered', 'credit_unavailable']);
    const winner = holds[admissions.findIndex((result) => result.admitted)];
    assert.equal((await send('reserve', winner)).reason, 'duplicate_attempt');
    assert.equal((await send('list')).pools[0].remaining_microusd, 40);

    // Updating a console snapshot preserves capacity for a request in flight.
    await send('reconcile_pool', { pool_id: 'shared', remaining_microusd: 100 });
    assert.equal((await send('list')).pools[0].remaining_microusd, 40);
    const settlement = { attempt_id: winner.attempt_id, actual_microusd: 20 };
    await Promise.all([send('settle', settlement), send('settle', settlement)]);
    assert.equal((await send('list')).pools[0].remaining_microusd, 80);
    await assert.rejects(send('settle', { ...settlement, actual_microusd: 19 }), { code: 'settlement_conflict' });

    await send('set_paid', { pool_id: 'shared', allow_paid: true });
    const paidAttempt = { ...winner, attempt_id: randomUUID(), upper_bound_microusd: 100 };
    assert.equal((await send('reserve', { ...paidAttempt, credit_only: true })).reason, 'credit_unavailable');
    await send('set_budget', { pool_id: 'shared', budget_microusd: 100 });
    assert.equal((await send('reserve', paidAttempt)).reason, 'budget_exhausted');
    await send('set_budget', { pool_id: 'shared', budget_microusd: 120 });
    assert.equal((await send('reserve', paidAttempt)).reason, 'paid_allowed');
    const history = await executeOperation(database, 'spend_history', { protocol_version: 1 },
      new Date('2027-01-21T11:00:00.000Z'));
    assert.deepEqual(history.daily, [{ pool_id: 'shared', day: '2027-01-20', settled_microusd: 20, held_microusd: 100 }]);
  } finally {
    await database.schema.dropSchemaIfExists(schema, true);
    await database.destroy();
  }
});
