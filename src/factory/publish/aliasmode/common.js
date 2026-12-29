const fs = require('fs');
const path = require('path');

const SHOT_DIR = path.join(__dirname, '..', '..', '..', '..', 'data', 'factory', 'screenshots');

class LoggedOut extends Error {}
class Captcha extends Error {}
// The publish button was clicked, but the result could not be confirmed. Never retry automatically.
class PublishUnknown extends Error {}

async function screenshot(page, video, tag) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const file = path.join(SHOT_DIR, `${video.id}-${tag}-${Date.now()}.png`);
  await page.screenshot({ path: file }).catch(() => {});
  return fs.existsSync(file) ? file : null;
}

// Logged out or captcha -> throw, so the worker can mark the account needs_login.
async function checkBlocked(page, { loginUrl, loggedInMarker }) {
  const url = page.url();
  if (loginUrl.test(url)) throw new LoggedOut('logged out: ' + url);
  const captcha = page.locator('iframe[src*="captcha" i], iframe[title*="captcha" i], #captcha_container, [id*="captcha" i][class*="captcha" i]');
  if (await captcha.count() && await captcha.first().isVisible().catch(() => false)) throw new Captcha('captcha shown');
  if (loggedInMarker && !(await page.locator(loggedInMarker).count())) {
    const loginButton = page.locator('a[href*="/login"], button:has-text("Log in"), button:has-text("Sign in"), a:has-text("Sign in")');
    if (await loginButton.count()) throw new LoggedOut('logged out: login button shown');
  }
}

async function setVideoFile(page, selector, mp4Path) {
  if (!mp4Path || !fs.existsSync(mp4Path)) throw new Error('video file missing: ' + mp4Path);
  await page.locator(selector).first().setInputFiles(mp4Path, { timeout: 60000 });
}

module.exports = { LoggedOut, Captcha, PublishUnknown, screenshot, checkBlocked, setVideoFile, SHOT_DIR };
