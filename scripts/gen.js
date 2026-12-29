require('../utils/env');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { generateForAccount } = require('../src/factory/generate');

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
    const videos = await generateForAccount(createRepo(db), accountId, n);
    for (const v of videos) console.log([v.id, v.status, v.styleId, v.topic, v.mp4Path || '', v.error || ''].join('\t'));
    if (videos.some(v => v.status === 'failed')) process.exitCode = 1;
  } finally {
    await db.close();
  }
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
