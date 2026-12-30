// v2 review round 2 fix 2: the hook must fit in every style. Render each starter's scene HTML in headless Chrome with the
// longest allowed hook (48 chars) and check the text boxes: no horizontal overflow, inside the frame and its container.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const STUDIO = path.join(ROOT, 'studio');
const { renderScene } = require('../src/factory/variants');

const HOOKS = [
  'Đừng dùng Account abstraction wallets trước khi',
  'Trước và sau khi dùng AI cho ghi chép cuộc họp',
  'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW'
];

async function measure(style, hook) {
  const puppeteer = await import(pathToFileURL(path.join(STUDIO, 'node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js')).href);
  const mp4 = await renderScene(style, { title: hook, lines: ['Xu hướng: "Account abstraction wallets pass 10M installs"'], cta: 'Theo dõi để xem thêm' }, 'vi', 10, 'auto');
  const scene = path.join(path.dirname(mp4), 'scene', 'index.html');
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1920 });
    await page.goto(pathToFileURL(scene).href, { waitUntil: 'networkidle0' });
    await page.evaluate(() => window.__scene.ready);
    await page.evaluate(() => window.__scene.seek(6));
    return await page.evaluate((hook) => {
      const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
      const found = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.includes(hook.slice(0, 20))) continue;
        const el = n.parentElement;
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()];
        const box = el.getBoundingClientRect();
        let clip = null;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          if (getComputedStyle(p).overflow !== 'visible') { clip = p.getBoundingClientRect(); break; }
        }
        found.push({
          text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth,
          left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)),
          top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)),
          boxTop: box.top, clip: clip && { top: clip.top, bottom: clip.bottom, left: clip.left, right: clip.right }
        });
      }
      return found;
    }, hook);
  } finally {
    await browser.close();
  }
}

test('the longest hook is fully visible in poster, terminal and chat', { timeout: 600000 }, async () => {
  for (const style of ['poster', 'terminal', 'chat']) {
    for (const hook of HOOKS) {
      const found = await measure(style, hook);
      assert.ok(found.length >= 1, `${style}: hook text not found`);
      for (const f of found) {
        const label = `${style} "${hook}": ${JSON.stringify(f)}`;
        assert.ok(f.text.includes(hook), 'hook incomplete ' + label);
        assert.ok(!f.text.includes('…'), 'ellipsis ' + label);
        assert.ok(f.sw <= f.cw + 1, 'horizontal overflow ' + label);
        assert.ok(f.left >= 0 && f.right <= 1080 && f.top >= 0 && f.bottom <= 1920, 'outside frame ' + label);
        if (f.clip) {
          assert.ok(f.top >= f.clip.top - 1 && f.bottom <= f.clip.bottom + 1, 'clipped by container ' + label);
          assert.ok(f.left >= f.clip.left - 1 && f.right <= f.clip.right + 1, 'clipped by container ' + label);
        }
      }
    }
  }
});
