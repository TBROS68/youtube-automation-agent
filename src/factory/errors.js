const { transition } = require('./state');

// Only http(s) links may be stored or rendered as links.
function isHttpUrl(u) {
  try { return ['http:', 'https:'].includes(new URL(String(u)).protocol); } catch { return false; }
}

const fail = (message, status) => Object.assign(new Error(message), { status });

async function lastAttempt(repo, videoId) {
  const list = await repo.listPostAttempts(videoId);
  return list[list.length - 1] || null;
}

async function listErrors(repo) {
  const accounts = await repo.listAccounts();
  const byId = new Map(accounts.map(a => [a.id, a]));
  const brief = a => a && { id: a.id, handle: a.handle, platform: a.platform };

  const needsReview = [];
  for (const v of await repo.listVideos({ status: 'needs_review' })) {
    const a = await lastAttempt(repo, v.id);
    needsReview.push({
      id: v.id, account: brief(byId.get(v.accountId)), topic: v.topic, error: v.error, postUrl: v.postUrl,
      lastAttempt: a && { id: a.id, route: a.route, ok: a.ok, error: a.error, finishedAt: a.finishedAt,
        screenshot: a.screenshotPath ? '/factory/api/attempts/' + a.id + '/screenshot' : null }
    });
  }

  const configErrors = [];
  for (const v of await repo.listVideos()) {
    if (v.status === 'needs_review' || !v.error) continue;
    configErrors.push({ id: v.id, account: brief(byId.get(v.accountId)), status: v.status, error: v.error });
  }

  const noPostWindows = [];
  for (const a of accounts) {
    if (a.postWindows.length) continue;
    const niche = a.nicheId ? await require('./niches').getNiche(repo, a.nicheId) : null;
    if (!niche || !niche.postWindows.length) noPostWindows.push(brief(a));
  }

  return {
    needsReview,
    needsLogin: accounts.filter(a => a.status === 'needs_login').map(brief),
    configErrors,
    noPostWindows
  };
}

// Human decision on a needs_review video: posted ("đã lên") or scheduled ("xếp lại").
async function resolveReview(repo, videoId, { action, postUrl } = {}) {
  const to = { posted: 'posted', reschedule: 'scheduled' }[action];
  if (!to) throw fail('action must be posted or reschedule', 400);
  const video = await repo.getVideo(videoId);
  if (!video) throw fail('video not found', 404);
  try {
    transition(video, to);
  } catch (err) {
    throw fail(err.message, 409);
  }
  if (postUrl !== undefined && postUrl !== null && postUrl !== '' && !isHttpUrl(postUrl)) throw fail('postUrl must be an http(s) URL', 400);
  const fields = { status: to };
  if (to === 'posted') Object.assign(fields, { postUrl: postUrl || video.postUrl || null, error: null, postedAt: new Date().toISOString() });
  if (to === 'scheduled') fields.error = null;
  const keys = Object.keys(fields);
  const sql = 'UPDATE videos SET ' + keys.map(k => k + ' = ?').join(', ') + " WHERE id = ? AND status = 'needs_review'";
  const r = await repo.db.run(sql, [...keys.map(k => fields[k]), videoId]);
  if (r.changes !== 1) throw fail('video is no longer needs_review', 409);
  return repo.getVideo(videoId);
}

module.exports = { listErrors, resolveReview, isHttpUrl };
