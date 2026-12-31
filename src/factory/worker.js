const crypto = require('crypto');
const { transition } = require('./state');
const { scheduleApproved } = require('./scheduler');
const { generateForAccount } = require('./generate');
const publisher = require('./publish');

const MAX_ATTEMPTS = 3; // per video, across routes
const STOCK = 3; // videos per account kept ready (awaiting approval, approved or scheduled)
const LOCK_TTL_MS = 30 * 60 * 1000; // aliasmode lock expires if the holder dies
const POSTING_TIMEOUT_MS = 30 * 60 * 1000; // a video posting longer than this needs a human check
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Only one aliasmode script at a time, across all worker processes (lock row in the db).
// The lock is renewed while the job runs; if it is lost, lost() says so.
async function withAliasLock(repo, fn, { ttlMs = LOCK_TTL_MS, waitMs = 250 } = {}) {
  const owner = crypto.randomBytes(8).toString('hex'); // unique per job, so parallel ticks in one process cannot share it
  while (!(await repo.acquireLock('aliasmode', owner, ttlMs))) await sleep(waitMs);
  let lost = false;
  const beat = setInterval(() => {
    repo.renewLock('aliasmode', owner, ttlMs).then(ok => { if (!ok) lost = true; }, () => {});
  }, Math.max(50, Math.floor(ttlMs / 3)));
  try {
    const result = await fn();
    if (!(await repo.holdsLock('aliasmode', owner))) lost = true;
    return { result, lost };
  } finally {
    clearInterval(beat);
    await repo.releaseLock('aliasmode', owner);
  }
}

// Change status only if the video is still posting under this claim.
async function finishClaim(repo, video, token, to, fields = {}) {
  transition({ status: 'posting' }, to);
  const saved = await repo.finishClaim(video.id, token, to, fields);
  if (!saved) console.warn('[worker] ' + video.id + ': claim lost, not writing ' + to);
  return saved;
}

// Videos left in posting by a crashed worker: never retry blindly, the post may be live.
// Uses the same clock as the claim (the tick's now).
async function reviewStuckPosting(repo, now, timeoutMs) {
  const moved = [];
  for (const video of await repo.listVideos({ status: 'posting' })) {
    const started = video.postingStartedAt ? new Date(video.postingStartedAt.split('#')[0]) : null;
    if (started && now - started < timeoutMs) continue;
    const error = 'stuck in posting since ' + (video.postingStartedAt || '?') + ': check the platform before retrying';
    if (await repo.markStuck(video.id, video.postingStartedAt ?? null, error)) {
      console.warn('[worker] ' + video.id + ' ' + error);
      moved.push(await repo.getVideo(video.id));
    }
  }
  return moved;
}

async function publishDue(repo, video, account, now, options, lockOpts) {
  const attempts = (await repo.listPostAttempts(video.id)).length;
  if (attempts >= MAX_ATTEMPTS) return null;
  transition(video, 'posting');
  const token = await repo.claimVideo(video.id, now);
  if (!token) return null; // another worker got it

  let route = account.route;
  // A logged-out aliasmode profile cannot post: go straight to zernio if the account has it.
  if (route === 'aliasmode' && account.status === 'needs_login') {
    if (!account.zernioAccountId) {
      return finishClaim(repo, video, token, 'failed', { error: 'account needs_login and has no zernioAccountId' });
    }
    route = 'zernio';
  }

  let lostLock = false;
  const run = async r => {
    if (r !== 'aliasmode') return publisher.attempt(repo, video, account, r, options);
    const { result, lost } = await withAliasLock(repo, () => publisher.attempt(repo, video, account, r, options), lockOpts);
    if (lost) lostLock = true;
    return result;
  };

  let result = await run(route);
  if (!result.ok && route === 'aliasmode' && result.needsLogin) {
    await repo.updateAccount(account.id, { status: 'needs_login' });
    account.status = 'needs_login';
    // Only fall back if the aliasmode attempt certainly did not post.
    if (!result.unknown && account.zernioAccountId && attempts + 1 < MAX_ATTEMPTS) {
      result = await run('zernio');
    }
  }

  // The lock expired and someone else took it: we cannot trust this result.
  if (lostLock) {
    return finishClaim(repo, video, token, 'needs_review', { error: 'aliasmode lock lost during upload, may be live: ' + (result.error || '') });
  }

  if (result.ok) return finishClaim(repo, video, token, 'posted', { postUrl: result.postUrl ?? null, error: null, postedAt: now.toISOString() });

  // The publish button was clicked but the result could not be confirmed: a human checks.
  if (result.unknown) {
    return finishClaim(repo, video, token, 'needs_review', { error: 'unknown result, may be live: ' + (result.error || '') });
  }

  const failed = await finishClaim(repo, video, token, 'failed', { error: result.error || 'publish failed' });
  if (!failed) return null;
  video = failed;
  const total = (await repo.listPostAttempts(video.id)).length;
  // Retry later, unless the failure needs a human (login, config) or attempts are used up.
  if (total < MAX_ATTEMPTS && !result.configError && !(account.status === 'needs_login' && !account.zernioAccountId)) {
    transition(video, 'scheduled');
    await repo.db.run("UPDATE videos SET status = 'scheduled' WHERE id = ? AND status = 'failed'", [video.id]);
    video = await repo.getVideo(video.id);
  }
  return video;
}

// One pass: top up stock, schedule approved videos, post videos whose time has come.
async function tick(repo, { now = new Date(), generate = generateForAccount, stock = STOCK, publishOptions, lockOpts, postingTimeoutMs = POSTING_TIMEOUT_MS, collectMetrics = true } = {}) {
  await reviewStuckPosting(repo, now, postingTimeoutMs);

  const accounts = await repo.listAccounts();
  if (generate) {
    for (const account of accounts) {
      if (account.status === 'paused') continue;
      const videos = await repo.listVideos({ accountId: account.id });
      const ready = videos.filter(v => ['draft', 'rendered', 'awaiting_approval', 'approved', 'scheduled'].includes(v.status)).length;
      const want = Math.min(stock, account.postsPerDay) - ready;
      if (want > 0) {
        // Accounts with a niche get videos from saved ideas; others keep the v1 templates.
        if (account.nicheId && generate === generateForAccount) {
          try {
            const generated = await require('./batch').generateBatch(repo, account.id, want);
            for (const v of generated) {
              if (v.status === 'failed' && String(v.error || '').startsWith('skipped before render:')) {
                console.warn('[worker] ' + account.id + ': idea ' + v.ideaId + ': ' + v.error);
              }
            }
          } catch (err) {
            console.warn('[worker] ' + account.id + ': ' + err.message);
          }
        } else await generate(repo, account.id, want);
      }
    }
  }

  await scheduleApproved(repo, { now });

  const posted = [];
  for (const video of await repo.listVideos({ status: 'scheduled' })) {
    if (!video.scheduledAt || new Date(video.scheduledAt) > now) continue;
    const account = await repo.getAccount(video.accountId);
    if (!account || account.status === 'paused') continue;
    posted.push(await publishDue(repo, video, account, now, publishOptions, lockOpts));
  }
  // Metrics at 24h and 72h. Skipped when publishing is stubbed (tests) unless asked.
  if (collectMetrics) {
    try {
      const { errors } = await require('./metrics/collect').collectMetrics(repo, { now });
      for (const e of errors) console.warn('[worker] metrics: ' + JSON.stringify(e));
    } catch (err) {
      console.warn('[worker] metrics: ' + err.message);
    }
  }

  return posted.filter(Boolean);
}

async function runWorker(repo, { intervalMs = 60000, ...opts } = {}) {
  for (;;) {
    try {
      await tick(repo, opts);
    } catch (err) {
      console.error('[worker]', err.message);
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

module.exports = { tick, runWorker, withAliasLock, MAX_ATTEMPTS };
