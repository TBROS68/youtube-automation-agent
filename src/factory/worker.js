const crypto = require('crypto');
const { transition } = require('./state');
const { scheduleApproved } = require('./scheduler');
const { generateForAccount } = require('./generate');
const publisher = require('./publish');

const MAX_ATTEMPTS = 3; // per video, across routes
const STOCK = 3; // videos per account kept ready (awaiting approval, approved or scheduled)
const LOCK_TTL_MS = 30 * 60 * 1000; // aliasmode lock expires if the holder dies
const POSTING_TIMEOUT_MS = 30 * 60 * 1000; // a video posting longer than this needs a human check
const OWNER = process.pid + '-' + crypto.randomBytes(4).toString('hex');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Only one aliasmode script at a time, across all worker processes (lock row in the db).
async function withAliasLock(repo, fn, { ttlMs = LOCK_TTL_MS, waitMs = 250 } = {}) {
  while (!(await repo.acquireLock('aliasmode', OWNER, ttlMs))) await sleep(waitMs);
  try {
    return await fn();
  } finally {
    await repo.releaseLock('aliasmode', OWNER);
  }
}

async function setStatus(repo, video, to, fields = {}) {
  transition(video, to);
  return repo.updateVideo(video.id, { ...fields, status: video.status });
}

// Videos left in posting by a crashed worker: never retry blindly, the post may be live.
async function reviewStuckPosting(repo, now, timeoutMs) {
  const moved = [];
  for (const video of await repo.listVideos({ status: 'posting' })) {
    const started = video.postingStartedAt ? new Date(video.postingStartedAt) : null;
    if (started && now - started < timeoutMs) continue;
    const error = 'stuck in posting since ' + (video.postingStartedAt || '?') + ': check the platform before retrying';
    console.warn('[worker] ' + video.id + ' ' + error);
    moved.push(await setStatus(repo, video, 'needs_review', { error }));
  }
  return moved;
}

async function publishDue(repo, video, account, options, lockOpts) {
  const attempts = (await repo.listPostAttempts(video.id)).length;
  if (attempts >= MAX_ATTEMPTS) return null;
  transition(video, 'posting');
  if (!(await repo.claimVideo(video.id))) return null; // another worker got it

  let route = account.route;
  // A logged-out aliasmode profile cannot post: go straight to zernio if the account has it.
  if (route === 'aliasmode' && account.status === 'needs_login') {
    if (!account.zernioAccountId) {
      return setStatus(repo, video, 'failed', { error: 'account needs_login and has no zernioAccountId' });
    }
    route = 'zernio';
  }

  const run = r => r === 'aliasmode'
    ? withAliasLock(repo, () => publisher.attempt(repo, video, account, r, options), lockOpts)
    : publisher.attempt(repo, video, account, r, options);

  let result = await run(route);
  if (!result.ok && route === 'aliasmode' && result.needsLogin) {
    await repo.updateAccount(account.id, { status: 'needs_login' });
    account.status = 'needs_login';
    // Only fall back if the aliasmode attempt certainly did not post.
    if (!result.unknown && account.zernioAccountId && attempts + 1 < MAX_ATTEMPTS) {
      result = await run('zernio');
    }
  }

  if (result.ok) return setStatus(repo, video, 'posted', { postUrl: result.postUrl ?? null, error: null });

  // The publish button was clicked but the result could not be confirmed: a human checks.
  if (result.unknown) {
    return setStatus(repo, video, 'needs_review', { error: 'unknown result, may be live: ' + (result.error || '') });
  }

  video = await setStatus(repo, video, 'failed', { error: result.error || 'publish failed' });
  const total = (await repo.listPostAttempts(video.id)).length;
  // Retry later, unless the failure needs a human (login, config) or attempts are used up.
  if (total < MAX_ATTEMPTS && !result.configError && !(account.status === 'needs_login' && !account.zernioAccountId)) {
    video = await setStatus(repo, video, 'scheduled');
  }
  return video;
}

// One pass: top up stock, schedule approved videos, post videos whose time has come.
async function tick(repo, { now = new Date(), generate = generateForAccount, stock = STOCK, publishOptions, lockOpts, postingTimeoutMs = POSTING_TIMEOUT_MS } = {}) {
  await reviewStuckPosting(repo, now, postingTimeoutMs);

  const accounts = await repo.listAccounts();
  if (generate) {
    for (const account of accounts) {
      if (account.status === 'paused') continue;
      const videos = await repo.listVideos({ accountId: account.id });
      const ready = videos.filter(v => ['draft', 'rendered', 'awaiting_approval', 'approved', 'scheduled'].includes(v.status)).length;
      const want = Math.min(stock, account.postsPerDay) - ready;
      if (want > 0) await generate(repo, account.id, want);
    }
  }

  await scheduleApproved(repo, { now });

  const posted = [];
  for (const video of await repo.listVideos({ status: 'scheduled' })) {
    if (!video.scheduledAt || new Date(video.scheduledAt) > now) continue;
    const account = await repo.getAccount(video.accountId);
    if (!account || account.status === 'paused') continue;
    posted.push(await publishDue(repo, video, account, publishOptions, lockOpts));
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
