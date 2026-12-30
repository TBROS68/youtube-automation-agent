// v2 review round 3 fix 5: normal sentences with "trả lời", "lời nhắc", "lời kết", a percent across a comma,
// or a zoom "x2" pass; profit promises still block, with and without diacritics. Checked for both niches.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkText, norm } = require('../src/factory/safety');
const { SEED } = require('../src/factory/niches');

const PASS = [
  'Công cụ này 100% miễn phí, trả lời câu hỏi rất nhanh',
  'Trợ lý AI trả lời 100% yêu cầu',
  'Nhận lời nhắc khi pin còn 20%',
  'Hình ảnh được phóng to x2',
  'Phần lời kết tóm tắt 20% nội dung'
];
const BLOCK = [
  'lãi 20% mỗi tháng', 'lãi 100 phần trăm', '100% lãi', 'chắc chắn có lời', 'lời 20 phần trăm', '50 phần trăm lời',
  'lợi nhuận 30 phần trăm', 'x2 trong một tuần', 'X10 trong một tuần', 'có lời x2', 'lời nhắc: chắc chắn có lời'
];

for (const niche of SEED) {
  test(niche.id + ': normal sentences pass', () => {
    for (const s of PASS) assert.deepEqual(checkText(s, niche), { ok: true, hits: [] }, s);
  });
  test(niche.id + ': profit promises still block', () => {
    for (const s of BLOCK.flatMap(s => [s, norm(s)])) assert.equal(checkText(s, niche).ok, false, s);
  });
}
