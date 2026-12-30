// Read view/like/comment/share counts of posted videos and store a Metric at 24h and 72h after posting.
// Pages are opened in the account's aliasmode profile. Selectors are not checked against the live sites.
const crypto = require('crypto');
const { withProfile } = require('../publish/aliasmode/client');

const AGES = [24, 72];

// "1.2K", "3,4 Tr", "12 N" -> number
function parseCount(text) {
  if (text == null) return null;
  const m = /([\d.,]+)\s*([KMB]|N|Tr)?/i.exec(String(text).trim());
  if (!m) return null;
  let num = m[1];
  // "1,234" thousands vs "1,2" decimal
  if (/^\d{1,3}(,\d{3})+$/.test(num)) num = num.replace(/,/g, '');
  else num = num.replace(',', '.');
  const mult = { k: 1e3, n: 1e3, m: 1e6, tr: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
  const v = parseFloat(num) * mult;
  return Number.isFinite(v) ? Math.round(v) : null;
}

const textOf = async (page, selector) => {
  const loc = page.locator(selector).first();
  if (!(await loc.count())) return null;
  const label = await loc.getAttribute('aria-label');
  return parseCount(label && /\d/.test(label) ? label : await loc.innerText());
};

// platform -> read counts from the opened post page
const READERS = {
  tiktok: async page => ({
    views: await textOf(page, '[data-e2e="video-views"], strong[data-e2e="play-count"]'),
    likes: await textOf(page, '[data-e2e="like-count"], strong[data-e2e="browse-like-count"]'),
    comments: await textOf(page, '[data-e2e="comment-count"], strong[data-e2e="browse-comment-count"]'),
    shares: await textOf(page, '[data-e2e="share-count"]')
  }),
  youtube: async page => ({
    views: await textOf(page, '#info .view-count, .view-count, [aria-label*="views"]'),
    likes: await textOf(page, 'like-button-view-model button, #like-button button'),
    comments: await textOf(page, '#comments-button button, ytd-comments-button'),
    shares: null
  }),
  x: async page => {
    const article = page.locator('article').first();
    const label = async testid => {
      const b = article.locator(`[data-testid="${testid}"]`).first();
      return (await b.count()) ? parseCount(await b.innerText()) : null;
    };
    return {
      views: await textOf(article, 'a[href$="/analytics"]'),
      likes: await label('like'),
      comments: await label('reply'),
      shares: await label('retweet')
    };
  },
  instagram: async page => {
    const body = await page.locator('body').innerText();
    const pick = re => { const m = re.exec(body); return m ? parseCount(m[1]) : null; };
    return {
      views: pick(/([\d.,]+\s*[KMB]?)\s*(?:views|lượt xem)/i),
      likes: pick(/([\d.,]+\s*[KMB]?)\s*(?:likes|lượt thích)/i),
      comments: pick(/([\d.,]+\s*[KMB]?)\s*(?:comments|bình luận)/i),
      shares: null
    };
  }
};

async function readPost(page, platform, url) {
  const reader = READERS[platform];
  if (!reader) throw new Error('unsupported platform: ' + platform);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  const counts = await reader(page);
  if (Object.values(counts).every(v => v == null)) throw new Error('no metrics found on ' + url);
  return counts;
}

async function saveMetric(repo, videoId, ageHours, counts, { takenAt = new Date(), fake = false } = {}) {
  const id = 'met_' + crypto.randomBytes(6).toString('hex');
  await repo.db.run(
    `INSERT OR IGNORE INTO metrics (id, videoId, takenAt, ageHours, views, likes, comments, shares, saves, followersGained, fake)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, videoId, takenAt.toISOString(), ageHours, counts.views ?? null, counts.likes ?? null, counts.comments ?? null,
      counts.shares ?? null, counts.saves ?? null, counts.followersGained ?? null, fake ? 1 : 0]);
  // Ignored when this snapshot already exists (parallel collect): return the stored one.
  return (await repo.db.get('SELECT * FROM metrics WHERE id = ?', [id]))
    || repo.db.get('SELECT * FROM metrics WHERE videoId = ? AND ageHours = ?', [videoId, ageHours]);
}

// When the video was posted: videos.postedAt, else (rows set by hand in old data) the successful attempt's finish time.
async function postedAt(repo, video) {
  if (video.postedAt) return new Date(video.postedAt);
  const row = await repo.db.get('SELECT MAX(finishedAt) AS t FROM post_attempts WHERE videoId = ? AND ok = 1', [video.id]);
  return row && row.t ? new Date(row.t) : null;
}

// Posted videos that are due for a 24h or 72h snapshot.
async function dueMetrics(repo, now = new Date()) {
  const due = [];
  for (const video of await repo.listVideos({ status: 'posted' })) {
    if (!video.postUrl) continue;
    const at = await postedAt(repo, video);
    if (!at) continue;
    const age = (now - at) / 3600000;
    for (const h of AGES) {
      if (age < h) continue;
      const have = await repo.db.get('SELECT id FROM metrics WHERE videoId = ? AND ageHours = ?', [video.id, h]);
      if (!have) due.push({ video, ageHours: h });
    }
  }
  return due;
}

// Collect due snapshots. One aliasmode profile per account, opened once for its due videos.
// read(video, account) can be injected for tests.
async function collectMetrics(repo, { now = new Date(), read } = {}) {
  const saved = [];
  const errors = [];
  const due = await dueMetrics(repo, now);
  const byAccount = new Map();
  for (const d of due) {
    if (!byAccount.has(d.video.accountId)) byAccount.set(d.video.accountId, []);
    byAccount.get(d.video.accountId).push(d);
  }
  for (const [accountId, items] of byAccount) {
    const account = await repo.getAccount(accountId);
    if (!account) continue;
    const run = async reader => {
      for (const { video, ageHours } of items) {
        try {
          const counts = await reader(video, account);
          saved.push(await saveMetric(repo, video.id, ageHours, counts, { takenAt: now }));
        } catch (err) {
          errors.push({ videoId: video.id, ageHours, error: err.message });
        }
      }
    };
    if (read) await run(read);
    else if (!account.aliasProfileId) errors.push({ accountId, error: 'account has no aliasProfileId' });
    else {
      try {
        // Same cross-process lock as posting: one aliasmode browser job at a time.
        await require('../worker').withAliasLock(repo, () =>
          withProfile(account.aliasProfileId, page => run(video => readPost(page, account.platform, video.postUrl))));
      } catch (err) {
        errors.push({ accountId, error: err.message });
      }
    }
  }
  return { saved, errors };
}

module.exports = { collectMetrics, dueMetrics, saveMetric, readPost, parseCount, AGES };
