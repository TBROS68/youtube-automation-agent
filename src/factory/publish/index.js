const { transition } = require('../state');
const { publishZernio } = require('./zernio');
const { publishAliasmode } = require('./aliasmode');

// route -> publish(video, account) -> { ok, postUrl, error, screenshotPath? }
const adapters = { zernio: publishZernio, aliasmode: publishAliasmode };

function registerAdapter(route, fn) {
  adapters[route] = fn;
}

// Publish one video through one route and record a PostAttempt. Does not change video status.
async function attempt(repo, video, account, route, options) {
  const row = await repo.createPostAttempt({ videoId: video.id, route });
  const fn = adapters[route];
  let result;
  if (!fn) result = { ok: false, error: `no publisher for route ${route}` };
  else {
    try {
      result = await fn(video, account, options);
    } catch (err) {
      result = { ok: false, error: err.message };
    }
  }
  const saved = await repo.finishPostAttempt(row.id, result);
  return { ...result, attempt: saved };
}

// scheduled -> posting -> posted | failed
async function publish(repo, video, account, route = account.route, options) {
  transition(video, 'posting');
  await repo.updateVideo(video.id, { status: video.status });
  const result = await attempt(repo, video, account, route, options);
  transition(video, result.ok ? 'posted' : 'failed');
  const fields = { status: video.status };
  if (result.ok) Object.assign(fields, { postUrl: result.postUrl ?? null, error: null, postedAt: new Date().toISOString() });
  else fields.error = result.error || 'publish failed';
  const saved = await repo.updateVideo(video.id, fields);
  return { ...result, video: saved };
}

module.exports = { publish, attempt, registerAdapter };
