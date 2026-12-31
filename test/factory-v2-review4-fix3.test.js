// v2 review round 4 fix 3: skipped ideas are marked used, replaced by another idea, and logged by the worker.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');
const { tick } = require('../src/factory/worker');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

async function setup(ideas) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r4f3-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const c = await repo.createClient({ name: 'R4' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@r4', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'], postsPerDay: 3 });
  const saved = await saveIdeas(repo, ideas.map(i => ({ nicheId: 'crypto-defi', source: 'x_trend', ...i })));
  return { dir, db, repo, a, saved, close: async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('worker logs a skipped idea once, marks it used and does not retry it', async t => {
  const h = await setup([{ topic: 'https://t.co/xyz', angle: '' }]);
  const logs = [];
  t.mock.method(console, 'warn', (...args) => logs.push(args.join(' ')));
  try {
    const opts = { now: new Date('2026-12-30T12:00:00Z'), collectMetrics: false };
    await tick(h.repo, opts);
    await tick(h.repo, opts);
    const videos = await h.repo.listVideos({ accountId: h.a.id });
    assert.equal(videos.length, 1);
    assert.equal(videos[0].status, 'failed');
    assert.equal((await h.db.get('SELECT status FROM ideas WHERE id = ?', [h.saved[0].id])).status, 'dropped');
    const skipped = logs.filter(l => l.includes('skipped before render'));
    assert.equal(skipped.length, 1, logs.join('\n'));
    assert.ok(skipped[0].includes(h.saved[0].id) && skipped[0].includes('no body content'));
    const again = await generateBatch(h.repo, h.a.id, 2);
    assert.equal(again.length, 0);
    assert.match(again.reason, /no usable ideas for niche crypto-defi/);
  } finally { await h.close(); }
});

test('a skipped video is replaced by a video from the next idea', async () => {
  const h = await setup([
    { topic: 'https://t.co/xyz', angle: '', score: 2 },
    { topic: 'Bitcoin', angle: 'Bitcoin developers released a new wallet.', score: 1 }
  ]);
  let rendered = null;
  try {
    const made = await generateBatch(h.repo, h.a.id, 1, { render: async () => ({ mp4: fixtureMp4() }) });
    rendered = made.find(v => v.mp4Path);
    assert.equal(made.length, 2);
    assert.equal(made[0].status, 'failed');
    assert.equal(made[1].status, 'awaiting_approval', made[1].error || '');
    assert.equal(made[1].ideaId, h.saved[1].id);
  } finally {
    if (rendered) fs.rmSync(rendered.mp4Path, { force: true });
    await h.close();
  }
});
