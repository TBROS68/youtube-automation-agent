const path = require('path');
const { pathToFileURL } = require('url');
const { loadSettings } = require('../settings');

const PUBLISH_DIR = path.join(__dirname, '..', '..', '..', 'studio', 'publish');
const load = file => import(pathToFileURL(path.join(PUBLISH_DIR, file)).href);

const sleep = ms => new Promise(r => setTimeout(r, ms));

// publish(video, account) -> { ok, postUrl, error }
async function publishZernio(video, account, { waitMs = 120000, pollMs = 3000 } = {}) {
  loadSettings();
  if (!account.zernioAccountId) return { ok: false, postUrl: null, error: 'account has no zernioAccountId' };
  if (!video.mp4Path) return { ok: false, postUrl: null, error: 'video has no mp4' };
  const lum = await load('publish.mjs');
  const zernio = await load('zernio.mjs');
  try {
    let rec = await lum.publishVideo({
      file: video.mp4Path,
      accountIds: [account.zernioAccountId],
      caption: video.caption || video.topic,
      hashtags: video.hashtags,
      title: video.topic,
      // TikTok via Zernio needs the creator's consent flags and a privacy level.
      tiktokConsent: true,
      tiktokPrivacy: 'PUBLIC_TO_EVERYONE'
    }, { lang: 'en' });
    const deadline = Date.now() + waitMs;
    while (rec.postId && !zernio.postSettled({ legs: rec.legs }) && Date.now() < deadline) {
      await sleep(pollMs);
      rec = await lum.refreshPost(rec.postId);
    }
    const leg = (rec.legs || []).find(l => l.accountId === account.zernioAccountId) || (rec.legs || [])[0];
    if (leg && leg.state === 'published') return { ok: true, postUrl: leg.url || null, error: null };
    if (leg && leg.state === 'failed') return { ok: false, postUrl: null, error: leg.error || 'zernio: failed' };
    return { ok: false, postUrl: null, error: `zernio: not published yet (post ${rec.postId || '?'}, state ${leg ? leg.state : rec.status})` };
  } catch (err) {
    return { ok: false, postUrl: null, error: 'zernio: ' + (err.code ? err.code + ' ' : '') + err.message };
  }
}

module.exports = { publishZernio };
