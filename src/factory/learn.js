// Feedback loop: rank hooks and styles by median views, pick the next batch 80% exploit / 20% explore.
const { getNiche } = require('./niches');
const { STARTERS } = require('./generate');

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// One row per posted video that has metrics: prefer the 72h snapshot, else 24h.
async function videoRows(repo, { nicheId, platform, realOnly } = {}) {
  return repo.db.all(
    `SELECT v.id AS videoId, v.hookId, v.styleId, v.ideaId, v.topic, a.platform, a.nicheId,
            COALESCE(m72.views, m24.views) AS views,
            m24.views AS views24, m72.views AS views72,
            MAX(COALESCE(m72.fake, 0), COALESCE(m24.fake, 0)) AS fake
     FROM videos v
     JOIN accounts a ON a.id = v.accountId
     LEFT JOIN metrics m24 ON m24.videoId = v.id AND m24.ageHours = 24
     LEFT JOIN metrics m72 ON m72.videoId = v.id AND m72.ageHours = 72
     WHERE v.status = 'posted' AND (m24.id IS NOT NULL OR m72.id IS NOT NULL)
       AND (? IS NULL OR a.nicheId = ?) AND (? IS NULL OR a.platform = ?)
       AND (? = 0 OR (COALESCE(m72.fake, 0) = 0 AND COALESCE(m24.fake, 0) = 0))`,
    [nicheId ?? null, nicheId ?? null, platform ?? null, platform ?? null, realOnly ? 1 : 0]);
}

function group(rows, keyFn) {
  const map = new Map();
  for (const r of rows) {
    const key = keyFn(r);
    if (key == null || r.views == null) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  return [...map.entries()].map(([key, list]) => ({
    key,
    posts: list.length,
    medianViews: median(list.map(r => r.views)),
    medianViews24: median(list.filter(r => r.views24 != null).map(r => r.views24)),
    medianViews72: median(list.filter(r => r.views72 != null).map(r => r.views72)),
    fake: list.some(r => r.fake)
  })).sort((a, b) => b.medianViews - a.medianViews);
}

// Stats by hook, style and topic for a niche (optionally one platform).
async function computeStats(repo, { nicheId, platform, realOnly } = {}) {
  const rows = await videoRows(repo, { nicheId, platform, realOnly });
  return {
    nicheId: nicheId ?? null,
    platform: platform ?? null,
    posts: rows.length,
    fake: rows.some(r => r.fake),
    hooks: group(rows, r => r.hookId),
    styles: group(rows, r => r.styleId),
    topics: group(rows, r => r.topic),
    ideas: group(rows, r => r.ideaId)
  };
}

// Rank candidates: known ones by median views (best first), unknown ones after, in given order.
function rank(candidates, stats) {
  const score = new Map(stats.map(s => [s.key, s.medianViews]));
  const known = candidates.filter(c => score.has(c)).sort((a, b) => score.get(b) - score.get(a));
  const unknown = candidates.filter(c => !score.has(c));
  return { known, unknown };
}

// n picks for one dimension. 80% exploit (best known), 20% explore (untried first, else the rest).
function pickDimension(candidates, stats, n, offset = 0) {
  const { known, unknown } = rank(candidates, stats);
  const explorePool = [...unknown, ...known.slice(1)];
  const exploreCount = Math.round(n * 0.2);
  const picks = [];
  let e = 0;
  for (let i = 0; i < n; i++) {
    // Spread explore slots through the batch: every 5th slot starting at the 5th.
    const explore = explorePool.length && (i % 5 === 4) && e < exploreCount;
    if (explore || !known.length) {
      const pool = explorePool.length ? explorePool : candidates;
      picks.push({ value: pool[(e + offset) % pool.length], explore: true });
      e++;
    } else {
      picks.push({ value: known[0], explore: false });
    }
  }
  return picks;
}

// Fake metrics steer choices only in explicit demo mode, and never for auto-posting accounts.
const allowFake = account => process.env.FACTORY_DEMO === '1' && !account.autoPost;

// Plan the next n videos for an account: hook template index + style for each.
async function planNextBatch(repo, account, n) {
  const niche = account.nicheId ? await getNiche(repo, account.nicheId) : null;
  if (!niche) return null;
  const real = await computeStats(repo, { nicheId: niche.id, platform: account.platform, realOnly: true });
  let stats = real;
  if (!real.posts && allowFake(account)) {
    // Real metrics on any platform of this niche replace fake ones.
    const nicheReal = await computeStats(repo, { nicheId: niche.id, realOnly: true });
    if (!nicheReal.posts) stats = await computeStats(repo, { nicheId: niche.id, platform: account.platform });
  }
  const hookIds = niche.hookTemplates.map((_, i) => `${niche.id}:${i}`);
  const styles = (account.styleIds || []).filter(s => STARTERS.includes(s));
  const pool = styles.length ? styles : niche.styleIds.filter(s => STARTERS.includes(s));
  const hooks = pickDimension(hookIds.length ? hookIds : [`${niche.id}:0`], stats.hooks, n);
  const stylePicks = pickDimension(pool.length ? pool : STARTERS, stats.styles, n, 1);
  return {
    fake: stats.fake,
    picks: hooks.map((h, i) => ({ hookId: h.value, styleId: stylePicks[i].value, explore: h.explore || stylePicks[i].explore }))
  };
}

module.exports = { median, computeStats, pickDimension, planNextBatch, allowFake };
