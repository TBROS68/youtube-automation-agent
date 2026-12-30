// v2 step 1: niche profiles, seed, account.nicheId.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const { openFactoryDb, createRepo } = require('../src/factory/db');
const { createFactoryRouter } = require('../src/factory/routes');
const niches = require('../src/factory/niches');

let dir, db, repo, server, base;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-niches-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
  const app = express();
  app.use('/factory', express.json(), createFactoryRouter(repo));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  server.close();
  await db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('seeds crypto-defi and ai-tools with the plan lengths', async () => {
  const list = await niches.listNiches(repo);
  assert.deepEqual(list.map(n => n.id), ['ai-tools', 'crypto-defi']);
  for (const n of list) {
    assert.deepEqual(n.lengths, { tiktok: [61, 90], instagram: [15, 45], x: [20, 60], youtube: [30, 59] });
    assert.ok(n.hookTemplates.length >= 3);
  }
  assert.equal(list[1].disclaimer, 'Không phải lời khuyên tài chính.');
});

test('reseeding keeps an edited niche', async () => {
  await niches.upsertNiche(repo, { id: 'ai-tools', name: 'AI tools (edited)' });
  await niches.seedNiches(repo);
  assert.equal((await niches.getNiche(repo, 'ai-tools')).name, 'AI tools (edited)');
  await niches.upsertNiche(repo, { id: 'ai-tools', name: 'Công cụ AI' });
});

test('account can be given a nicheId, unknown nicheId is rejected', async () => {
  const c = await repo.createClient({ name: 'N' });
  const a = await repo.createAccount({ clientId: c.id, platform: 'tiktok', handle: '@n', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
  assert.equal(a.nicheId, 'crypto-defi');
  const b = await repo.updateAccount(a.id, { nicheId: 'ai-tools' });
  assert.equal(b.nicheId, 'ai-tools');
  await assert.rejects(repo.updateAccount(a.id, { nicheId: 'nope' }), /nicheId does not exist/);
  const plain = await repo.createAccount({ clientId: c.id, platform: 'x', handle: '@p', postWindows: ['07:00-09:00'] });
  assert.equal(plain.nicheId, null);
});

test('GET /factory/api/niches and PUT upsert', async () => {
  let r = await fetch(base + '/factory/api/niches');
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.deepEqual(list.map(n => n.id), ['ai-tools', 'crypto-defi']);
  r = await fetch(base + '/factory/api/niches/crypto-defi');
  assert.equal((await r.json()).name, 'Crypto / DeFi');
  r = await fetch(base + '/factory/api/niches/missing');
  assert.equal(r.status, 404);
  r = await fetch(base + '/factory/api/niches/cooking', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Cooking' }) });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).lengths.tiktok, [61, 90]);
  r = await fetch(base + '/factory/api/niches/bad', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', lengths: { tiktok: [90, 61] } }) });
  assert.equal(r.status, 400);
});
