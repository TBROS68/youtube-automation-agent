// Ideas from TikTok Creative Center's popular hashtags page, opened in an aliasmode profile.
// The page markup is not checked against the live site: rows are read from links to hashtag pages.
const { withProfile } = require('../publish/aliasmode/client');

const TRENDS_URL = 'https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en';

// Read hashtag rows from the loaded page: [{ tag, url, posts }]
async function readHashtags(page) {
  return page.evaluate(() => {
    const rows = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/inspiration/popular/hashtag/detail"], a[href*="/tag/"]')) {
      const text = (a.innerText || '').replace(/\s+/g, ' ').trim();
      const m = /#?([\p{L}\p{N}_]+)/u.exec(text);
      if (!m || seen.has(m[1].toLowerCase())) continue;
      seen.add(m[1].toLowerCase());
      const posts = /([\d.,]+\s*[KMB]?)\s*(posts|bài)/i.exec(text);
      rows.push({ tag: m[1], url: new URL(a.getAttribute('href'), location.href).href, posts: posts ? posts[1] : null });
    }
    return rows;
  });
}

function parseCount(s) {
  if (!s) return 0;
  const m = /([\d.,]+)\s*([KMB]?)/i.exec(s);
  if (!m) return 0;
  return parseFloat(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1);
}

function ideasFromHashtags(rows, niche) {
  const words = (niche.hashtags || []).map(h => h.replace(/^#/, '').toLowerCase());
  const keys = niche.id === 'crypto-defi' ? ['crypto', 'defi', 'bitcoin', 'btc', 'eth', 'blockchain', 'web3']
    : niche.id === 'ai-tools' ? ['ai', 'aitools', 'aivideo', 'chatgpt', 'artificialintelligence', 'congcuai'] : words;
  // Whole-word match: the key is the tag, or a part of it split by _ . -, or the start of a longer tag when the key is 4+ chars
  // (#cryptonews). Short keys like "ai" never match inside a word ("said").
  const hit = (tag, k) => {
    const t = tag.toLowerCase();
    if (t === k || t.split(/[^\p{L}\p{N}]+/u).includes(k)) return true;
    return k.length >= 4 && t.startsWith(k);
  };
  const picked = rows.filter(r => keys.some(k => hit(r.tag, k)));
  const top = Math.max(1, ...picked.map(r => parseCount(r.posts)));
  const hooks = niche.hookTemplates || ['{topic}'];
  return picked.map((r, i) => {
    const topic = '#' + r.tag;
    return {
      nicheId: niche.id,
      source: 'tiktok_trend',
      sourceUrl: r.url,
      topic,
      hook: hooks[i % hooks.length].replace('{topic}', r.tag),
      angle: r.posts ? `${r.posts} posts on TikTok` : '',
      score: Math.round((parseCount(r.posts) / top) * 100) / 100
    };
  }).sort((a, b) => b.score - a.score);
}

async function tiktokTrendIdeas(niche, { profileId = process.env.FACTORY_TRENDS_PROFILE_ID, url = TRENDS_URL, limit = 5, repo, lockOpts } = {}) {
  // Same cross-process lock as posting and metrics: never stop a profile another job is using.
  const db = require('../db');
  const own = repo ? null : await db.openFactoryDb();
  try {
    const r = repo || db.createRepo(own);
    const { result: rows } = await require('../worker').withAliasLock(r, () => withProfile(profileId, async page => {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(3000);
      return readHashtags(page);
    }), lockOpts);
    return ideasFromHashtags(rows, niche).slice(0, Math.max(limit, 5));
  } finally {
    if (own) await own.close();
  }
}

module.exports = { tiktokTrendIdeas, ideasFromHashtags, readHashtags, TRENDS_URL };
