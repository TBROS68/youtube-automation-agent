const { checkBlocked, screenshot, setVideoFile, PublishUnknown } = require('./common');

const UPLOAD_URL = 'https://x.com/compose/post';

// Selectors follow x.com's compose dialog (data-testid attributes). Not yet checked against the live page.
const SEL = {
  file: 'input[data-testid="fileInput"], input[type="file"]',
  text: '[data-testid="tweetTextarea_0"]',
  post: '[data-testid="tweetButton"]',
  preview: '[data-testid="attachments"] video, [data-testid="attachments"]'
};

async function uploadX(page, video, account, { uploadUrl = UPLOAD_URL, confirmTimeout = 120000 } = {}) {
  await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await Promise.race([
    page.locator(SEL.text).first().waitFor({ timeout: 20000 }).catch(() => {}),
    page.waitForURL(/\/(i\/flow\/login|login)\b/, { timeout: 20000 }).catch(() => {})
  ]);
  await checkBlocked(page, { loginUrl: /\/(i\/flow\/login|login)\b/, loggedInMarker: SEL.text });
  const text = (video.caption || video.topic).slice(0, 280);
  await page.locator(SEL.text).first().click();
  await page.keyboard.insertText(text);
  await setVideoFile(page, SEL.file, video.mp4Path);
  await page.locator(SEL.preview).first().waitFor({ timeout: 120000 }).catch(() => {});
  const button = page.locator(SEL.post).first();
  // The button stays disabled while the video uploads and is processed.
  for (let i = 0; i < 300 && !(await button.isEnabled()); i++) await page.waitForTimeout(1000);
  // From the click on, a failure is "unknown": the post may be live, so never retry automatically.
  try {
    await button.click({ timeout: 30000 });
    await page.locator(SEL.text).first().waitFor({ state: 'detached', timeout: confirmTimeout });
    let postUrl = null;
    const toast = page.locator('[data-testid="toast"] a[href*="/status/"]').first();
    if (await toast.count()) postUrl = new URL(await toast.getAttribute('href'), page.url()).href;
    return { ok: true, postUrl, screenshotPath: await screenshot(page, video, 'x') };
  } catch (err) {
    throw new PublishUnknown('x: ' + err.message);
  }
}

module.exports = { uploadX, UPLOAD_URL };
