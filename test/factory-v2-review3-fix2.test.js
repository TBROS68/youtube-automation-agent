// v2 review round 3 fix 2: a video with no body content is skipped before render, and a rendered video whose
// length is outside the platform range is never approved, even on an autoPost account.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { saveIdeas } = require('../src/factory/ideas/store');
const { generateBatch } = require('../src/factory/batch');
const { fixtureMp4 } = require('./helpers/fixture-mp4');


async function setup(platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-r3f2-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  const repo = createRepo(db);
  const c = await repo.createClient({ name: 'R3' });
  const a = await repo.createAccount({ clientId: c.id, platform, handle: '@r3', nicheId: 'crypto-defi', postWindows: ['07:00-09:00'] });
  await db.run('UPDATE accounts SET autoPost = 1 WHERE id = ?', [a.id]);
  return { dir, db, repo, a };
}

test('no body content: skipped before render, not approved', async () => {
  const { dir, db, repo, a } = await setup('tiktok');
  try {
    await saveIdeas(repo, [{ nicheId: 'crypto-defi', source: 'x_trend', sourceUrl: 'https://x.com/a/status/1', topic: 'https://t.co/xyz', angle: '' }]);
    let calls = 0;
    const [v] = await generateBatch(repo, a.id, 1, { render: async () => { calls++; return { mp4: fixtureMp4() }; } });
    assert.equal(calls, 0, 'not rendered');
    assert.equal(v.status, 'failed');
    assert.match(v.error, /skipped before render: no body content/);
  } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('long Vietnamese topic on tiktok: body kept, planned length in 61-90s, rendered and approved', async () => {
  const { dir, db, repo, a } = await setup('tiktok');
  try {
    const long = 'Cách mình dùng công cụ trí tuệ nhân tạo để tóm tắt tài liệu dài và ghi chú các cuộc họp mỗi ngày';
    await saveIdeas(repo, [{ nicheId: 'crypto-defi', source: 'x_trend', sourceUrl: 'https://x.com/a/status/2', topic: long, angle: '' }]);
    let planned;
    const [v] = await generateBatch(repo, a.id, 1, { render: async (style, variant) => { planned = variant; return { mp4: fixtureMp4() }; } });
    assert.ok(planned, 'rendered');
    assert.ok(!planned.skip, planned.skip);
    assert.ok(planned.lines.join(' ').includes('ghi chú các cuộc họp mỗi ngày'), JSON.stringify(planned.lines));
    assert.ok(planned.targetSec >= 61 && planned.targetSec <= 90, String(planned.targetSec));
    assert.equal(v.status, 'approved', v.error || '');
  } finally { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

