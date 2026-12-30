require('../utils/env');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { generateForAccount } = require('../src/factory/generate');
const { generateBatch } = require('../src/factory/batch');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

(async () => {
  const accountId = arg('account');
  const n = Number(arg('n') || 1);
  if (!accountId || !Number.isInteger(n) || n < 1) {
    console.error('usage: node scripts/gen.js --account <id> --n <count>');
    process.exit(2);
  }
  const db = await openFactoryDb();
  try {
    // --ideas: v2 batch from saved ideas and niche hooks
    const videos = await (process.argv.includes('--ideas') ? generateBatch : generateForAccount)(createRepo(db), accountId, n);
    for (const v of videos) console.log([v.id, v.status, v.styleId, v.topic, v.mp4Path || '', v.error || '', ...(v.ideaId ? [v.ideaId, v.hookId, v.variant, v.durationSec + 's'] : [])].join('\t'));
    if (videos.some(v => v.status === 'failed')) process.exitCode = 1;
  } finally {
    await db.close();
  }
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
