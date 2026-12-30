// One idea -> one script per platform, sized for that platform's length in the niche profile.
// The hook is a complete Vietnamese sentence from the niche templates with a short keyword slot, never cut with "…".
// The body is the idea's own content. The video is a sequence of lumreels starter scenes (10 s each, one per beat),
// each stretched at most 1.5x.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkText, addDisclaimer } = require('./safety');

const STUDIO = path.join(__dirname, '..', '..', 'studio');
const PLATFORMS = ['tiktok', 'instagram', 'x', 'youtube'];
const LIMITS = { title: 48, line: 64, lines: 4, cta: 44 }; // lumreels STARTER_LIMITS
const SCENE_SEC = 10;
const MAX_STRETCH = 1.5;
const SLOT_MAX = 20;
const STYLES = ['poster', 'terminal', 'chat'];

const len = s => [...s].length;
const clean = s => String(s || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
const fits = (s, n) => len(s) <= n && !s.includes('…');

// Cut at a word boundary, never adding "…".
function cutWords(s, n) {
  s = clean(s);
  if (len(s) <= n) return s;
  let out = '';
  for (const w of s.split(' ')) {
    const next = out ? out + ' ' + w : w;
    if (len(next) > n) break;
    out = next;
  }
  return out;
}

const LEAD = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'new', 'how', 'why', 'what', '3', '5']);
// Words that end the subject noun phrase of an English headline: verbs, clause words, "now".
const STOP = new Set(['now', 'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'can', 'could', 'will', 'would',
  'may', 'might', 'should', 'do', 'does', 'did', 'that', 'which', 'who', 'why', 'how', 'when', 'you', 'we', 'they', 'it',
  'and', 'or', 'but', 'to', 'for', 'with', 'from', 'of', 'in', 'on', 'at', 'as', 'by', 'into', 'after', 'before',
  'turns', 'route', 'routes', 'hit', 'hits', 'pass', 'passes', 'remain', 'remains', 'turned', 'dropped', 'drop', 'drops',
  'becoming', 'become', 'spreading', 'spread', 'explained', 'compared', 'cite', 'cites', 'add', 'adds', 'got', 'gets',
  'replace', 'replaces', 'fill', 'fills', 'run', 'runs', 'make', 'makes', 'flipped', 'flip', 'track', 'tracks',
  'quietly', 'just', 'still', 'again', 'here']);
const TRAIL = new Set(['now', 'is', 'are', 'was', 'were', 'the', 'a', 'an', 'today', 'here']);
const VAGUE = new Set(['something', 'someone', 'people', 'things', 'thing', 'stuff', 'it']);

const stripPunct = s => s.replace(/^[\s"'“”‘’([{#]+|[\s"'“”‘’)\]}.,:;!?…]+$/g, '').trim();
const bare = w => w.toLowerCase().replace(/^[^\p{L}\p{N}$]+|[^\p{L}\p{N}]+$/gu, '');

function trimPhrase(words) {
  words = words.map(stripPunct).filter(Boolean);
  while (words.length > 1 && LEAD.has(bare(words[0]))) words.shift();
  while (words.length && TRAIL.has(bare(words[words.length - 1]))) words.pop();
  return words.join(' ');
}

// Keyword for the hook slot: a meaningful phrase from the topic (ticker, subject noun phrase), never cut by length.
// Returns null when no clean phrase is found; the hook is then a generic niche hook without a slot.
function slotOf(idea) {
  let topic = clean(idea.topic).replace(/^#/, '').replace(/\s*\([^)]*\)\s*$/, '');
  if (!topic) return null;
  const ticker = /^\$[A-Za-z][A-Za-z0-9]{1,9}\b/.exec(topic);
  if (ticker) return ticker[0];
  if (VI.test(topic)) {
    const t = trimPhrase(topic.split(' '));
    return t || null;
  }
  // "Onchain treasuries: how DAOs track runway" -> the part before the colon names the subject.
  const head = topic.split(/:\s+/)[0];
  const words = [];
  for (const w of head.split(' ')) {
    if (words.length && STOP.has(bare(w))) break;
    words.push(w);
    if (/[,;]$/.test(w)) break;
  }
  let phrase = trimPhrase(words);
  // "Automating email triage with an AI agent": the subject is the thing after "with".
  if (/^\p{L}+ing$/u.test(bare(head.split(' ')[0]))) {
    const m = /\bwith (?:a |an |the )?(.+)$/i.exec(topic);
    if (m) phrase = trimPhrase(m[1].split(' ').slice(0, 4));
  }
  // "3 things nobody tells you about MEV bots": the subject follows "about".
  if (!phrase || phrase.split(' ').some(w => VAGUE.has(bare(w)))) {
    const m = /\babout (?:a |an |the )?(.+)$/i.exec(topic);
    phrase = m ? trimPhrase(m[1].split(/:\s+/)[0].split(' ')) : '';
  }
  if (!phrase || phrase.split(' ').some(w => VAGUE.has(bare(w)))) return null;
  if (phrase.split(' ').length > 5) return null;
  const named = /\$|^\p{Lu}|\b(ai|defi|crypto|bitcoin|ethereum|stablecoin|restaking|wallet|layer 2)\b/iu.test(phrase);
  return named ? phrase : null;
}

const VI = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// A hook template must read as a full sentence once the slot is filled: the slot cannot follow a dangling word
// ("Ví này vừa {topic}", "Sai lầm phổ biến khi {topic}") and the template cannot end on one.
const DANGLING = new Set(['vừa', 'khi', 'và', 'của', 'cho', 'với', 'để', 'là', 'thay', 'bị', 'được', 'sẽ', 'đã', 'đang',
  'rất', 'các', 'những', 'một', 'trong', 'từ', 'đến', 'về', 'như', 'hay', 'hoặc', 'nếu', 'vì', 'mà', 'thì', 'còn', 'cũng']);

function completeTemplate(t) {
  t = clean(t);
  if (!t.includes('{topic}')) return false;
  const words = t.replace(/[?!.,:;]+$/, '').split(' ');
  if (DANGLING.has(words[words.length - 1].toLowerCase())) return false;
  const before = /(\S+)\s+\{topic\}/.exec(t);
  if (before && ['vừa', 'khi', 'thay', 'đang', 'sẽ', 'đã', 'bị', 'được'].includes(before[1].toLowerCase())) return false;
  return true;
}

const FALLBACK_TEMPLATES = ['Vì sao {topic} được chú ý tuần này?', 'Điều gì đang xảy ra với {topic}?'];

// Generic hooks with no keyword slot, used when the topic gives no clean phrase.
const GENERIC_HOOKS = {
  'crypto-defi': ['Điều gì đang diễn ra trên thị trường crypto?', 'Có gì đáng chú ý trong crypto tuần này?'],
  'ai-tools': ['Công cụ AI nào đáng thử tuần này?', 'AI đang thay đổi cách làm việc ra sao?']
};
const GENERIC_DEFAULT = ['Điều gì đáng chú ý tuần này?'];
const genericHooks = niche => GENERIC_HOOKS[niche.id] || GENERIC_DEFAULT;

// Template and slot repeat a word ("Công cụ AI này làm AI tool"): skip that template.
function repeats(template, slot) {
  const words = x => x.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const tw = new Set(words(template.replace('{topic}', ' ')));
  return words(slot).some(w => tw.has(w) && (/\d/.test(w) ? w.length > 1 : /[a-z]/.test(w) || w.length > 2));
}

// Keep a hook that is already a short Vietnamese sentence and does not paste in a non-Vietnamese topic.
// Otherwise fill the chosen niche template with the slot; if it does not fit, use another template.
// The slot is never shortened; if no template fits it, use a generic hook.
// Returns { text, template }: template is the hook template actually filled, null when a ready hook or a generic hook is used.
function buildHookInfo(idea, niche) {
  const given = clean(idea.hook);
  const topic = clean(idea.topic).replace(/^#/, '');
  const pasted = topic && !VI.test(topic) && given.toLowerCase().includes(topic.toLowerCase());
  if (!idea.hookTemplate && given && VI.test(given) && fits(given, LIMITS.title) && !pasted) return { text: given, template: null };

  const slot = slotOf(idea);
  const generic = genericHooks(niche).find(h => fits(h, LIMITS.title));
  if (!slot) return { text: generic, template: null };
  const templates = [];
  if (idea.hookTemplate) templates.push(idea.hookTemplate);
  for (const t of niche.hookTemplates || []) if (!templates.includes(t)) templates.push(t);
  const usable = templates.filter(completeTemplate);
  for (const t of FALLBACK_TEMPLATES) if (!usable.includes(t)) usable.push(t);
  for (const t of usable) {
    if (repeats(t, slot)) continue;
    const filled = clean(t.replace(/\{topic\}/g, slot));
    if (fits(filled, LIMITS.title)) return { text: filled, template: t };
  }
  return { text: generic, template: null };
}

function buildHook(idea, niche) {
  return buildHookInfo(idea, niche).text;
}

// Source text of an idea: the full post (angle) when it is real content, else the topic.
// Competitor angles describe shot structure ("hook 76s, 1 shots, ...") and TikTok angles are post counts, not content.
function sourceText(idea) {
  const angle = clean(idea.angle);
  const meta = /^hook [\d.]+s,/.test(angle) || /^[\d.]+[KM]? posts on TikTok$/.test(angle);
  const topic = clean(idea.topic).replace(/^#/, '').replace(/\s*\([^)]*\)\s*$/, '');
  return { text: angle && !meta ? angle : topic, meta: meta ? angle : '' };
}

const sentences = s => s.split(/(?<=[.!?])\s+|\s*[;\n]\s*/).map(x => x.trim()).filter(x => /[\p{L}\p{N}]/u.test(x));

// Wrap one sentence into display lines of at most n chars, at word boundaries. A single word longer than n is split.
function wrapLines(s, n) {
  const out = [];
  let cur = '';
  for (let w of s.split(' ')) {
    while (len(w) > n) {
      if (cur) { out.push(cur); cur = ''; }
      out.push([...w].slice(0, n).join(''));
      w = [...w].slice(n).join('');
    }
    if (!w) continue;
    if (cur && len(cur + ' ' + w) > n) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur);
  return out;
}

// Body beats: one beat per sentence of the source, keeping every sentence whole (a long sentence wraps onto
// several lines of its beat). Returns beats as arrays of lines.
const MAX_BEAT_LINES = 3; // chat shows the hook as a line too, and a scene holds 4 lines
function bodyBeats(idea) {
  const { text, meta } = sourceText(idea);
  const beats = [];
  for (const sentence of sentences(text)) {
    const lines = wrapLines(sentence, LIMITS.line);
    for (let i = 0; i < lines.length; i += MAX_BEAT_LINES) beats.push(lines.slice(i, i + MAX_BEAT_LINES));
  }
  // Where the quoted post came from.
  const h = /(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\//.exec(idea.sourceUrl || '');
  if (h && h[1] !== 'i' && beats.length) beats.push(['Nguồn: @' + h[1] + ' trên X']);
  // A TikTok hashtag trend has only its post count besides the tag.
  const posts = /^([\d.]+[KMB]?) posts on TikTok$/.exec(meta);
  if (posts && beats.length) beats.push(['TikTok: ' + posts[1] + ' bài đăng']);
  return beats;
}

const POINTS = { instagram: 2, x: 3, youtube: 3, tiktok: 4 };

function makeVariant(idea, niche, platform, { lang = niche.lang } = {}) {
  if (!PLATFORMS.includes(platform)) throw new Error('unknown platform: ' + platform);
  const [min, max] = niche.lengths[platform];
  const hookInfo = buildHookInfo(idea, niche);
  const hook = hookInfo.text;
  const all = bodyBeats(idea).filter(b => !(b.length === 1 && b[0] === hook));
  // Shorter platforms show fewer beats, but never drop below what the minimum length needs.
  const minScenes = Math.ceil(min / (SCENE_SEC * MAX_STRETCH));
  const keep = Math.max(POINTS[platform], minScenes - 2);
  const content = all.slice(0, Math.max(keep, all.length));
  // Body quoted as-is from a non-Vietnamese source post: say so on screen.
  const quoted = content.length > 0 && !VI.test(sourceText(idea).text);
  const beatsBody = [...content];
  // Not enough beats for the platform minimum: show the content beats again (a second pass), never filler.
  for (let i = 0; content.length && 2 + beatsBody.length < minScenes; i++) beatsBody.push(content[i % content.length]);
  const lines = beatsBody.flat();

  const follow = 'Theo dõi để xem thêm';
  const endCta = cutWords(niche.disclaimer || follow, LIMITS.cta);
  // Beats: hook, each body beat, closing beat. One starter scene per beat.
  const scenesOut = beatsBody.length ? [
    { title: hook, lines: quoted ? ['(trích bài gốc)'] : beatsBody[0], cta: follow },
    ...beatsBody.map(b => ({ title: hook, lines: b, cta: follow })),
    { title: hook, lines: beatsBody[beatsBody.length - 1], cta: endCta }
  ] : [];
  const beats = scenesOut;
  const scenes = beats.length;
  const mid = Math.round((min + max) / 2);
  const targetSec = Math.min(mid, max, Math.floor(scenes * SCENE_SEC * MAX_STRETCH));

  const v = { platform, targetSec, hookTemplate: hookInfo.template, title: hook, lines, cta: endCta, hook, scenes: beats };
  v.script = [v.title, ...v.lines, v.cta].join('\n');
  const tags = niche.hashtags || [];
  v.caption = addDisclaimer([idea.topic, ...tags].join(' '), niche);
  v.hashtags = tags;
  const safety = checkText(v.script + '\n' + v.caption, niche);
  v.blocked = safety.ok ? null : safety.hits;
  // No real body content, or the length cannot reach the platform range: the video must not be rendered.
  if (!content.length) v.skip = 'no body content';
  else if (targetSec < min || targetSec > max) v.skip = `duration ${targetSec}s outside ${min}-${max}s`;
  return v;
}

function runLumreels(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(STUDIO, 'cli.mjs'), ...args], { cwd: STUDIO, timeout: 20 * 60 * 1000, maxBuffer: 10 << 20 },
      (err, stdout, stderr) => err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout));
  });
}

// Scale a starter scene from its 10 s timeline to `sec` seconds: text timings, composition and sfx.
function stretchScene(jobDir, sec) {
  const file = path.join(jobDir, 'scene', 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const m = /(<script id="lr-data" type="application\/json">)(.*?)(<\/script>)/s.exec(html);
  const data = JSON.parse(m[2]);
  const base = data.times.duration;
  if (sec === base) return;
  const k = sec / base;
  const r = x => Math.round(x * k * 100) / 100;
  for (const key of ['title', 'cta', 'gap']) data.times[key] = r(data.times[key]);
  data.times.lines = data.times.lines.map(r);
  data.times.duration = sec;
  html = html.slice(0, m.index + m[1].length) + JSON.stringify(data).replace(/</g, '\\u003c') + html.slice(m.index + m[1].length + m[2].length);
  html = html.replace(/data-duration="[\d.]+"/, `data-duration="${sec}"`).replace(/duration: [\d.]+, fps/, `duration: ${sec}, fps`);
  fs.writeFileSync(file, html);
  const audioFile = path.join(jobDir, 'scene', 'audio.json');
  const audio = JSON.parse(fs.readFileSync(audioFile, 'utf8'));
  for (const s of audio.sfx || []) s.t = r(s.t);
  fs.writeFileSync(audioFile, JSON.stringify(audio, null, 2));
}

const safe = s => String(s).replace(/\|/g, ' ');

async function renderScene(styleId, scene, lang, sec, voice) {
  // 'auto' keeps the starter default (no narration).
  // The chat title bar is a one-line contact name: a hook there gets clipped. Show the hook as the first message instead.
  const chat = styleId === 'chat';
  const title = chat ? (lang === 'en' ? 'Trending' : 'Xu hướng') : scene.title;
  const body = chat ? [scene.title, ...scene.lines] : scene.lines;
  const defer = sec != null && Math.abs(sec - SCENE_SEC) > 0.01;
  const out = await runLumreels(['make', '--starter', styleId, '--title', safe(title), '--lines', body.map(safe).join('|'),
    '--cta', safe(scene.cta), '--lang', lang === 'en' ? 'en' : 'vi',
    ...(voice && voice !== 'auto' ? ['--voice', voice] : []), ...(defer ? ['--no-render'] : []), '--json']);
  const job = JSON.parse(out);
  if (job.status !== (defer ? 'queued' : 'done')) throw new Error(`lumreels job ${job.id}: ${job.status} ${job.error || ''}`);
  const dir = path.join(STUDIO, 'jobs', job.id);
  if (Math.abs(sec - job.durationS) > 0.01) {
    stretchScene(dir, sec);
    const again = JSON.parse(await runLumreels(['render', job.id, '--json']));
    if (again.status !== 'done') throw new Error(`lumreels render ${job.id}: ${again.status} ${again.error || ''}`);
  }
  return path.join(dir, 'out.mp4');
}

// Render a variant as a sequence of starter scenes, one per beat. Returns { mp4, jobId }.
async function renderVariant(styleId, v) {
  const scenes = v.scenes || [{ title: v.title, lines: v.lines, cta: v.cta }];
  const sec = Math.round((v.targetSec / scenes.length) * 100) / 100;
  // Scenes cycle only within the styles the account chose (v.styles); the hook scene uses styleId.
  const pool = (v.styles || []).filter(s => STYLES.includes(s));
  if (!pool.includes(styleId)) pool.unshift(styleId);
  const start = pool.indexOf(styleId);
  const sceneStyles = scenes.map((_, i) => pool[(start + i) % pool.length]);
  const files = [];
  for (let i = 0; i < scenes.length; i++) {
    files.push(await renderScene(sceneStyles[i], scenes[i], v.lang, sec, v.voice));
  }
  if (files.length === 1) return { jobId: path.basename(path.dirname(files[0])), mp4: files[0], styles: sceneStyles };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-variant-'));
  let handedOff = false;
  try {
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, files.map(f => `file '${f.replace(/'/g, "'\\\\''")}'`).join('\n'));
    const mp4 = path.join(dir, 'out.mp4');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', mp4]);
    handedOff = true;
    return { jobId: files.map(f => path.basename(path.dirname(f))).join(','), mp4, styles: sceneStyles, tempDir: dir };
  } finally {
    if (!handedOff) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { makeVariant, renderVariant, renderScene, stretchScene, buildHook, slotOf, completeTemplate, PLATFORMS };
