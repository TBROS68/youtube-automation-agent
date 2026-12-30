// Ideas from X: recent posts matching the niche keywords, ranked by engagement.
// Needs an X API bearer token (X_BEARER_TOKEN). X_API_BASE overrides the host for tests.
const { loadSettings } = require('../settings');

const QUERIES = {
  'crypto-defi': '(crypto OR defi OR bitcoin OR ethereum) -is:retweet -is:reply',
  'ai-tools': '("ai tool" OR "ai tools" OR chatgpt OR "ai agent") -is:retweet -is:reply'
};

function queryFor(niche) {
  return QUERIES[niche.id] || (niche.hashtags || []).map(h => h.replace(/^#/, '')).join(' OR ') || niche.name;
}

async function searchRecent(query, { maxResults = 50 } = {}) {
  loadSettings();
  const token = process.env.X_BEARER_TOKEN;
  if (!token) throw Object.assign(new Error('X_BEARER_TOKEN is not set'), { configError: true });
  const base = (process.env.X_API_BASE || 'https://api.x.com').replace(/\/+$/, '');
  const u = new URL(base + '/2/tweets/search/recent');
  u.searchParams.set('query', query);
  u.searchParams.set('max_results', String(Math.min(100, Math.max(10, maxResults))));
  u.searchParams.set('tweet.fields', 'public_metrics,created_at,author_id,lang');
  u.searchParams.set('expansions', 'author_id');
  u.searchParams.set('user.fields', 'username');
  const res = await fetch(u, { headers: { authorization: 'Bearer ' + token } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`x api ${res.status}: ${body.title || body.detail || 'error'}`);
  return body;
}

const engagement = m => (m.like_count || 0) + 2 * (m.retweet_count || 0) + 3 * (m.reply_count || 0) + 2 * (m.quote_count || 0);

// First sentence of the post, without links and mentions, as topic.
function topicOf(text) {
  const clean = String(text).replace(/https?:\/\/\S+/g, '').replace(/@\w+/g, '').replace(/#/g, '').replace(/\s+/g, ' ').trim();
  const first = clean.split(/(?<=[.!?])\s+|\n/)[0] || clean;
  return first.slice(0, 120);
}

// Turn a recent-search response into ideas (not saved).
function ideasFromResponse(body, niche, hookTemplates) {
  const users = new Map(((body.includes && body.includes.users) || []).map(u => [u.id, u.username]));
  const posts = (body.data || []).filter(p => p.text && topicOf(p.text).length >= 12);
  const ranked = posts.map(p => ({ p, e: engagement(p.public_metrics || {}) })).sort((a, b) => b.e - a.e);
  const top = ranked.length ? ranked[0].e || 1 : 1;
  return ranked.map(({ p, e }, i) => {
    const username = users.get(p.author_id) || 'i';
    const topic = topicOf(p.text);
    const tpl = hookTemplates[i % hookTemplates.length] || '{topic}';
    return {
      nicheId: niche.id,
      source: 'x_trend',
      sourceUrl: `https://x.com/${username}/status/${p.id}`,
      topic,
      hook: tpl.replace('{topic}', topic),
      angle: String(p.text).replace(/https?:\/\/\S+/g, '').trim().slice(0, 500),
      score: Math.round((e / top) * 100) / 100
    };
  });
}

async function xTrendIdeas(niche, { limit = 10 } = {}) {
  const body = await searchRecent(queryFor(niche));
  return ideasFromResponse(body, niche, niche.hookTemplates || ['{topic}']).slice(0, Math.max(limit, 10));
}

module.exports = { xTrendIdeas, ideasFromResponse, queryFor, searchRecent };
