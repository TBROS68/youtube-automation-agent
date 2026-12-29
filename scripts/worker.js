require('../utils/env');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { loadSettings } = require('../src/factory/settings');
const { runWorker, tick } = require('../src/factory/worker');

(async () => {
  loadSettings();
  const repo = createRepo(await openFactoryDb());
  if (process.argv.includes('--once')) {
    const done = await tick(repo);
    for (const v of done) console.log([v.id, v.status, v.postUrl || '', v.error || ''].join('\t'));
    process.exit(0);
  }
  console.log('worker running, Ctrl+C to stop');
  await runWorker(repo);
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
