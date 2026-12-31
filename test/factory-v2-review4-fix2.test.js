// v2 review round 4 fix 2: a colon or dash between a profit word and a percentage still states a profit.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkText, norm } = require('../src/factory/safety');
const { SEED } = require('../src/factory/niches');

const BLOCK = [];
for (const word of ['Lợi nhuận', 'Lãi', 'Lời']) {
  for (const sep of [': ', ':', ' - ', ' – ', ' — ', '-']) BLOCK.push(word + sep + '30% mỗi tháng');
}
const PASS = [
  'Công cụ này 100% miễn phí, trả lời câu hỏi rất nhanh',
  'Trợ lý AI trả lời 100% yêu cầu',
  'Nhận lời nhắc khi pin còn 20%',
  'Hình ảnh được phóng to x2',
  'Lợi nhuận. 30% người dùng dùng công cụ mới',
  'Trả lời: 100% yêu cầu đã được xử lý',
  'Lời nhắc: pin còn 20% dung lượng'
];

for (const niche of SEED) {
  test(niche.id + ': profit labels with colon or dash block, with and without diacritics', () => {
    for (const s of BLOCK.flatMap(s => [s, norm(s)])) assert.equal(checkText(s, niche).ok, false, s);
    for (const s of PASS.flatMap(s => [s, norm(s)])) assert.deepEqual(checkText(s, niche), { ok: true, hits: [] }, s);
  });
}
