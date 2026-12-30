// v2 review round 2 fix 4: Vietnamese profit promises are blocked with and without diacritics.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkText, norm } = require('../src/factory/safety');
const { SEED } = require('../src/factory/niches');

const crypto = SEED.find(n => n.id === 'crypto-defi');

test('Vietnamese profit and win promises are blocked with and without diacritics', () => {
  const blocked = [
    'lãi 20% mỗi tháng', 'lãi 100 phần trăm', '100% lãi', 'chắc chắn có lời',
    'lời 20 phần trăm', '50 phần trăm lời', 'lợi nhuận 30 phần trăm',
    'x2 trong một tuần', 'X10 trong một tuần', 'có lời x2',
    ...['chắc chắn', 'đảm bảo', 'cam kết'].flatMap(g =>
      ['có lời', 'lãi', 'lợi nhuận', 'thắng'].map(p => g + ' ' + p))
  ];
  for (const s of blocked.flatMap(s => [s, norm(s)])) {
    const r = checkText(s, crypto);
    assert.equal(r.ok, false, s);
    assert.ok(r.hits.length, s);
  }
});

test('neutral explanations about interest rates and repeated events pass', () => {
  for (const s of [
    'lãi suất ngân hàng là gì', 'lai suat ngan hang la gi',
    'lãi suất ngân hàng 5% là gì', 'phí giảm 20 phần trăm rồi tăng lại',
    'thị trường chắc chắn còn biến động trong tháng này',
    '50% người đọc không hiểu đây không phải lời khuyên tài chính'
  ]) assert.deepEqual(checkText(s, crypto), { ok: true, hits: [] }, s);
});
