// Niche profiles: hook templates, styles, lengths per platform, hashtags, banned claims, disclaimer.
// The two seed niches are defaults; they can be edited later through upsertNiche.

const LENGTHS = { tiktok: [61, 90], instagram: [15, 45], x: [20, 60], youtube: [30, 59] };

const SEED = [
  {
    id: 'crypto-defi',
    name: 'Crypto / DeFi',
    hookTemplates: [
      'Vì sao {topic} được chú ý tuần này?',
      'Điều gì đang xảy ra với {topic}?',
      'Có gì đáng chú ý về {topic}?',
      '{topic} có gì mới tuần này?'
    ],
    styleIds: ['terminal', 'poster', 'chat'],
    voice: 'auto',
    lang: 'vi',
    lengths: LENGTHS,
    hashtags: ['#crypto', '#defi', '#blockchain', '#web3'],
    bannedClaims: [
      'chắc chắn lãi', 'cam kết lợi nhuận', 'lợi nhuận đảm bảo', 'x2 tài khoản', 'x10', 'nhân đôi tài khoản',
      'làm giàu nhanh', 'không rủi ro', 'lãi chắc', 'guaranteed profit', 'guaranteed returns', 'risk-free',
      'get rich quick', '100x', 'to the moon', 'mua ngay', 'buy now', 'đừng bỏ lỡ', "don't miss"
    ],
    disclaimer: 'Không phải lời khuyên tài chính.',
    postWindows: ['07:00-09:00', '19:00-22:00']
  },
  {
    id: 'ai-tools',
    name: 'Công cụ AI',
    hookTemplates: [
      'Vì sao {topic} được chú ý tuần này?',
      'Điều gì đang xảy ra với {topic}?',
      'Có gì đáng chú ý về {topic}?',
      '{topic} có gì mới tuần này?'
    ],
    styleIds: ['chat', 'terminal', 'poster'],
    voice: 'auto',
    lang: 'vi',
    lengths: LENGTHS,
    hashtags: ['#ai', '#aitools', '#congcuai', '#productivity'],
    bannedClaims: ['kiếm tiền chắc chắn', 'guaranteed income', 'không cần làm gì vẫn có tiền'],
    disclaimer: '',
    postWindows: ['08:00-10:00', '18:00-21:00']
  }
];

const bad = message => Object.assign(new Error(message), { status: 400 });
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LIST_FIELDS = ['hookTemplates', 'styleIds', 'hashtags', 'bannedClaims', 'postWindows'];
const PLATFORMS = ['tiktok', 'instagram', 'x', 'youtube'];
const NEUTRAL = ['Vì sao {topic} được chú ý tuần này?', 'Điều gì đang xảy ra với {topic}?', 'Có gì đáng chú ý về {topic}?', '{topic} có gì mới tuần này?'];

// Hook templates that promise content a video without an AI writer cannot deliver (lists, explanations, before/after).
const PROMISING = [
  '{topic} đang âm thầm thay đổi thị trường', '3 điều ít ai để ý về {topic}', '{topic}: giải thích trong 60 giây',
  'Đừng dùng {topic} trước khi biết điều này', '3 công cụ AI thay thế cho {topic}', 'Công cụ AI này làm {topic} trong 1 phút',
  'Trước và sau khi dùng AI cho {topic}',
  '{topic} nhanh hơn với AI', 'Ít người biết công cụ AI này: {topic}'
];

function fromRow(r) {
  if (!r) return r;
  const n = { ...r };
  for (const f of LIST_FIELDS) n[f] = JSON.parse(r[f]);
  n.lengths = JSON.parse(r.lengths);
  // Niches saved earlier may still hold promising templates: drop them when reading.
  n.hookTemplates = n.hookTemplates.map((t, i) => PROMISING.includes(t.trim()) ? NEUTRAL[i % NEUTRAL.length] : t);
  return n;
}

function clean(input, creating) {
  const n = {};
  if (creating) {
    if (typeof input.id !== 'string' || !ID.test(input.id)) throw bad('id must be lowercase letters, digits and dashes');
    n.id = input.id;
  }
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) throw bad('name must be a non-empty string');
    n.name = input.name.trim();
  } else if (creating) throw bad('name is required');
  for (const f of LIST_FIELDS) {
    if (input[f] === undefined) continue;
    if (!Array.isArray(input[f]) || input[f].some(v => typeof v !== 'string')) throw bad(f + ' must be a list of strings');
    n[f] = JSON.stringify(input[f]);
  }
  for (const f of ['voice', 'lang', 'disclaimer']) {
    if (input[f] === undefined) continue;
    if (typeof input[f] !== 'string') throw bad(f + ' must be a string');
    n[f] = input[f];
  }
  if (input.lengths !== undefined) {
    const l = input.lengths;
    if (!l || typeof l !== 'object') throw bad('lengths must be an object');
    for (const p of PLATFORMS) {
      const r = l[p];
      if (!Array.isArray(r) || r.length !== 2 || !r.every(x => Number.isInteger(x) && x > 0) || r[0] > r[1]) {
        throw bad('lengths.' + p + ' must be [min, max] seconds');
      }
    }
    n.lengths = JSON.stringify(Object.fromEntries(PLATFORMS.map(p => [p, l[p]])));
  }
  return n;
}

async function getNiche(repo, id) {
  return fromRow(await repo.db.get('SELECT * FROM niches WHERE id = ?', [id]));
}

async function listNiches(repo) {
  return (await repo.db.all('SELECT * FROM niches ORDER BY id')).map(fromRow);
}

// Create or update a niche by id.
async function upsertNiche(repo, input) {
  const id = input && input.id;
  const exists = typeof id === 'string' && await getNiche(repo, id);
  const n = clean(input || {}, !exists);
  if (exists) {
    const keys = Object.keys(n).filter(k => k !== 'id');
    if (keys.length) await repo.db.run('UPDATE niches SET ' + keys.map(k => k + ' = ?').join(', ') + ' WHERE id = ?', [...keys.map(k => n[k]), id]);
  } else {
    const row = { hookTemplates: '[]', styleIds: '[]', voice: 'auto', lang: 'vi', lengths: JSON.stringify(LENGTHS),
      hashtags: '[]', bannedClaims: '[]', disclaimer: '', postWindows: '[]', ...n };
    const keys = Object.keys(row);
    await repo.db.run('INSERT INTO niches (' + keys.join(', ') + ') VALUES (' + keys.map(() => '?').join(', ') + ')', keys.map(k => row[k]));
  }
  return getNiche(repo, id);
}

// Insert the seed niches that are missing. Never overwrites an edited niche.
async function seedNiches(repo) {
  for (const s of SEED) if (!(await getNiche(repo, s.id))) await upsertNiche(repo, s);
}

module.exports = { SEED, LENGTHS, listNiches, getNiche, upsertNiche, seedNiches };
