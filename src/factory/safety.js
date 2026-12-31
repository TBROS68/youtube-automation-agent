// Content filter: block a niche's banned claims (profit promises, token shilling) and add its disclaimer.

// Lowercase, drop accents, collapse spaces, so "Chắc Chắn Lãi" matches "chac chan lai" too.
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ');
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Banned claims found in text. Short claims like "x10" match whole words only.
function findBanned(text, niche) {
  const hay = norm(text);
  return ((niche && niche.bannedClaims) || []).filter(claim => {
    const c = norm(claim).trim();
    if (!c) return false;
    return new RegExp('(^|[^a-z0-9])' + escape(c) + '($|[^a-z0-9])').test(hay);
  });
}

// Patterns beyond the fixed phrases: token shilling ($TICKER plus a buy call) and profit promises (percent, guaranteed).
const BUY = '(?:mua|buy|gom|vao lenh|all in|all-in|xuong tien)';
const TICKER = '\\$[a-z][a-z0-9]{1,14}\\b';
// Distinguish accented words that look alike without accents (lãi/lại, lời/lỗi, thắng/tháng).
function patternText(text) {
  const raw = String(text || '').normalize('NFC').toLowerCase();
  const same = { lai: ['lãi'], loi: ['lời', 'lợi'], thang: ['thắng'], roi: ['roi'] };
  return norm(raw.replace(/\p{L}+/gu, w => {
    const n = norm(w);
    return same[n] && w !== n && !same[n].includes(w) ? '_' : w;
  }));
}

const PROFIT = '(?:loi nhuan|loi tuc|(?<!tra )loi(?! (?:khuyen|nhac|ket)\\b)|lai(?! suat\\b)|profit|returns?|roi)';
const PERCENT = '\\d+(?:[.,]\\d+)?\\s*(?:%|phan tram\\b)';
// Profit and percent in the same clause only: never across punctuation.
const GAP = '[^.!?,;:\n]{0,25}';
const GUARANTEE = '(?:cam ket|dam bao|bao dam|chac chan|guaranteed?|guarantee)';
const PROMISED = '(?:' + PROFIT + '|thang)';
const PATTERNS = [
  ['shill token', new RegExp('\\b' + BUY + '\\b.{0,40}' + TICKER + '|' + TICKER + '.{0,40}\\b' + BUY + '\\b|' + TICKER + '.{0,20}\\bx\\d+\\b')],
  ['profit percent', new RegExp('\\b' + PROFIT + '\\b' + GAP + PERCENT + '|' + PERCENT + GAP + '\\b' + PROFIT + '\\b' + '|' + '\\b' + PROFIT + '\\b\\s*[:\\-–—]\\s*' + PERCENT)],
  // "phóng to x2", "zoom x2": a zoom factor, not a profit multiple.
  ['profit multiple', /(?<!phong to )(?<!zoom )\b(?:x2|x10)\b/],
  ['guaranteed return', new RegExp('\\b' + PROMISED + '\\b.{0,25}\\b' + GUARANTEE + '\\b|\\b' + GUARANTEE + '\\b.{0,25}\\b' + PROMISED + '\\b')]
];

function findPatterns(text) {
  // Unaccented "dung lai" means "dừng lại" (stop), not a profit. Keep an explicit "lãi" blocked.
  const raw = String(text || '').normalize('NFC').toLowerCase()
    .replace(/(?<![\p{L}\p{N}])(dung|quay|tro|lap|giu) lai(?=[^\p{L}\p{N}]|$)/gu, '$1 _');
  const hay = patternText(raw);
  return PATTERNS.filter(([, re]) => re.test(hay)).map(([name]) => name);
}

function checkText(text, niche) {
  const hits = [...findBanned(text, niche), ...findPatterns(text)];
  return { ok: hits.length === 0, hits };
}

// Append the niche disclaimer unless it is already there.
function addDisclaimer(text, niche) {
  const d = niche && niche.disclaimer;
  if (!d || norm(text).includes(norm(d))) return text;
  return String(text || '').trim() + '\n' + d;
}

module.exports = { findBanned, findPatterns, checkText, addDisclaimer, norm };
