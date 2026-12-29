// Regression: postUrl is only stored when it is an http(s) URL, at every write path.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFactoryDb, createRepo } = require('../src/factory/db');

test('non-http(s) postUrl from an adapter is stored as null', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-review5-'));
  const db = await openFactoryDb(path.join(dir, 'factory.db'));
  try {
    const repo = createRepo(db);
    const c = await repo.createClient({ name: 'R5' });
    const a = await repo.createAccount({ clientId: c.id, platform: 'youtube', handle: '@r5', postWindows: ['07:00-09:00'] });
    const v = await repo.createVideo({ accountId: a.id, topic: 't', script: 's' });
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', '//evil.example']) {
      const att = await repo.createPostAttempt({ videoId: v.id, route: 'aliasmode' });
      assert.equal((await repo.finishPostAttempt(att.id, { ok: true, postUrl: bad })).postUrl, null, bad);
      assert.equal((await repo.updateVideo(v.id, { postUrl: bad })).postUrl, null, bad);
    }
    const att = await repo.createPostAttempt({ videoId: v.id, route: 'aliasmode' });
    assert.equal((await repo.finishPostAttempt(att.id, { ok: true, postUrl: 'https://youtube.com/shorts/abc' })).postUrl, 'https://youtube.com/shorts/abc');
    assert.equal((await repo.updateVideo(v.id, { postUrl: 'https://youtube.com/shorts/abc' })).postUrl, 'https://youtube.com/shorts/abc');
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
