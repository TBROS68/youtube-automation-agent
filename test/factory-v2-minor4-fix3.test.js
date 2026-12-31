// v2 minor fix 3: bad ideas are dropped for every account; exhausted batches return and log a reason.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');

async function setup(ideas) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r4f3-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const c = await repo.createClient({ name: 'R4' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@r4', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'], postsPerDay: 3 });
  const saved = await saveIdeas(repo, ideas.map(i => ({ nicheId: 'crypto-defi', source: 'x_trend', ...i })));
  return { dir, db, repo, a, saved, close: async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a bad idea is dropped for all accounts and exhausted batches return and log the reason', async t => {
  const h = await setup([{ topic: 'https://t.co/xyz', angle: '' }]);
  const logs = [];
  t.mock.method(console, 'warn', (...args) => logs.push(args.join(' ')));
  const render = async () => { throw new Error('a bad idea must not render'); };
  try {
    const first = await generateBatch(h.repo, h.a.id, 1, { render });
    assert.equal(first.length, 1);
    assert.equal(first[0].status, 'failed');
    assert.match(first.reason, /no usable ideas for niche crypto-defi/);
    assert.equal((await h.db.get('SELECT status FROM ideas WHERE id = ?', [h.saved[0].id])).status, 'dropped');

    const clients = await h.db.all('SELECT * FROM clients');
    const other = await h.repo.createAccount({ clientId: clients[0].id, platform: 'instagram', handle: '@other', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
    for (const account of [h.a.id, other.id]) {
      logs.length = 0;
      const next = await generateBatch(h.repo, account, 2, { render });
      assert.equal(next.length, 0);
      assert.match(next.reason, /collect more ideas/);
      assert.equal(logs.length, 1);
      assert.ok(logs[0].includes(next.reason));
      assert.equal((await h.repo.listVideos({ accountId: account })).length, account === h.a.id ? 1 : 0);
    }

    // A database from before this change stored the skipped idea as used.
    await h.db.run("UPDATE ideas SET status = 'used' WHERE id = ?", [h.saved[0].id]);
    const legacy = await generateBatch(h.repo, other.id, 1, { render });
    assert.equal(legacy.length, 0);
    assert.match(legacy.reason, /no usable ideas/);
    assert.equal((await h.db.get('SELECT status FROM ideas WHERE id = ?', [h.saved[0].id])).status, 'dropped');
  } finally { await h.close(); }
});
