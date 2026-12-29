const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startMockAliasmode } = require('./helpers/mock-aliasmode');
const client = require('../src/factory/publish/aliasmode/client');

let mock;
const proofDir = path.join(__dirname, '..', '..', 'proof');
const saved = {};

before(async () => {
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(os.tmpdir(), 'factory-no-env-' + process.pid);
  mock = await startMockAliasmode({ apiKey: 'local-key' });
  process.env.ALIASMODE_API_URL = mock.url;
  process.env.ALIASMODE_API_KEY = 'local-key';
});

after(async () => {
  await mock.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
});

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('start profile, connectOverCDP, open page, screenshot, stop cleanly', async () => {
  const shot = path.join(proofDir, 'step7-aliasmode-mock-profile.png');
  let pid;
  const title = await client.withProfile('prof_test', async page => {
    pid = mock.pid('prof_test');
    assert.ok(alive(pid), 'chrome is running after start');
    assert.equal(await client.isActive('prof_test'), true);
    await page.setContent('<html><body style="font:40px sans-serif"><h1>aliasmode profile prof_test</h1><p>connected over CDP</p></body></html>');
    fs.mkdirSync(proofDir, { recursive: true });
    await page.screenshot({ path: shot });
    return page.locator('h1').textContent();
  });
  assert.equal(title, 'aliasmode profile prof_test');
  assert.ok(fs.statSync(shot).size > 1000);
  assert.equal(mock.running.has('prof_test'), false, 'profile stopped');
  assert.equal(alive(pid), false, 'chrome process exited');
  assert.equal(await client.isActive('prof_test'), false);
  assert.ok(mock.calls.some(c => c.startsWith('/api/v1/browser/start?user_id=prof_test')));
  assert.ok(mock.calls.some(c => c.startsWith('/api/v1/browser/stop?user_id=prof_test')));
});

test('profile is stopped even when the task throws', async () => {
  await assert.rejects(client.withProfile('prof_test', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(mock.running.size, 0);
});

test('unknown profile and wrong api key fail clearly', async () => {
  await assert.rejects(client.withProfile('nope', async () => {}), err => err instanceof client.ConfigError && /not found: check aliasProfileId/.test(err.message));
  process.env.ALIASMODE_API_KEY = 'wrong';
  await assert.rejects(client.startProfile('prof_test'), /API key/);
  process.env.ALIASMODE_API_KEY = 'local-key';
  await assert.rejects(client.startProfile(''), err => err instanceof client.ConfigError && /no aliasProfileId/.test(err.message));
});
