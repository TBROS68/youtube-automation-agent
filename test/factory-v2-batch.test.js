// v2 step 6: batch generation from saved ideas and niche hooks (render stubbed).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let dir, db, repo;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-batch-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});
after(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const fakeRender = async () => ({ mp4: fixtureMp4(), jobId: 'fake' });

test('5 videos each trace to an idea, hook and style; unsafe idea is blocked', async () => {
  const c = await repo.createClient({ name: 'B' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@b', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
  await saveIdeas(repo, [
    ...Array.from({ length: 5 }, (_, i) => ({ nicheId: 'crypto-defi', source: 'x_trend', sourceUrl: 'https://x.com/f/status/' + i, topic: 'chủ đề số ' + i, angle: 'ý một; ý hai', score: 1 - i / 10 })),
    { nicheId: 'crypto-defi', source: 'x_trend', sourceUrl: 'https://x.com/f/status/bad', topic: 'coin chắc chắn lãi', score: 2 }
  ]);
  const vids = await generateBatch(repo, a.id, 6, { render: fakeRender });
  assert.equal(vids.length, 6);
  assert.equal(vids[0].status, 'failed');
  assert.match(vids[0].error, /safety filter: chắc chắn lãi/);
  const ok = vids.slice(1);
  assert.equal(new Set(ok.map(v => v.ideaId)).size, 5);
  for (const v of ok) {
    assert.equal(v.status, 'awaiting_approval');
    assert.ok(v.ideaId && v.hookId && v.styleId && v.variant === 'tiktok');
    assert.ok(v.durationSec > 0);
    assert.match(v.script, /Không phải lời khuyên tài chính/);
  }
  assert.equal(new Set(ok.map(v => v.hookId)).size, 4); // crypto-defi has 4 neutral templates
});

test('account without nicheId cannot use idea batch', async () => {
  const c = await repo.createClient({ name: 'C' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@c', postWindows: ['07:00-09:00'] });
  await assert.rejects(generateBatch(repo, a.id, 1, { render: fakeRender }), /no nicheId/);
});
