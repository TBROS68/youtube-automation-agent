const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { transition } = require('./state');

const STUDIO = path.join(__dirname, '..', '..', 'studio');
const VIDEO_DIR = path.join(__dirname, '..', '..', 'data', 'factory', 'videos');
const STARTERS = ['poster', 'terminal', 'chat'];

// No LLM key: topics and scripts come from fixed templates filled with the account niche.
// ponytail: swap in lumreels rewrite/LLM script writing once a key is configured.
const TEMPLATES = {
  vi: [
    { topic: '3 mẹo {niche} cho người mới', lines: ['Bắt đầu từ điều cơ bản nhất', 'Làm đều mỗi ngày 10 phút', 'Ghi lại kết quả để so sánh'], cta: 'Lưu lại để làm thử nhé' },
    { topic: 'Sai lầm hay gặp khi {niche}', lines: ['Vội vàng bỏ qua bước chuẩn bị', 'Làm quá nhiều thứ cùng lúc', 'Bỏ cuộc trước khi thấy kết quả'], cta: 'Bạn từng mắc lỗi nào?' },
    { topic: '{niche}: điều ít ai nói', lines: ['Kết quả đến chậm hơn bạn nghĩ', 'Dụng cụ đơn giản là đủ', 'Quan trọng là làm đúng cách'], cta: 'Theo dõi để xem phần tiếp theo' },
    { topic: 'Lịch {niche} trong 1 tuần', lines: ['Thứ 2: chuẩn bị', 'Thứ 4: thực hành', 'Thứ 7: xem lại kết quả'], cta: 'Lưu lịch này lại nhé' },
    { topic: 'Hỏi nhanh về {niche}', lines: ['Cần bao lâu để thấy kết quả?', 'Người mới nên bắt đầu từ đâu?', 'Có cần mua đồ đắt tiền không?'], cta: 'Bình luận câu hỏi của bạn' }
  ],
  en: [
    { topic: '3 {niche} tips for beginners', lines: ['Start with the very basics', 'Practice 10 minutes every day', 'Write results down to compare'], cta: 'Save this and try it' },
    { topic: 'Common {niche} mistakes', lines: ['Skipping the preparation step', 'Doing too many things at once', 'Quitting before results show'], cta: 'Which one have you made?' },
    { topic: '{niche}: what few people say', lines: ['Results come slower than you think', 'Simple tools are enough', 'Doing it right matters most'], cta: 'Follow for part two' },
    { topic: 'A 1-week {niche} plan', lines: ['Monday: prepare', 'Wednesday: practice', 'Saturday: review results'], cta: 'Save this plan' },
    { topic: 'Quick questions about {niche}', lines: ['How long until results?', 'Where should beginners start?', 'Do I need expensive gear?'], cta: 'Comment your question' }
  ]
};

function hash(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

// Template and wording depend on the account id and the video index, so two accounts
// with the same niche get different scripts. attempt > 0 varies the wording further.
function makeScript(account, index, attempt = 0) {
  const lang = account.lang === 'en' ? 'en' : 'vi';
  const list = TEMPLATES[lang];
  const seed = hash(account.id + ':' + index + ':' + attempt);
  const t = list[seed % list.length];
  const niche = account.niche || (lang === 'en' ? 'this topic' : 'chủ đề này');
  let topic = t.topic.replace('{niche}', niche);
  const lines = [...t.lines];
  // Rotate the order of the points, differently per account.
  const shift = (seed >>> 8) % lines.length;
  lines.push(...lines.splice(0, shift));
  if (attempt > 0 || index >= list.length) {
    const n = index + 1 + attempt;
    topic = lang === 'en' ? `${topic} (part ${n})` : `${topic} (phần ${n})`;
  }
  const script = [topic, ...lines, t.cta].join('\n');
  const tag = niche.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-zA-Z0-9]/g, '');
  const hashtags = ['#' + tag, '#shorts', '#' + account.platform].filter(h => h.length > 1);
  return { topic, script, lines, cta: t.cta, caption: topic + ' ' + hashtags.join(' '), hashtags, lang };
}

function runLumreels(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(STUDIO, 'cli.mjs'), ...args], { cwd: STUDIO, timeout: 15 * 60 * 1000, maxBuffer: 10 << 20 },
      (err, stdout, stderr) => err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout));
  });
}

async function renderStarter(styleId, s) {
  const out = await runLumreels(['make', '--starter', styleId, '--title', s.topic, '--lines', s.lines.join('|'),
    '--cta', s.cta, '--lang', s.lang,
    ...(s.voice && s.voice !== 'auto' ? ['--voice', s.voice] : []), '--json']);
  const job = JSON.parse(out);
  if (job.status !== 'done') throw new Error(`lumreels job ${job.id}: ${job.status} ${job.error || ''}`);
  return { jobId: job.id, mp4: path.join(STUDIO, 'jobs', job.id, 'out.mp4') };
}

async function generateForAccount(repo, accountId, n, { render = renderStarter } = {}) {
  const account = await repo.getAccount(accountId);
  if (!account) throw new Error(`Account not found: ${accountId}`);
  const niche = account.nicheId ? await require('./niches').getNiche(repo, account.nicheId) : null;
  const styles = account.styleIds.filter(s => STARTERS.includes(s));
  const pool = styles.length ? styles : STARTERS;
  const existing = (await repo.listVideos({ accountId })).length;
  fs.mkdirSync(VIDEO_DIR, { recursive: true });

  const made = [];
  for (let i = 0; i < n; i++) {
    const k = existing + i;
    const used = new Set((await repo.listVideos()).map(v => v.script));
    let s = makeScript(account, k);
    for (let attempt = 1; used.has(s.script) && attempt < 50; attempt++) s = makeScript(account, k, attempt);
    if (used.has(s.script)) throw new Error('could not make a unique script for ' + accountId);
    const styleId = pool[k % pool.length];
    let video = await repo.createVideo({ accountId, topic: s.topic, script: s.script, styleId, caption: s.caption, hashtags: s.hashtags });
    try {
      const r = await render(styleId, niche ? { ...s, voice: niche.voice } : s);
      const mp4Path = path.join(VIDEO_DIR, video.id + '.mp4');
      fs.copyFileSync(r.mp4, mp4Path);
      transition(video, 'rendered');
      // The first videos of an account wait for manual approval; later ones skip it when autoPost is on.
      transition(video, account.autoPost ? 'approved' : 'awaiting_approval');
      video = await repo.updateVideo(video.id, { mp4Path, status: video.status });
    } catch (err) {
      transition(video, 'failed');
      video = await repo.updateVideo(video.id, { status: video.status, error: err.message });
    }
    made.push(video);
  }
  return made;
}

module.exports = { generateForAccount, makeScript, STARTERS };
