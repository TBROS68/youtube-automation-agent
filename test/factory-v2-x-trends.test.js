// v2 step 4: X trend ideas from a mock of X API v2 recent search (fixture data is fake).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { getNiche } = require('../src/factory/niches');
const { xTrendIdeas, queryFor } = require('../src/factory/ideas/x-trends');
const { saveIdeas, listIdeas } = require('../src/factory/ideas/store');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'x-recent-search.json'), 'utf8'));
let server, calls, dir, db, repo;
const saved = {};

before(async () => {
  for (const k of ['X_BEARER_TOKEN', 'X_API_BASE', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(os.tmpdir(), 'factory-no-env-' + process.pid);
  calls = [];
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push({ path: u.pathname, auth: req.headers.authorization, query: u.searchParams.get('query') });
    if (req.headers.authorization !== 'Bearer test-token') { res.writeHead(401); return res.end('{"title":"Unauthorized"}'); }
    const q = u.searchParams.get('query') || '';
    const body = /crypto/.test(q) ? fixture['crypto-defi'] : fixture['ai-tools'];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.X_API_BASE = 'http://127.0.0.1:' + server.address().port;
  process.env.X_BEARER_TOKEN = 'test-token';
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-x-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});
after(async () => {
  server.close();
  await db.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('each niche gets >= 10 x_trend ideas with source urls, ranked by engagement', async () => {
  for (const id of ['crypto-defi', 'ai-tools']) {
    const niche = await getNiche(repo, id);
    const ideas = await xTrendIdeas(niche);
    assert.ok(ideas.length >= 10, id + ' ' + ideas.length);
    for (const i of ideas) {
      assert.equal(i.source, 'x_trend');
      assert.match(i.sourceUrl, /^https:\/\/x\.com\/fixture_[a-z0-9_]+\/status\/\d+$/);
      assert.ok(i.topic.length > 0 && !/https?:/.test(i.topic));
      assert.ok(i.hook.includes(i.topic));
    }
    for (let k = 1; k < ideas.length; k++) assert.ok(ideas[k - 1].score >= ideas[k].score);
    await saveIdeas(repo, ideas);
    assert.equal((await saveIdeas(repo, ideas)).length, 0, 'saving again skips duplicates');
    assert.ok((await listIdeas(repo, { nicheId: id })).length >= 10);
  }
  assert.ok(calls.every(c => c.path === '/2/tweets/search/recent' && c.auth === 'Bearer test-token'));
  assert.match(queryFor(await getNiche(repo, 'ai-tools')), /ai tool/);
});

test('missing token is a config error', async () => {
  const t = process.env.X_BEARER_TOKEN;
  delete process.env.X_BEARER_TOKEN;
  await assert.rejects(xTrendIdeas(await getNiche(repo, 'ai-tools')), /X_BEARER_TOKEN is not set/);
  process.env.X_BEARER_TOKEN = t;
});
