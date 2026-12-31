// v2 review round 4 fix 1: scenes last long enough to read; long posts keep the first whole sentences and the source.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeVariant, stretchScene, SCENE_CAPS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const eight = [
  'Bitcoin developers published a new version of the wallet software this week, adding offline backups and clearer transaction summaries for people who use it daily.',
  'The update is available for desktop computers.',
  'Mobile users will receive the same changes next month.',
  'Developers also reduced the time needed to start the app.',
  'Existing wallets keep their current settings.',
  'The release notes describe each change in detail.',
  'Independent reviewers checked the published source code.',
  'Another maintenance release is planned for December.'
];
const twelve = [
  'Ethereum researchers shared a new roadmap.',
  'The team focused on transaction speed.',
  'Several prototype clients are now public.',
  'Developers will test them on a testnet.',
  'The first tests begin early next month.',
  'Wallet makers can join the testing group.',
  'Documentation explains how to participate.',
  'No changes affect existing user wallets.',
  'Weekly reports will describe the results.',
  'Contributors can report problems online.',
  'A final review follows the public tests.',
  'The launch date remains undecided today.'
];

const ig = { ...crypto, lengths: { ...crypto.lengths, instagram: [30, 30] } };

// The default Instagram range is 15-45 s (target 30 s); also check a range fixed at 30 s.
for (const [name, post] of [['8', eight], ['12', twelve]]) {
  test(name + '-sentence post keeps readable whole sentences and the source on ig and tiktok', () => {
    for (const [platform, niche] of [['instagram', crypto], ['instagram', ig], ['tiktok', crypto]]) {
      const v = makeVariant({ topic: 'Bitcoin', angle: post.join(' '), sourceUrl: 'https://x.com/alice/status/1' }, niche, platform);
      assert.ok(!v.skip, platform + ': ' + v.skip);
      const [min, max] = niche.lengths[platform];
      assert.ok(v.targetSec >= min && v.targetSec <= max, platform + ' duration ' + v.targetSec);
      assert.ok(v.scenes.length <= SCENE_CAPS[platform], platform + ' scenes ' + v.scenes.length);
      let total = 0;
      for (const [i, s] of v.scenes.entries()) {
        const text = i === 0 && s.lines[0] === '(trích bài gốc)' ? s.title : s.lines.join(' ');
        const need = 3 + [...text].length / 30;
        assert.ok(s.sec + 1e-9 >= need, platform + ' scene ' + i + ': ' + s.sec + ' < ' + need);
        assert.ok(s.sec <= 15, platform + ' stretched ' + s.sec);
        total += s.sec;
      }
      assert.ok(Math.abs(total - v.targetSec) < 0.01, platform + ' total ' + total);
      const body = v.scenes.slice(1, -1).map(s => s.lines.join(' '));
      assert.equal(body[body.length - 1], 'Nguồn: @alice trên X', platform);
      const content = body.filter(s => s !== 'Nguồn: @alice trên X');
      const kept = post.filter(s => content.includes(s));
      assert.ok(kept.length > 0 && kept.length < post.length, platform + ' kept ' + kept.length);
      assert.deepEqual(kept, post.slice(0, kept.length), platform + ' keeps a prefix of whole sentences');
      for (const s of content) assert.ok(kept.includes(s), platform + ' partial sentence: ' + s);
      if (platform === 'instagram') assert.equal(v.targetSec, 30);
    }
  });
}

test('a sentence too long for the platform is never cut into a partial sentence', () => {
  const huge = Array.from({ length: 80 }, () => 'blockchain').join(' ') + '.';
  const v = makeVariant({ topic: 'Bitcoin', angle: huge + ' A short second sentence follows.', sourceUrl: 'https://x.com/alice/status/1' }, crypto, 'instagram');
  assert.ok(v.skip, JSON.stringify(v));
});

const studioCli = path.join(__dirname, '..', 'studio', 'cli.mjs');
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('terminal text starts early enough to finish well before the CTA and the cut', () => {
  const v = makeVariant({ topic: 'Bitcoin', angle: eight.join(' '), sourceUrl: 'https://x.com/alice/status/1' }, crypto, 'instagram');
  const s = v.scenes[1];
  const job = JSON.parse(execFileSync(process.execPath, [studioCli, 'make', '--starter', 'terminal', '--title', s.title,
    '--lines', s.lines.join('|'), '--cta', s.cta, '--no-render', '--json'], { encoding: 'utf8' }));
  const dir = path.dirname(path.dirname(job.paths.sceneHtml));
  dirs.push(dir);
  const original = fs.readFileSync(job.paths.sceneHtml, 'utf8');
  const originalAudio = fs.readFileSync(path.join(dir, 'scene', 'audio.json'), 'utf8');
  for (const sec of [s.sec, 10, 15]) {
    fs.writeFileSync(job.paths.sceneHtml, original);
    fs.writeFileSync(path.join(dir, 'scene', 'audio.json'), originalAudio);
    stretchScene(dir, sec, true);
    const html = fs.readFileSync(job.paths.sceneHtml, 'utf8');
    const d = JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)[1]);
    assert.equal(d.times.duration, sec);
    assert.equal(d.early, true);
    const typing = Math.min(0.6, sec * 0.1);
    const done = Math.max(d.times.title, ...d.times.lines) + typing;
    assert.ok(done < d.times.cta && done <= sec * 0.35, sec + 's: text done at ' + done + ', cta ' + d.times.cta);
  }
});
