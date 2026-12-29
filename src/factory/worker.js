const { transition } = require('./state');
const { scheduleApproved } = require('./scheduler');
const { generateForAccount } = require('./generate');
const publisher = require('./publish');

const MAX_ATTEMPTS = 3; // per video, across routes
const STOCK = 3; // videos per account kept ready (awaiting approval, approved or scheduled)

// Only one aliasmode script runs at a time.
let aliasChain = Promise.resolve();
function withAliasLock(fn) {
  const run = aliasChain.then(fn, fn);
  aliasChain = run.catch(() => {});
  return run;
}

async function setStatus(repo, video, to, fields = {}) {
  transition(video, to);
  return repo.updateVideo(video.id, { ...fields, status: video.status });
}

async function publishDue(repo, video, account, now, options) {
  const attempts = (await repo.listPostAttempts(video.id)).length;
  if (attempts >= MAX_ATTEMPTS) return null;
  video = await setStatus(repo, video, 'posting');

  let route = account.route;
  // A logged-out aliasmode profile cannot post: go straight to zernio if the account has it.
  if (route === 'aliasmode' && account.status === 'needs_login') {
    if (!account.zernioAccountId) {
      return setStatus(repo, video, 'failed', { error: 'account needs_login and has no zernioAccountId' });
    }
    route = 'zernio';
  }

  const run = r => r === 'aliasmode'
    ? withAliasLock(() => publisher.attempt(repo, video, account, r, options))
    : publisher.attempt(repo, video, account, r, options);

  let result = await run(route);
  if (!result.ok && route === 'aliasmode' && result.needsLogin) {
    await repo.updateAccount(account.id, { status: 'needs_login' });
    account.status = 'needs_login';
    if (account.zernioAccountId && attempts + 1 < MAX_ATTEMPTS) {
      result = await run('zernio');
    }
  }

  if (result.ok) return setStatus(repo, video, 'posted', { postUrl: result.postUrl ?? null, error: null });

  video = await setStatus(repo, video, 'failed', { error: result.error || 'publish failed' });
  const total = (await repo.listPostAttempts(video.id)).length;
  // Retry later, unless the failure needs a human (login) or attempts are used up.
  if (total < MAX_ATTEMPTS && !(account.status === 'needs_login' && !account.zernioAccountId)) {
    video = await setStatus(repo, video, 'scheduled');
  }
  return video;
}

// One pass: top up stock, schedule approved videos, post videos whose time has come.
async function tick(repo, { now = new Date(), generate = generateForAccount, stock = STOCK, publishOptions } = {}) {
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
    posted.push(await publishDue(repo, video, account, now, publishOptions));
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
