// Several Directus processes: one owner for background work.
// contract-test-file: tooling
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownsBackgroundWork } from '../src/index.js';

test('only the first Directus process owns the commit listener', () => {
  assert.equal(ownsBackgroundWork({}), true);
  assert.equal(ownsBackgroundWork({ NODE_APP_INSTANCE: '0' }), true);
  assert.equal(ownsBackgroundWork({ NODE_APP_INSTANCE: '1' }), false);
  assert.equal(ownsBackgroundWork({ NODE_APP_INSTANCE: '2' }), false);
});
