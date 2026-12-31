// v2 review round 4 fix 4: quoted opening has a normal length; a sentence renders as one bullet in every style.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const studio = require('./helpers/stub-studio').stubStudio();
const { makeVariant, stretchScene, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

after(() => studio.restore());

const crypto = SEED.find(n => n.id === 'crypto-defi');
const wallet = '0x' + 'a'.repeat(70);
const sentence = 'Bitcoin developers published a new wallet that lets people make offline backups and review every transaction before signing it.';

test('quoted opening lasts at most 5 seconds and the video stays in range', () => {
  for (const p of PLATFORMS) {
    const v = makeVariant({ topic: 'Bitcoin', angle: sentence + ' The update is available today.', sourceUrl: 'https://x.com/alice/status/1' }, crypto, p);
    assert.ok(!v.skip, v.skip);
    assert.deepEqual(v.scenes[0].lines, ['(trích bài gốc)']);
    assert.ok(v.scenes[0].sec <= 5, p + ' opening ' + v.scenes[0].sec);
    assert.ok(v.scenes[0].sec >= v.scenes[0].minSec);
    const [min, max] = crypto.lengths[p];
    assert.ok(v.targetSec >= min && v.targetSec <= max, p + ' ' + v.targetSec);
  }
});

test('wrapped sentence renders as a single bullet in poster, terminal and chat', () => {
  for (const text of [sentence, 'Send the test tokens to ' + wallet + ' only after checking the address.']) {
    const v = makeVariant({ topic: 'Bitcoin', angle: text }, crypto, 'tiktok');
    const s = v.scenes[1];
    assert.ok(s.lines.length > 1);
    for (const style of ['poster', 'terminal', 'chat']) {
      const chat = style === 'chat';
      const lines = chat ? [s.title, ...s.lines] : s.lines;
      const job = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '..', 'studio', 'cli.mjs'), 'make',
        '--starter', style, '--title', chat ? 'Xu hướng' : s.title, '--lines', lines.join('|'), '--cta', s.cta,
        '--no-render', '--json'], { encoding: 'utf8' }));
      const dir = path.dirname(path.dirname(job.paths.sceneHtml));
      try {
        stretchScene(dir, s.sec, true, { chat, title: s.title, text: s.text }, style);
        const audio = JSON.parse(fs.readFileSync(path.join(dir, 'scene', 'audio.json'), 'utf8'));
        for (const fx of audio.sfx) assert.ok(Number.isFinite(fx.t) && fx.t >= 0 && fx.t <= s.sec, style + ' audio: ' + JSON.stringify(fx));
        const html = fs.readFileSync(job.paths.sceneHtml, 'utf8');
        const d = JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
        assert.deepEqual(d.lines, chat ? [s.title, text] : [text], style);
        assert.equal(d.times.lines.length, d.lines.length, style);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  }
});

test('renderScene joins wrapped lines before rendering', async () => {
  const v = makeVariant({ topic: 'Bitcoin', angle: sentence }, crypto, 'instagram');
  const s = v.scenes[1];
  const mp4 = await require('../src/factory/variants').renderScene('poster', s, 'vi', s.sec, 'auto');
  const html = fs.readFileSync(path.join(path.dirname(mp4), 'scene', 'index.html'), 'utf8');
  const d = JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
  assert.deepEqual(d.lines, [sentence]);
});
