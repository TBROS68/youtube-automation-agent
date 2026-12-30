// v2 step 9: stats and next-batch choice, on FAKE metrics (labelled fake=1).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveMetric } = require('../src/factory/metrics/collect');
const { computeStats, planNextBatch } = require('../src/factory/learn');
const { generateBatch } = require('../src/factory/batch');
const { saveIdeas } = require('../src/factory/ideas/store');
const { transition } = require('../src/factory/state');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let dir, db, repo, account, previousDemo;
before(async () => {
  previousDemo = process.env.FACTORY_DEMO;
  process.env.FACTORY_DEMO = '1';
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-learn-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  const c = await repo.createClient({ name: 'L' });
  account = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@l', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
});
after(async () => {
  if (previousDemo === undefined) delete process.env.FACTORY_DEMO; else process.env.FACTORY_DEMO = previousDemo;
  await db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

async function posted(hookId, styleId, views, ideaId) {
  let v = await repo.createVideo({ accountId: account.id, topic: 'topic ' + hookId, styleId });
  for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) {
    transition(v, to);
    await repo.updateVideo(v.id, { status: v.status });
  }
  await repo.updateVideo(v.id, { hookId, ideaId: ideaId ?? null, variant: 'tiktok' });
  await saveMetric(repo, v.id, 72, { views, likes: 1, comments: 1, shares: 1 }, { fake: true });
}

test('hook A with 3x the views of hook B: next batch leans to A, keeps 20% exploration', async () => {
  // FAKE data
  for (const v of [2800, 3000, 3200]) await posted('crypto-defi:0', 'terminal', v);
  for (const v of [900, 1000, 1100]) await posted('crypto-defi:1', 'poster', v);
  const stats = await computeStats(repo, { nicheId: 'crypto-defi' });
  assert.equal(stats.fake, true);
  assert.equal(stats.hooks[0].key, 'crypto-defi:0');
  assert.equal(stats.hooks[0].medianViews, 3000);
  assert.equal(stats.hooks[1].medianViews, 1000);

  const plan = await planNextBatch(repo, account, 10);
  const hooks = plan.picks.map(p => p.hookId);
  const a = hooks.filter(h => h === 'crypto-defi:0').length;
  const explore = plan.picks.filter(p => p.explore).length;
  assert.ok(a >= 7, 'leans to A: ' + hooks.join(','));
  assert.equal(explore, 2, 'about 20% explore');
  assert.ok(hooks.some(h => h !== 'crypto-defi:0'), 'some non-A picks');
  assert.equal(plan.picks.filter(p => p.styleId === 'terminal').length >= 7, true);

  await saveIdeas(repo, Array.from({ length: 10 }, (_, i) => ({ nicheId: 'crypto-defi', source: 'llm', topic: 'ý tưởng ' + i, angle: 'a; b', score: 1 - i / 20 })));
  const vids = await generateBatch(repo, account.id, 10, { render: async () => ({ mp4: fixtureMp4() }) });
  assert.ok(vids.every(v => v.basedOnFakeData === true), 'batch is labelled as based on fake data');
  const made = vids.map(v => v.hookId);
  assert.ok(made.filter(h => h === 'crypto-defi:0').length >= 7, made.join(','));
  assert.ok(made.some(h => h !== 'crypto-defi:0'), 'batch still tries other hooks');

  const out = [
    'FAKE metrics (fake=1), not real posts.',
    'stats hooks: ' + JSON.stringify(stats.hooks.map(h => [h.key, h.medianViews, h.posts])),
    'stats styles: ' + JSON.stringify(stats.styles.map(h => [h.key, h.medianViews, h.posts])),
    'plan hooks: ' + hooks.join(','),
    'plan styles: ' + plan.picks.map(p => p.styleId).join(','),
    'plan explore slots: ' + explore + '/10',
    'generated batch hooks: ' + made.join(','),
    'generated batch styles: ' + vids.map(v => v.styleId).join(',')
  ];
  const proof = path.join(__dirname, '..', '..', 'proof', 'v2');
  fs.mkdirSync(proof, { recursive: true });
  fs.writeFileSync(path.join(proof, 'step9-learn.txt'), out.join('\n') + '\n');
});
