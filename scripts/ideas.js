// Collect topic ideas. usage: node scripts/ideas.js --source x [--niche crypto-defi] [--limit 10]
require('../utils/env');
const { openFactoryDb, createRepo } = require('../src/factory/db');
const { getNiche, listNiches } = require('../src/factory/niches');
const { xTrendIdeas } = require('../src/factory/ideas/x-trends');
const { saveIdeas, listIdeas } = require('../src/factory/ideas/store');
const { loadSettings } = require('../src/factory/settings');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

(async () => {
  loadSettings();
  const source = arg('source') || 'x';
  if (source !== 'x') {
    console.error('only --source x is supported here');
    process.exit(2);
  }
  const db = await openFactoryDb();
  const repo = createRepo(db);
  try {
    const niches = arg('niche') ? [await getNiche(repo, arg('niche'))] : (await listNiches(repo)).filter(n => ['crypto-defi', 'ai-tools'].includes(n.id));
    for (const niche of niches) {
      if (!niche) throw new Error('niche not found');
      const ideas = await xTrendIdeas(niche, { limit: Number(arg('limit') || 10) });
      const saved = await saveIdeas(repo, ideas);
      console.log(`# ${niche.id}: ${ideas.length} ideas from x (${saved.length} new)`);
      for (const i of await listIdeas(repo, { nicheId: niche.id, source: 'x_trend' })) {
        console.log([i.id, i.score, i.sourceUrl, i.topic].join('\t'));
      }
    }
  } finally {
    await db.close();
  }
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
