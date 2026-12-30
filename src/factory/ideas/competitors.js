// Ideas from competitor videos: run rea-video decompose, read breakdown.json, describe the hook structure.
// Competitor list: JSON file (FACTORY_COMPETITORS or data/factory/competitors.json):
//   [{ "nicheId": "crypto-defi", "channel": "@sample", "url": "https://...", "title": "...", "videoPath": "/path/clip.mp4" }]
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BREAKDOWN_DIR = path.join(__dirname, '..', '..', '..', 'data', 'factory', 'breakdowns');

function reaBin() {
  return process.env.REA_VIDEO_BIN || 'rea-video';
}

function breakdown(videoPath, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  return new Promise((resolve, reject) => {
    execFile(reaBin(), ['decompose', videoPath, '-o', outDir, '--lang', 'en', '--no-stems', '--no-ocr'],
      { timeout: 20 * 60 * 1000, maxBuffer: 10 << 20 },
      err => err ? reject(new Error('rea-video failed: ' + err.message)) : resolve(path.join(outDir, 'breakdown.json')));
  });
}

// Hook structure from a breakdown: opening shot length, shot count, pace, on-screen text at the start.
function hookStructure(b) {
  const shots = b.shots || [];
  const first = shots[0] || {};
  const duration = (b.summary && b.summary.duration) || (b.source && b.source.duration) || 0;
  const cues = ((b.packaging && b.packaging.text_cues) || []).filter(c => (c.t0 ?? c.start ?? 0) <= 3)
    .map(c => c.text).filter(Boolean);
  return {
    durationSec: Math.round(duration * 10) / 10,
    shots: shots.length,
    openingShotSec: Math.round(((first.end || 0) - (first.start || 0)) * 10) / 10,
    avgShotSec: shots.length ? Math.round((duration / shots.length) * 10) / 10 : null,
    openingText: cues,
    madeWith: (b.summary && b.summary.production_mix || []).map(p => p.label)
  };
}

async function competitorIdeas(niche, competitors, { breakdownDir = BREAKDOWN_DIR } = {}) {
  const ideas = [];
  for (const c of competitors.filter(c => c.nicheId === niche.id)) {
    if (!c.videoPath || !fs.existsSync(c.videoPath)) throw new Error('competitor video missing: ' + (c.videoPath || c.url));
    const key = crypto.createHash('sha1').update(c.videoPath + ':' + fs.statSync(c.videoPath).mtimeMs).digest('hex').slice(0, 12);
    const file = await breakdown(c.videoPath, path.join(breakdownDir, key));
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    const h = hookStructure(b);
    const topic = c.title || c.channel || path.basename(c.videoPath);
    ideas.push({
      nicheId: niche.id,
      source: 'competitor',
      sourceUrl: c.url || null,
      topic,
      hook: (niche.hookTemplates || ['{topic}'])[0].replace('{topic}', topic),
      angle: `hook ${h.openingShotSec}s, ${h.shots} shots, ${h.durationSec}s total, avg shot ${h.avgShotSec}s` +
        (h.openingText.length ? ', opening text: ' + h.openingText.join(' / ') : '') +
        (h.madeWith.length ? ', made with: ' + h.madeWith.join(', ') : ''),
      score: 0.5,
      breakdownPath: file,
      hookStructure: h
    });
  }
  return ideas;
}

function loadCompetitors(file = process.env.FACTORY_COMPETITORS || path.join(__dirname, '..', '..', '..', 'data', 'factory', 'competitors.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { competitorIdeas, hookStructure, loadCompetitors, BREAKDOWN_DIR };
