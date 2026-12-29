const { chromium } = require('playwright');
const { loadSettings, DEFAULT_ALIASMODE_URL } = require('../../settings');

class AliasmodeError extends Error {}
// Local API not reachable or profile failed to start: transient, retry later.
class ProfileUnavailable extends AliasmodeError {}
// Account setup is wrong (no profile id, unknown profile): needs a human, not a login.
class ConfigError extends AliasmodeError {}

async function api(pathname, params = {}) {
  loadSettings();
  const base = process.env.ALIASMODE_API_URL || DEFAULT_ALIASMODE_URL;
  const url = new URL(pathname, base);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = {};
  if (process.env.ALIASMODE_API_KEY) headers.authorization = 'Bearer ' + process.env.ALIASMODE_API_KEY;
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
  } catch (err) {
    throw new ProfileUnavailable(`aliasmode local api not reachable at ${base}: ${err.message}`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.code !== 0) throw new AliasmodeError(`aliasmode ${pathname}: ${body.msg || res.status}`);
  return body.data || {};
}

async function startProfile(profileId) {
  if (!profileId) throw new ConfigError('account has no aliasProfileId: set it on the accounts page');
  let data;
  try {
    data = await api('/api/v1/browser/start', { user_id: profileId });
  } catch (err) {
    if (/no such profile/i.test(err.message)) throw new ConfigError(`aliasmode profile ${profileId} not found: check aliasProfileId`);
    throw err instanceof ProfileUnavailable ? err : new ProfileUnavailable(err.message);
  }
  const endpoint = data.ws?.puppeteer || (data.debug_port ? 'http://127.0.0.1:' + data.debug_port : null);
  if (!endpoint) throw new ProfileUnavailable('aliasmode start returned no CDP endpoint (firefox profiles are not supported)');
  return endpoint;
}

async function stopProfile(profileId) {
  await api('/api/v1/browser/stop', { user_id: profileId });
}

async function isActive(profileId) {
  const data = await api('/api/v1/browser/active', { user_id: profileId });
  return data.status === 'Active';
}

// Start the profile, connect Playwright over CDP, run fn(page, context), then always stop the profile.
async function withProfile(profileId, fn) {
  const endpoint = await startProfile(profileId);
  let browser;
  try {
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0] || await browser.newContext();
    const page = context.pages()[0] || await context.newPage();
    return await fn(page, context);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopProfile(profileId).catch(() => {});
  }
}

module.exports = { withProfile, startProfile, stopProfile, isActive, AliasmodeError, ProfileUnavailable, ConfigError };
