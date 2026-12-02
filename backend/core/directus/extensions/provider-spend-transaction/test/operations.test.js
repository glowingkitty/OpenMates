// contract-test-file: infrastructure
import assert from 'node:assert/strict';
import test from 'node:test';
import { isAuthorized } from '../src/index.js';
import { admissionOutcome, currentPool, nextMonthlyExpiry } from '../src/operations.js';

const NOW = new Date('2027-01-20T13:00:00.000Z');
const FINISH = new Date('2027-01-20T13:05:00.000Z');
const row = {
  id: 'test-credit',
  grant_microusd: '200000000',
  remaining_microusd: '40000000',
  expires_at: '2027-01-31T12:15:00.000Z',
  renewal_day: 31,
  monthly_grant_microusd: '200000000',
  allow_paid: false,
};

test('a calendar renewal preserves the original day after a short month', () => {
  const feb = nextMonthlyExpiry(row.expires_at, row.renewal_day);
  assert.equal(feb.toISOString(), '2027-02-28T12:15:00.000Z');
  assert.equal(nextMonthlyExpiry(feb, row.renewal_day).toISOString(), '2027-03-31T12:15:00.000Z');
  assert.equal(currentPool(row, new Date('2027-05-01T00:00:00.000Z')).remaining_microusd, 200_000_000);
});

test('one-off grants expire even with an unused balance', () => {
  const now = new Date('2027-02-01T00:00:00.000Z');
  const pool = currentPool({ ...row, monthly_grant_microusd: null }, now);
  assert.equal(admissionOutcome(pool, null, 2, now, now), 'credit_unavailable');
  assert.equal(admissionOutcome({ ...pool, allow_paid: true }, null, 2, now, now), 'paid_allowed');
});

test('a hold requires enough credit to cover the full request', () => {
  const pool = currentPool(row, NOW);
  assert.equal(admissionOutcome(pool, null, 40_000_000, FINISH, NOW), 'covered');
  assert.equal(admissionOutcome(pool, null, 40_000_001, FINISH, NOW), 'credit_unavailable');
  assert.equal(admissionOutcome({ ...pool, allow_paid: true }, null, 40_000_001, FINISH, NOW), 'paid_allowed');
});

test('neither a key nor a credit period can expire by the request deadline', () => {
  const pool = currentPool(row, NOW);
  assert.equal(admissionOutcome(pool, FINISH.toISOString(), 1, FINISH, NOW), 'key_expiring');
  assert.equal(admissionOutcome({ ...pool, expires_at: FINISH.toISOString() }, null, 1, FINISH, NOW), 'credit_unavailable');
});

test('transaction access requires the configured internal token', () => {
  assert.equal(isAuthorized('example', 'example'), true);
  assert.equal(isAuthorized('another', 'example'), false);
  assert.equal(isAuthorized(undefined, 'example'), false);
  assert.equal(isAuthorized('', ''), false);
});
