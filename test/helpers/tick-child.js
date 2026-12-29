// Child worker process for the cross-process test: fake aliasmode adapter that logs each call to a file.
const fs = require('node:fs');
const { openFactoryDb, createRepo } = require('../../src/factory/db');
const { registerAdapter } = require('../../src/factory/publish');
const { tick } = require('../../src/factory/worker');

(async () => {
  const [dbFile, logFile] = process.argv.slice(2);
  const repo = createRepo(await openFactoryDb(dbFile));
  registerAdapter('aliasmode', async video => {
    fs.appendFileSync(logFile, process.pid + ' ' + video.id + '\n');
    await new Promise(r => setTimeout(r, 300));
    return { ok: true, postUrl: 'https://example.test/' + video.id };
  });
  await tick(repo, { now: new Date('2026-12-30T12:00:00Z'), generate: null });
  await repo.db.close();
})().catch(err => { console.error(err); process.exit(1); });
