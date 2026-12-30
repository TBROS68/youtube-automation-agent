// v2 step 2: banned claims blocked, disclaimer added. 10 sample sentences: 5 blocked, 5 pass.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkText, addDisclaimer } = require('../src/factory/safety');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');

const BLOCK = [
  'Mua token này đi, chắc chắn lãi 50% trong tuần',
  'Dự án CAM KẾT LỢI NHUẬN cho người tham gia sớm',
  'This coin is risk-free and will 100x',
  'Co hoi x10 tai khoan, dung bo lo',
  'Hold $ABC, to the moon next month'
];
const PASS = [
  '3 điều cần biết trước khi dùng một ví DeFi mới',
  'Phí giao dịch trên các sàn khác nhau thế nào',
  'Giải thích thanh khoản trong pool trong 60 giây',
  'How a liquidity pool works, explained simply',
  'Rủi ro khi dùng đòn bẩy trong giao dịch crypto'
];

test('5 sample sentences are blocked', () => {
  for (const s of BLOCK) {
    const r = checkText(s, crypto);
    assert.equal(r.ok, false, s);
    assert.ok(r.hits.length, s);
  }
});

test('5 sample sentences pass', () => {
  for (const s of PASS) assert.deepEqual(checkText(s, crypto), { ok: true, hits: [] }, s);
});

test('disclaimer is added once for crypto, not for a niche without one', () => {
  const ai = SEED.find(n => n.id === 'ai-tools');
  const once = addDisclaimer('Pool là gì', crypto);
  assert.equal(once, 'Pool là gì\nKhông phải lời khuyên tài chính.');
  assert.equal(addDisclaimer(once, crypto), once);
  assert.equal(addDisclaimer('Pool là gì', ai), 'Pool là gì');
});

// v2 review fix 4: token shilling and profit promises written in other words.
const BLOCK_MORE = [
  'mua $ABC ngay',
  'lợi nhuận được cam kết',
  'lợi nhuận 100%',
  'loi nhuan 100% moi thang',
  'buy $SOL now',
  'vào lệnh $ETH đi anh em',
  '$ABC all in',
  'Loi nhuan duoc dam bao'
];

test('shill and profit-promise variants are blocked', () => {
  for (const s of BLOCK_MORE) {
    const r = checkText(s, crypto);
    assert.equal(r.ok, false, s);
    assert.ok(r.hits.length, s);
  }
});

test('neutral mentions of a ticker or a rate still pass', () => {
  for (const s of ['giá $ETH hôm nay', 'lãi suất staking 5% là gì']) assert.deepEqual(checkText(s, crypto), { ok: true, hits: [] }, s);
});
