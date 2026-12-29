// Step 11: error handling with fake publish adapters. Nothing is posted anywhere.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { registerAdapter } = require('../src/factory/publish');
const { tick } = require('../src/factory/worker');
const { transition } = require('../src/factory/state');

let dir, db, repo, client;
const calls = [];
let aliasBehavior = async () => ({ ok: true, postUrl: 'https://example.test/alias' });
let zernioBehavior = async () => ({ ok: true, postUrl: 'https://example.test/zernio' });
let aliasRunning = 0, aliasMaxRunning = 0;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-worker-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  client = await repo.createClient({ name: 'W' });
  registerAdapter('aliasmode', async (video, account) => {
    aliasRunning++;
    aliasMaxRunning = Math.max(aliasMaxRunning, aliasRunning);
    calls.push(['aliasmode', video.id, account.id]);
    try {
      await new Promise(r => setTimeout(r, 20));
      return await aliasBehavior(video, account);
    } finally {
      aliasRunning--;
    }
  });
  registerAdapter('zernio', async (video, account) => {
    calls.push(['zernio', video.id, account.id]);
    return zernioBehavior(video, account);
  });
});

after(async () => {
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  aliasMaxRunning = 0;
  aliasBehavior = async () => ({ ok: true, postUrl: 'https://example.test/alias' });
  zernioBehavior = async () => ({ ok: true, postUrl: 'https://example.test/zernio' });
});

const NOW = new Date('2026-12-30T12:00:00Z');

async function dueVideo(account, at = '2026-12-30T11:00:00Z') {
  const v = await repo.createVideo({ accountId: account.id, topic: 'w' });
  for (const to of ['rendered', 'approved', 'scheduled']) {
    transition(v, to);
    await repo.updateVideo(v.id, { status: v.status });
  }
  return repo.updateVideo(v.id, { scheduledAt: at });
}

async function account(fields) {
  return repo.createAccount({ clientId: client.id, platform: 'tiktok', handle: '@w' + Math.random().toString(36).slice(2, 6),
    postWindows: ['07:00-09:00'], postsPerDay: 1, aliasProfileId: 'p', ...fields });
}

const run = () => tick(repo, { now: NOW, generate: null });

test('logged out -> account needs_login, falls back to zernio when zernioAccountId is set', async () => {
  const a = await account({ zernioAccountId: 'acc_z' });
  const v = await dueVideo(a);
  aliasBehavior = async () => ({ ok: false, error: 'logged out: /login', needsLogin: true });
  await run();
  assert.equal((await repo.getAccount(a.id)).status, 'needs_login');
  const saved = await repo.getVideo(v.id);
  assert.equal(saved.status, 'posted');
  assert.equal(saved.postUrl, 'https://example.test/zernio');
  const attempts = await repo.listPostAttempts(v.id);
  assert.deepEqual(attempts.map(x => [x.route, x.ok]), [['aliasmode', false], ['zernio', true]]);
});

test('captcha -> needs_login; without zernioAccountId the video fails and is not retried', async () => {
  const a = await account({});
  const v = await dueVideo(a);
  aliasBehavior = async () => ({ ok: false, error: 'captcha shown', needsLogin: true });
  await run();
  assert.equal((await repo.getAccount(a.id)).status, 'needs_login');
  assert.equal((await repo.getVideo(v.id)).status, 'failed');
  await run();
  assert.equal(calls.filter(c => c[1] === v.id).length, 1, 'no retry while needs_login');
});

test('needs_login account posts later videos through zernio directly', async () => {
  const a = await account({ zernioAccountId: 'acc_z' });
  await repo.updateAccount(a.id, { status: 'needs_login' });
  const v = await dueVideo(a);
  await run();
  assert.deepEqual(calls.filter(c => c[1] === v.id).map(c => c[0]), ['zernio']);
  assert.equal((await repo.getVideo(v.id)).status, 'posted');
});

test('temporary errors are retried, at most 3 attempts in total', async () => {
  const a = await account({});
  const v = await dueVideo(a);
  aliasBehavior = async () => ({ ok: false, error: 'timeout' });
  await run();
  assert.equal((await repo.getVideo(v.id)).status, 'scheduled', 'retry scheduled');
  await run();
  await run();
  await run();
  assert.equal((await repo.listPostAttempts(v.id)).length, 3);
  assert.equal((await repo.getVideo(v.id)).status, 'failed');
});

test('a retry that succeeds posts the video', async () => {
  const a = await account({});
  const v = await dueVideo(a);
  let n = 0;
  aliasBehavior = async () => (++n === 1 ? { ok: false, error: 'timeout' } : { ok: true, postUrl: 'https://example.test/ok' });
  await run();
  await run();
  const saved = await repo.getVideo(v.id);
  assert.equal(saved.status, 'posted');
  assert.equal(saved.postUrl, 'https://example.test/ok');
});

test('aliasmode runs one at a time, videos not yet due are left alone', async () => {
  const accs = [await account({}), await account({}), await account({})];
  for (const a of accs) await dueVideo(a);
  const later = await account({});
  const future = await dueVideo(later, '2026-12-31T11:00:00Z');
  await run();
  assert.equal(aliasMaxRunning, 1);
  assert.equal(calls.filter(c => c[0] === 'aliasmode').length, 3);
  assert.equal((await repo.getVideo(future.id)).status, 'scheduled');
});

test('worker tops up stock with generate', async () => {
  const a = await account({ postsPerDay: 2 });
  const asked = [];
  await tick(repo, { now: NOW, generate: async (r, id, n) => { asked.push([id, n]); } });
  const mine = asked.find(x => x[0] === a.id);
  assert.deepEqual(mine, [a.id, 2]);
});
