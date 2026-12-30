// v2 step 10: insights page and API.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');
const { saveMetric } = require('../src/factory/metrics/collect');
const { transition } = require('../src/factory/state');

test('insights API groups by niche and platform; page is served', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-ins-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const c = await repo.createClient({ name: 'I' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@i', nicheId: 'ai-tools', postWindows: ['07:00-09:00'] });
  let v = await repo.createVideo({ accountId: a.id, topic: 'demo', styleId: 'chat' });
  for (const to of ['rendered', 'approved', 'scheduled', 'posting', 'posted']) { transition(v, to); await repo.updateVideo(v.id, { status: v.status }); }
  await repo.updateVideo(v.id, { hookId: 'ai-tools:1' });
  await saveMetric(repo, v.id, 72, { views: 42 }, { fake: true });
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const data = await fetch(base + '/factory/api/insights?nicheId=ai-tools').then(r => r.json());
  assert.equal(data.length, 1);
  assert.equal(data[0].platform, 'x');
  assert.equal(data[0].hooks[0].key, 'ai-tools:1');
  assert.equal(data[0].fake, true);
  assert.deepEqual(await fetch(base + '/factory/api/insights?nicheId=crypto-defi').then(r => r.json()), []);
  const page = await fetch(base + '/factory/insights');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Báo cáo/);
  server.close();
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
