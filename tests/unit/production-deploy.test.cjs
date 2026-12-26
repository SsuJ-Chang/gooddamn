const assert = require('node:assert/strict');
const { test } = require('node:test');

test('production deployment accepts only the isolated production workers.dev origin', async () => {
  const { productionOrigin } = await import('../../scripts/deploy-worker-production.mjs');
  assert.equal(productionOrigin('https://gooddamn-production.gooddamn.workers.dev/'),
    'https://gooddamn-production.gooddamn.workers.dev');
  for (const value of [undefined, 'http://gooddamn-production.gooddamn.workers.dev',
    'https://gooddamn.rj-tw.com', 'https://gooddamn-staging.gooddamn.workers.dev',
    'https://gooddamn-production.gooddamn.workers.dev/path',
    'https://user@gooddamn-production.gooddamn.workers.dev']) {
    assert.throws(() => productionOrigin(value));
  }
});
