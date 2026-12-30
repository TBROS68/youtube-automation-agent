// v2 review round 3 fix 1: the body is the source split into sentences, one beat per sentence, keeping all content.
// No filler lines ("Chủ đề: ...", "Nói về: ..."); an idea without real content is marked skip.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeVariant, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const post = 'Bitcoin is back above $100K as ETF inflows surge. Analysts say the rally is driven by institutional demand. Some warn of a pullback if macro data disappoints.';
const idea = { topic: 'Bitcoin is back above $100K as ETF inflows surge.', angle: post, source: 'x_trend', sourceUrl: 'https://x.com/alice/status/123' };

test('a 3-sentence X post keeps all three sentences as body beats', () => {
  for (const p of PLATFORMS) {
    const v = makeVariant(idea, crypto, p);
    const body = v.scenes.flatMap(s => s.lines).join(' ');
    for (const s of post.split(/(?<=\.)\s+/)) assert.ok(body.includes(s), `${p} missing sentence: ${s} / ${body}`);
    assert.ok(!/Chủ đề:|Nói về:|Con số trong xu hướng/.test(body), p + ' filler: ' + body);
    assert.ok(!v.skip, p + ' skipped: ' + v.skip);
    const [min, max] = crypto.lengths[p];
    assert.ok(v.targetSec >= min && v.targetSec <= max, `${p} ${v.targetSec}`);
  }
});

test('a long Vietnamese topic keeps its whole sentence, wrapped, and tiktok stays in range', () => {
  const long = 'Cách mình dùng công cụ trí tuệ nhân tạo để tóm tắt tài liệu dài và ghi chú các cuộc họp mỗi ngày';
  const v = makeVariant({ topic: long, angle: '' }, crypto, 'tiktok');
  assert.ok(!v.skip, v.skip);
  assert.ok(v.lines.length >= 2, JSON.stringify(v.lines));
  assert.equal(v.lines.slice(0, 2).join(' '), long);
  assert.ok(v.targetSec >= 61 && v.targetSec <= 90, String(v.targetSec));
  for (const s of v.scenes) assert.ok(s.lines.every(l => [...l].length <= 64), JSON.stringify(s));
});

test('an idea without real content is marked skip', () => {
  for (const topic of ['', 'https://t.co/abc', '   ']) {
    const v = makeVariant({ topic, angle: '' }, crypto, 'tiktok');
    assert.equal(v.skip, 'no body content', JSON.stringify(topic));
  }
});
