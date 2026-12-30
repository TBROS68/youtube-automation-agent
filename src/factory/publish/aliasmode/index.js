const { withProfile, ConfigError } = require('./client');
const { PublishUnknown } = require('./common');
const { LoggedOut, Captcha, screenshot } = require('./common');
const { uploadTiktok } = require('./tiktok');
const { uploadYoutube } = require('./youtube');
const { uploadX } = require('./x');
const { uploadInstagram } = require('./instagram');

const UPLOADERS = { tiktok: uploadTiktok, youtube: uploadYoutube, x: uploadX, instagram: uploadInstagram };

// publish(video, account) -> { ok, postUrl, error, screenshotPath, needsLogin, unknown, configError }
async function publishAliasmode(video, account, options = {}) {
  const uploader = UPLOADERS[account.platform];
  if (!uploader) return { ok: false, postUrl: null, error: 'unsupported platform: ' + account.platform };
  let shot = null;
  try {
    return await withProfile(account.aliasProfileId, async page => {
      try {
        return await uploader(page, video, account, options[account.platform] || {});
      } catch (err) {
        shot = await screenshot(page, video, 'error');
        throw err;
      }
    });
  } catch (err) {
    return {
      ok: false,
      postUrl: null,
      error: err.message,
      screenshotPath: shot,
      needsLogin: err instanceof LoggedOut || err instanceof Captcha,
      unknown: err instanceof PublishUnknown,
      configError: err instanceof ConfigError
    };
  }
}

module.exports = { publishAliasmode };
