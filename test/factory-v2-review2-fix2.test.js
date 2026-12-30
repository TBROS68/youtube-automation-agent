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

async function measure(style, hook, body) {
  const puppeteer = await import(pathToFileURL(path.join(STUDIO, 'node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js')).href);
  const mp4 = await renderScene(style, { title: hook, lines: body ? body.lines : ['Xu hướng: "Account abstraction wallets pass 10M installs"'], cta: body ? body.cta : 'Theo dõi để xem thêm' }, 'vi', 10, 'auto');
  const scene = path.join(path.dirname(mp4), 'scene', 'index.html');
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1920 });
    await page.goto(pathToFileURL(scene).href, { waitUntil: 'networkidle0' });
    await page.evaluate(() => window.__scene.ready);
    await page.evaluate(() => window.__scene.seek(6));
    return await page.evaluate(({ hook, body }) => {
      const walker = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
      const found = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.includes(hook.slice(0, 20)) && !(body && body.match.some(m => n.textContent.includes(m)))) continue;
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
    }, { hook, body });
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

// Review round 3 fix 3: body lines and the CTA with a 40-char word (a wallet address) must wrap, not clip.
const WALLET = '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D';
test('body lines and CTA with a 40-char word are fully visible in poster, terminal and chat', { timeout: 600000 }, async () => {
  const body = { lines: ['Ví ' + WALLET + ' vừa chuyển 500 ETH', WALLET], cta: WALLET, match: [WALLET.slice(0, 12)] };
  for (const style of ['poster', 'terminal', 'chat']) {
    const found = await measure(style, 'Vì sao ví crypto được chú ý tuần này?', body);
    const label0 = `${style}: ` + JSON.stringify(found.map(f => f.text));
    assert.ok(found.filter(f => f.text.includes(WALLET.slice(0, 12))).length >= 2, 'body/cta text not found ' + label0);
    for (const f of found) {
      const label = `${style}: ${JSON.stringify(f)}`;
      assert.ok(f.sw <= f.cw + 1, 'horizontal overflow ' + label);
      assert.ok(f.left >= 0 && f.right <= 1080 && f.top >= 0 && f.bottom <= 1920, 'outside frame ' + label);
      if (f.clip) {
        assert.ok(f.top >= f.clip.top - 1 && f.bottom <= f.clip.bottom + 1, 'clipped by container ' + label);
        assert.ok(f.left >= f.clip.left - 1 && f.right <= f.clip.right + 1, 'clipped by container ' + label);
      }
    }
  }
});
