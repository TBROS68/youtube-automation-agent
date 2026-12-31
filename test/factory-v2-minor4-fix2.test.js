// v2 minor fix 2: reading time starts after all text is fully shown and ends when the CTA appears.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');

const STUDIO = path.join(__dirname, '..', 'studio');
const dirs = [];
// Prepare real scene HTML, but skip encoding the video.
const original = cp.execFile;
cp.execFile = function (bin, args, opts, cb) {
  if (Array.isArray(args) && String(args[0]).endsWith(path.join('studio', 'cli.mjs')) && args[1] === 'render') {
    setImmediate(() => cb(null, JSON.stringify({ id: args[2], status: 'done' }), ''));
    return;
  }
  return original.call(this, bin, args, opts, cb);
};
const { makeVariant, renderScene, PLATFORMS } = require('../src/factory/variants');
cp.execFile = original;
const { SEED } = require('../src/factory/niches');
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const long = 'Bitcoin developers published a new version of the wallet software this week, adding offline backups and clearer transaction summaries for people who use it daily.';

test('every style gives full reading time between fully shown text and the CTA', { timeout: 120000 }, async () => {
  const crypto = SEED.find(n => n.id === 'crypto-defi');
  const niche = { ...crypto, lengths: { ...crypto.lengths, instagram: [30, 30] } };
  const v = makeVariant({ topic: 'Bitcoin', angle: long + ' The update is available today.', sourceUrl: 'https://x.com/alice/status/1' }, niche, 'instagram');
  assert.ok(!v.skip, v.skip);
  const puppeteer = await import(pathToFileURL(path.join(STUDIO, 'node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js')).href);
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const report = [];
  try {
    for (const style of ['poster', 'terminal', 'chat']) {
      for (const index of [0, 1, v.scenes.length - 2]) {
        // Check the minimum duration as well as the planned one.
        for (const sec of new Set([v.scenes[index].minSec, v.scenes[index].sec])) {
          const s = { ...v.scenes[index], sec };
          const mp4 = await renderScene(style, s, 'vi', sec, 'auto');
          const dir = path.dirname(mp4);
          dirs.push(dir);
          const sceneDir = path.join(dir, 'scene');
          for (const sub of ['vendor', 'fonts', 'runtime']) fs.cpSync(path.join(STUDIO, 'engine', sub), path.join(sceneDir, 'lib', sub), { recursive: true });
          const file = path.join(sceneDir, 'index.html');
          const html = fs.readFileSync(file, 'utf8');
          const d = JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
          const page = await browser.newPage();
          await page.setViewport({ width: 1080, height: 1920 });
          await page.goto(pathToFileURL(file).href, { waitUntil: 'networkidle0' });
          await page.evaluate(() => window.__scene.ready);
          const shown = await page.evaluate(async ({ style, d }) => {
            await window.__scene.seek(0.8);
            if (style === 'terminal') {
              return [...document.querySelectorAll('.tx')].map(e => { const c = e.cloneNode(true); c.querySelectorAll('.cur').forEach(x => x.remove()); return c.textContent; }).join('\n') === d.lines.join('\n')
                && document.getElementById('title').textContent === d.title;
            }
            const els = style === 'poster' ? [...document.querySelectorAll('.pt')] : [...document.querySelectorAll('.msg')];
            return els.length === d.lines.length && els.every(e => Number(getComputedStyle(e).opacity) >= 0.99)
              && (style !== 'poster' || document.getElementById('title').style.clipPath === 'inset(-20% 0% -20% 0px)');
          }, { style, d });
          const text = index === 0 ? s.title : s.lines.join(' ');
          const chars = [...text].length;
          const reading = d.times.cta - 0.8;
          const label = style + ' scene ' + index + ': ' + JSON.stringify({ sec, cta: d.times.cta, chars, reading });
          assert.ok(shown, 'text not fully shown at 0.8 s; ' + label);
          assert.ok(reading + 0.01 >= 0.5 + chars / 15, label);
          assert.ok(d.times.duration - d.times.cta >= 0.99, label);
          report.push({ style, scene: index + 1, chars, sec, fullyShownBy: 0.8, cta: d.times.cta, reading: +reading.toFixed(2) });
          await page.close();
        }
      }
    }
  } finally { await browser.close(); }
  if (process.env.TIMING_PROOF) fs.writeFileSync(process.env.TIMING_PROOF, JSON.stringify({ fixture: true, report }, null, 2));
});

test('768 combinations keep readable scenes within platform duration ranges', () => {
  let combos = 0, made = 0;
  for (const niche of SEED) {
    for (const platform of PLATFORMS) {
      for (const count of [1, 2, 3, 5, 8, 12]) {
        for (const words of [3, 6, 10, 16, 22, 28, 36, 50]) {
          for (const vietnamese of [false, true]) {
            const text = Array.from({ length: count }, (_, i) => {
              const w = Array.from({ length: words }, () => vietnamese ? 'thị' : 'market');
              return (vietnamese ? 'Nội dung ' : 'Item ') + i + ' ' + w.join(' ') + '.';
            }).join(' ');
            const v = makeVariant({ topic: 'Bitcoin', angle: text, ...(vietnamese ? {} : { sourceUrl: 'https://x.com/alice/status/1' }) }, niche, platform);
            combos++;
            if (v.skip) continue;
            made++;
            const [min, max] = niche.lengths[platform];
            assert.ok(v.targetSec >= min && v.targetSec <= max, platform + ' ' + v.targetSec);
            let total = 0;
            v.scenes.forEach((s, i) => {
              const t = i === 0 && s.lines[0] === '(trích bài gốc)' ? s.title : s.lines.join(' ');
              assert.ok(s.sec + 1e-9 >= 0.8 + 0.5 + [...t].length / 15 + 1, platform + ' reading ' + JSON.stringify(s));
              assert.ok(s.sec <= 15);
              total += s.sec;
            });
            assert.ok(Math.abs(total - v.targetSec) < 0.02, platform + ' total ' + total + ' target ' + v.targetSec);
          }
        }
      }
    }
  }
  assert.equal(combos, 2 * PLATFORMS.length * 6 * 8 * 2);
  assert.ok(made > 0);
});
