// v2 step 5: TikTok Creative Center via mock aliasmode (fixture page), competitors via rea-video breakdown.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { startMockAliasmode } = require('./helpers/mock-aliasmode');
const { startCreativeCenter } = require('./helpers/fixture-creative-center');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { getNiche } = require('../src/factory/niches');
const { tiktokTrendIdeas } = require('../src/factory/ideas/tiktok-trends');
const { competitorIdeas, hookStructure } = require('../src/factory/ideas/competitors');
const { fixtureMp4 } = require('./helpers/fixture-mp4');

let mock, site, dir, db, repo;
const saved = {};
before(async () => {
  for (const k of ['ALIASMODE_API_URL', 'ALIASMODE_API_KEY', 'FACTORY_ENV_FILE']) saved[k] = process.env[k];
  process.env.FACTORY_ENV_FILE = path.join(os.tmpdir(), 'factory-no-env-' + process.pid);
  delete process.env.ALIASMODE_API_KEY;
  mock = await startMockAliasmode();
  site = await startCreativeCenter();
  process.env.ALIASMODE_API_URL = mock.url;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-src-'));
  db = await openFactoryDb(path.join(dir, 'factory.db'));
  repo = createRepo(db);
});
after(async () => {
  await mock.close();
  await site.close();
  await db.close();
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : process.env[k] = v;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tiktok trends: >= 5 ideas per niche from the creative center page, profile stopped after', async () => {
  for (const id of ['crypto-defi', 'ai-tools']) {
    const ideas = await tiktokTrendIdeas(await getNiche(repo, id), { profileId: 'prof_test', url: site.url, repo });
    assert.ok(ideas.length >= 5, id + ' ' + ideas.length);
    for (const i of ideas) {
      assert.equal(i.source, 'tiktok_trend');
      assert.match(i.sourceUrl, /hashtag\/detail\//);
    }
    const tags = ideas.map(i => i.topic);
    assert.ok(!tags.includes('#cooking') && !tags.includes('#travel'), 'off-niche hashtags filtered: ' + tags);
  }
  assert.equal(mock.running.size, 0);
});

test('competitor hook structure is read from a rea-video breakdown', () => {
  const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'rea-breakdown.json'), 'utf8'));
  const h = hookStructure(b);
  assert.equal(h.durationSec, 40);
  assert.equal(h.shots, 1);
  assert.deepEqual(h.madeWith, ['code_render']);
});

function hasRea() {
  try { execFileSync(process.env.REA_VIDEO_BIN || 'rea-video', ['--help'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('competitors: real rea-video breakdown gives an idea with breakdown json', { skip: !hasRea() && 'rea-video not installed' }, async () => {
  const niche = await getNiche(repo, 'crypto-defi');
  const list = [{ nicheId: 'crypto-defi', channel: '@sample', url: 'https://example.invalid/sample', title: 'sample clip', videoPath: fixtureMp4() }];
  const ideas = await competitorIdeas(niche, list, { breakdownDir: path.join(dir, 'bd') });
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].source, 'competitor');
  assert.ok(fs.existsSync(ideas[0].breakdownPath));
  assert.match(ideas[0].angle, /shots/);
});
