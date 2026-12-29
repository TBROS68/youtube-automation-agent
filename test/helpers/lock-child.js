// Child worker for the lock-lease test: slow fake aliasmode upload that records start/end times.
const fs = require('node:fs');
const { openFactoryDb, createRepo } = require('../../src/factory/db');
const { registerAdapter } = require('../../src/factory/publish');
const { tick } = require('../../src/factory/worker');

(async () => {
  const [dbFile, logFile, ttl] = process.argv.slice(2);
  const repo = createRepo(await openFactoryDb(dbFile));
  registerAdapter('aliasmode', async video => {
    fs.appendFileSync(logFile, 'start ' + process.pid + ' ' + video.id + ' ' + Date.now() + '\n');
    await new Promise(r => setTimeout(r, 3000));
    fs.appendFileSync(logFile, 'end ' + process.pid + ' ' + video.id + ' ' + Date.now() + '\n');
    return { ok: true, postUrl: 'https://example.test/' + video.id };
  });
  await tick(repo, { now: new Date('2026-12-30T12:00:00Z'), generate: null, lockOpts: { ttlMs: Number(ttl) } });
  await repo.db.close();
})().catch(err => { console.error(err); process.exit(1); });
