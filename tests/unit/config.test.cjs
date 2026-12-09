const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const index = path.resolve(__dirname, '../../server/index.js');
function validate(origin) {
  return spawnSync(process.execPath, [index, '--check-config'], {
    cwd: os.tmpdir(), encoding: 'utf8', timeout: 5000,
    env: { ...process.env, NODE_ENV: 'production', CLIENT_ORIGIN: origin },
  });
}
test('production configuration requires explicit HTTP/HTTPS origins', () => {
  for (const origin of ['', '*', 'ftp://example.test', 'not-a-url']) {
    const result = validate(origin);
    assert.ifError(result.error);
    assert.notEqual(result.status, 0, origin);
  }
  for (const origin of ['https://gooddamn.test', 'https://a.test, https://b.test']) {
    const result = validate(origin);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /config_valid/);
  }
});
