// v2 review fix 3: fake (fake=1) metrics must not change what learn picks once real metrics exist.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveMetric } = require('../src/factory/metrics/collect');
const { computeStats, planNextBatch } = require('../src/factory/learn');
const { transition } = require('../src/factory/state');

test('fake metrics do not flip the learned hook chosen from real metrics', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-fix3-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  try {
    const c = await repo.createClient({ name: 'F3' });
    const account = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@f3', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
    const posted = async (hookId, styleId, views, fake) => {
      const v = await repo.createVideo({ accountId: account.id, topic: 'topic ' + hookId, styleId });
      for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) {
        transition(v, to);
        await repo.updateVideo(v.id, { status: v.status });
      }
      await repo.updateVideo(v.id, { hookId, variant: 'tiktok' });
      await saveMetric(repo, v.id, 72, { views, likes: 1, comments: 1, shares: 1 }, { fake });
    };
    // Real metrics: hook 1 beats hook 0.
    for (const v of [900, 1000, 1100]) await posted('crypto-defi:0', 'terminal', v, false);
    for (const v of [2800, 3000, 3200]) await posted('crypto-defi:1', 'poster', v, false);
    const before = (await planNextBatch(repo, account, 5)).picks.map(p => p.hookId);
    assert.equal(before[0], 'crypto-defi:1');

    // FAKE metrics that favour hook 0.
    for (const v of [90000, 95000, 99000]) await posted('crypto-defi:0', 'terminal', v, true);
    const after = (await planNextBatch(repo, account, 5)).picks.map(p => p.hookId);
    assert.equal(after[0], 'crypto-defi:1', 'fake data changed the pick: ' + after.join(','));
    assert.deepEqual(after, before);

    // Insights still see the fake data, labelled.
    const all = await computeStats(repo, { nicheId: 'crypto-defi' });
    assert.equal(all.fake, true);
    assert.equal(all.posts, 9);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
