// v2 step 3: one idea -> a script per platform, sized for the platform length.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeVariant, PLATFORMS } = require('../src/factory/variants');
const { SEED } = require('../src/factory/niches');

const idea = { topic: 'pool thanh khoản', hook: 'Pool thanh khoản là gì', angle: 'Nơi gửi token; Người giao dịch trả phí; Phí chia cho người gửi; Rủi ro khi giá lệch.' };

test('each platform variant targets the middle of its niche length range', () => {
  for (const niche of SEED) {
    for (const p of PLATFORMS) {
      const v = makeVariant(idea, niche, p);
      const [min, max] = niche.lengths[p];
      assert.ok(v.targetSec >= min && v.targetSec <= max, `${niche.id} ${p}`);
      assert.ok(v.lines.length >= 1 && v.lines.length <= 4);
      assert.ok([...v.title].length <= 48);
    }
  }
});

test('shorter platforms get no more points than tiktok, crypto variants carry the disclaimer', () => {
  const crypto = SEED.find(n => n.id === 'crypto-defi');
  assert.ok(makeVariant(idea, crypto, 'instagram').lines.length <= makeVariant(idea, crypto, 'tiktok').lines.length);
  assert.match(makeVariant(idea, crypto, 'x').script, /Không phải lời khuyên tài chính\./);
  assert.match(makeVariant(idea, crypto, 'x').caption, /Không phải lời khuyên tài chính\./);
});

test('a variant with a banned claim is flagged', () => {
  const crypto = SEED.find(n => n.id === 'crypto-defi');
  const v = makeVariant({ ...idea, hook: 'Coin này chắc chắn lãi' }, crypto, 'tiktok');
  assert.deepEqual(v.blocked, ['chắc chắn lãi', 'guaranteed return']);
});
