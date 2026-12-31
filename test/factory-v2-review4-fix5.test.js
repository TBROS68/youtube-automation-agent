// v2 review round 4 fix 5: unaccented "dừng lại" is not a profit promise.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkText, norm } = require('../src/factory/safety');
const { SEED } = require('../src/factory/niches');

for (const niche of SEED) {
  test(niche.id + ': stopping passes but guaranteed profit remains blocked', () => {
    for (const s of ['chắc chắn hãy dừng lại', 'chắc chắn quay lại', 'đảm bảo sẽ trở lại']) {
      for (const t of [s, norm(s)]) assert.deepEqual(checkText(t, niche), { ok: true, hits: [] }, t);
    }
    for (const s of ['chắc chắn có lời', 'chắc chắn lãi', 'chắc chắn dừng lại thì có lời', 'chắc chắn dừng lại, lãi 20%']) {
      assert.equal(checkText(s, niche).ok, false, s);
      assert.equal(checkText(norm(s), niche).ok, false, norm(s));
    }
  });
}
