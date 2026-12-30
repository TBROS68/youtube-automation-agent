// v2 review round 3 fix 4: hooks must not promise content a video without an AI writer cannot deliver.
// Only neutral templates remain, also for niches saved earlier in the db.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { SEED, getNiche, listNiches, seedNiches } = require('../src/factory/niches');
const { makeVariant } = require('../src/factory/variants');

const BAD = [
  '{topic} đang âm thầm thay đổi thị trường', '3 điều ít ai để ý về {topic}', '{topic}: giải thích trong 60 giây',
  'Đừng dùng {topic} trước khi biết điều này', '3 công cụ AI thay thế cho {topic}', 'Công cụ AI này làm {topic} trong 1 phút',
  'Trước và sau khi dùng AI cho {topic}', '{topic} nhanh hơn với AI', 'Ít người biết công cụ AI này: {topic}'
];

test('seed niches only have neutral hook templates', () => {
  for (const n of SEED) for (const t of n.hookTemplates) {
    assert.ok(!BAD.includes(t), n.id + ' ' + t);
    assert.match(t, /\?$/, t);
  }
});

test('a niche saved earlier with promising templates reads back neutral ones, and hooks use them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r3f4-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  try {
    await seedNiches(repo);
    await db.run('UPDATE niches SET hookTemplates = ? WHERE id = ?', [JSON.stringify(BAD.slice(0, 4)), 'crypto-defi']);
    await db.run('UPDATE niches SET hookTemplates = ? WHERE id = ?', [JSON.stringify([...BAD.slice(4), 'Vì sao {topic} được chú ý tuần này?']), 'ai-tools']);
    for (const n of [...await listNiches(repo), await getNiche(repo, 'crypto-defi')]) {
      assert.ok(n.hookTemplates.length >= 3);
      for (const t of n.hookTemplates) assert.ok(!BAD.includes(t), n.id + ' ' + t);
    }
    const niche = await getNiche(repo, 'crypto-defi');
    for (const t of niche.hookTemplates) {
      const v = makeVariant({ topic: 'Stablecoin payments', angle: 'Stablecoin payments grew this week.', hookTemplate: t }, niche, 'tiktok');
      assert.ok(!/3 điều|giải thích trong 60|Đừng dùng|âm thầm/.test(v.title), v.title);
    }
  } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
