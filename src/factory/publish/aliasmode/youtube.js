const { checkBlocked, screenshot, setVideoFile } = require('./common');

const UPLOAD_URL = 'https://www.youtube.com/upload';

// Selectors follow YouTube Studio's upload dialog. Not yet checked against the live page.
const SEL = {
  file: 'input[type="file"]',
  title: 'ytcp-video-metadata-editor #title-textarea #textbox, #title-textarea #textbox',
  notForKids: 'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]',
  next: '#next-button',
  public: 'tp-yt-paper-radio-button[name="PUBLIC"]',
  done: '#done-button',
  link: 'a.ytcp-video-info[href*="youtu"], .ytcp-video-share-dialog a[href*="youtu"], a[href*="youtube.com/shorts/"], a[href*="youtu.be/"]'
};

async function uploadYoutube(page, video, account, { uploadUrl = UPLOAD_URL } = {}) {
  await page.goto(uploadUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  await checkBlocked(page, { loginUrl: /accounts\.google\.com|\/login\b/ });
  await setVideoFile(page, SEL.file, video.mp4Path);
  const title = page.locator(SEL.title).first();
  await title.waitFor({ timeout: 120000 });
  await title.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText((video.topic || video.caption).slice(0, 100));
  await page.locator(SEL.notForKids).first().click();
  for (let i = 0; i < 3; i++) await page.locator(SEL.next).first().click();
  await page.locator(SEL.public).first().click();
  await page.locator(SEL.done).first().click();
  const link = page.locator(SEL.link).first();
  await link.waitFor({ timeout: 10 * 60 * 1000 });
  return { ok: true, postUrl: await link.getAttribute('href'), screenshotPath: await screenshot(page, video, 'youtube') };
}

module.exports = { uploadYoutube, UPLOAD_URL };
