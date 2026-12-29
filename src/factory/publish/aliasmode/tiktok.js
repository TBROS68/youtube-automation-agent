const { checkBlocked, screenshot, setVideoFile } = require('./common');

const UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload';

// Selectors follow TikTok Studio's upload page (data-e2e attributes). Not yet checked against the live page.
const SEL = {
  file: 'input[type="file"][accept*="video"], input[type="file"]',
  caption: '[data-e2e="caption_container"] [contenteditable="true"], div.public-DraftEditor-content[contenteditable="true"], div[contenteditable="true"]',
  post: '[data-e2e="post_video_button"], button:has-text("Post")',
  uploaded: '[data-e2e="upload_status_container"], :text("Uploaded")',
  confirm: 'button:has-text("Post now")'
};

async function uploadTiktok(page, video, account, { uploadUrl = UPLOAD_URL } = {}) {
  await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  await checkBlocked(page, { loginUrl: /\/login\b/ });
  await setVideoFile(page, SEL.file, video.mp4Path);
  const caption = page.locator(SEL.caption).first();
  await caption.waitFor({ timeout: 120000 });
  await page.locator(SEL.uploaded).first().waitFor({ timeout: 10 * 60 * 1000 }).catch(() => {});
  await caption.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(video.caption || video.topic);
  await page.locator(SEL.post).first().click({ timeout: 60000 });
  const confirm = page.locator(SEL.confirm);
  if (await confirm.count()) await confirm.first().click().catch(() => {});
  // After posting TikTok Studio goes to the content list.
  await page.waitForURL(/tiktokstudio\/content/, { timeout: 120000 });
  const link = page.locator('a[href*="/video/"]').first();
  const href = (await link.count()) ? await link.getAttribute('href') : null;
  const postUrl = href ? new URL(href, page.url()).href : page.url();
  return { ok: true, postUrl, screenshotPath: await screenshot(page, video, 'tiktok') };
}

module.exports = { uploadTiktok, UPLOAD_URL };
