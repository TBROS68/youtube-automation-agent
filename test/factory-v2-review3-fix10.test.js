// v2 review round 3 fix 10: a body quoted as-is from a non-Vietnamese source post shows the label "trích bài gốc".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeVariant, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');
const post = 'Bitcoin is back above $100K as ETF inflows surge. Analysts say the rally is driven by institutional demand. Some warn of a pullback if macro data disappoints.';

test('quoted English source: hook scene carries the label, body keeps every sentence', () => {
  for (const p of PLATFORMS) {
    const v = makeVariant({ topic: 'Bitcoin is back above $100K as ETF inflows surge.', angle: post, sourceUrl: 'https://x.com/alice/status/1' }, crypto, p);
    assert.deepEqual(v.scenes[0].lines, ['(trích bài gốc)'], p);
    assert.equal(v.scenes.filter(s => s.lines.includes('(trích bài gốc)')).length, 1, p + ' label once');
    const body = v.scenes.slice(1).flatMap(s => s.lines).join(' ');
    for (const s of post.split(/(?<=\.)\s+/)) assert.ok(body.includes(s), p + ' missing ' + s);
    assert.ok(!v.skip, v.skip);
  }
});

test('Vietnamese body is not labelled as a quote', () => {
  const v = makeVariant({ topic: 'Cách mình dùng công cụ trí tuệ nhân tạo để tóm tắt tài liệu dài và ghi chú các cuộc họp mỗi ngày', angle: '' }, crypto, 'tiktok');
  assert.ok(!v.scenes.some(s => s.lines.includes('(trích bài gốc)')));
});
