// v2 review round 3 fix 7: basedOnFakeData is stored on the video, so list_pending (approval queue) shows it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveMetric } = require('../src/factory/metrics/collect');
const { generateBatch } = require('../src/factory/batch');
const { saveIdeas } = require('../src/factory/ideas/store');
const { transition } = require('../src/factory/state');
const { queue } = require('../src/factory/approval');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

test('a demo batch video keeps basedOnFakeData in the db and in list_pending', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r3f7-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const previous = process.env.FACTORY_DEMO;
  const made = [];
  try {
    const c = await repo.createClient({ name: 'R3F7' });
    const account = handle => repo.createAccount({ clientId: c.id, platform: 'tiktok', handle, nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
    const source = await account('@source');
    const [, second] = await saveIdeas(repo, [
      { nicheId: 'crypto-defi', source: 'llm', topic: 'Bitcoin', angle: 'Bitcoin rose this week.', score: 2 },
      { nicheId: 'crypto-defi', source: 'llm', topic: 'Ethereum', angle: 'Ethereum rose this week.', score: 1 }
    ]);
    const v = await repo.createVideo({ accountId: source.id, topic: 'Ethereum', styleId: 'chat' });
    for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) { transition(v, to); await repo.updateVideo(v.id, { status: v.status }); }
    await repo.updateVideo(v.id, { hookId: 'crypto-defi:3', ideaId: second.id });
    await saveMetric(repo, v.id, 72, { views: 5000 }, { fake: true });

    const render = async () => ({ mp4: fixtureMp4() });
    process.env.FACTORY_DEMO = '1';
    const demo = await account('@demo');
    const [d] = await generateBatch(repo, demo.id, 1, { render });
    made.push(d);
    assert.equal(d.status, 'awaiting_approval', d.error || '');
    assert.equal(d.basedOnFakeData, true);
    assert.equal((await repo.getVideo(d.id)).basedOnFakeData, true, 'stored');

    delete process.env.FACTORY_DEMO;
    const plain = await account('@plain');
    const [p] = await generateBatch(repo, plain.id, 1, { render });
    made.push(p);
    assert.equal((await repo.getVideo(p.id)).basedOnFakeData, false);

    const pending = await queue(repo);
    assert.equal(pending.find(x => x.id === d.id).basedOnFakeData, true, 'list_pending shows the flag');
    assert.equal(pending.find(x => x.id === p.id).basedOnFakeData, false);
  } finally {
    if (previous === undefined) delete process.env.FACTORY_DEMO; else process.env.FACTORY_DEMO = previous;
    for (const x of made) if (x.mp4Path) fs.rmSync(x.mp4Path, { force: true });
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
