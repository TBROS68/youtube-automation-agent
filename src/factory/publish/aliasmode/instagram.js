const { checkBlocked, screenshot, setVideoFile, PublishUnknown } = require('./common');

const UPLOAD_URL = 'https://www.instagram.com/';

// Selectors follow Instagram web's create dialog. Not yet checked against the live page.
const SEL = {
  create: 'svg[aria-label="New post"], svg[aria-label="Bài viết mới"], svg[aria-label="Create"]',
  file: 'input[type="file"]',
  next: 'div[role="button"]:has-text("Next"), button:has-text("Next"), div[role="button"]:has-text("Tiếp")',
  caption: 'div[aria-label="Write a caption..."], div[aria-label="Viết chú thích..."], div[contenteditable="true"][role="textbox"]',
  share: 'div[role="button"]:has-text("Share"), button:has-text("Share"), div[role="button"]:has-text("Chia sẻ")',
  shared: ':text("Your reel has been shared"), :text("reel has been shared"), :text("đã được chia sẻ")'
};

async function uploadInstagram(page, video, account, { uploadUrl = UPLOAD_URL, confirmTimeout = 180000 } = {}) {
  await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  await checkBlocked(page, { loginUrl: /\/accounts\/login/ });
  await page.locator(SEL.create).first().click({ timeout: 30000 });
  await setVideoFile(page, SEL.file, video.mp4Path);
  // Crop, then edit: two Next clicks.
  for (let i = 0; i < 2; i++) {
    const next = page.locator(SEL.next).first();
    await next.waitFor({ timeout: 120000 });
    await next.click();
  }
  const caption = page.locator(SEL.caption).first();
  await caption.waitFor({ timeout: 60000 });
  await caption.click();
  await page.keyboard.insertText((video.caption || video.topic).slice(0, 2200));
  const share = page.locator(SEL.share).first();
  await share.waitFor({ timeout: 60000 });
  // From the click on, a failure is "unknown": the post may be live, so never retry automatically.
  try {
    await share.click({ timeout: 60000 });
    await page.locator(SEL.shared).first().waitFor({ timeout: confirmTimeout });
    const link = page.locator('a[href*="/reel/"]').first();
    const postUrl = (await link.count()) ? new URL(await link.getAttribute('href'), page.url()).href : null;
    return { ok: true, postUrl, screenshotPath: await screenshot(page, video, 'instagram') };
  } catch (err) {
    throw new PublishUnknown('instagram: ' + err.message);
  }
}

module.exports = { uploadInstagram, UPLOAD_URL };
