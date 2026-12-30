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

function checkText(text, niche) {
  const hits = findBanned(text, niche);
  return { ok: hits.length === 0, hits };
}

// Append the niche disclaimer unless it is already there.
function addDisclaimer(text, niche) {
  const d = niche && niche.disclaimer;
  if (!d || norm(text).includes(norm(d))) return text;
  return String(text || '').trim() + '\n' + d;
}

module.exports = { findBanned, checkText, addDisclaimer, norm };
