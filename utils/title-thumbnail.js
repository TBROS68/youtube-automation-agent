const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const sharp = require('sharp');

const run = promisify(execFile);
const WIDTH = 1280;
const HEIGHT = 720;
const MAX_LINES = 3;

const escapeXml = text => text.replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]
));

// Break the title into at most three lines, shortening it when it does not fit
function wrapTitle(title, maxCharacters = 22) {
  const lines = [''];
  for (const word of title.trim().split(/\s+/)) {
    const candidate = `${lines[lines.length - 1]} ${word}`.trim();
    if (candidate.length <= maxCharacters || !lines[lines.length - 1]) {
      lines[lines.length - 1] = candidate;
    } else {
      lines.push(word);
    }
  }
  if (lines.length > MAX_LINES) {
    lines.length = MAX_LINES;
    lines[MAX_LINES - 1] += '…';
  }
  return lines;
}

function titleOverlay(title) {
  const lines = wrapTitle(title);
  const lineHeight = 104;
  const firstBaseline = HEIGHT - 70 - (lines.length - 1) * lineHeight;
  const text = lines
    .map((line, i) => `<text x="64" y="${firstBaseline + i * lineHeight}">${escapeXml(line)}</text>`)
    .join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
    <defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.25" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.85"/>
    </linearGradient></defs>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#shade)"/>
    <g font-family="Be Vietnam Pro, Segoe UI, Arial, DejaVu Sans, sans-serif" font-size="88" font-weight="800"
      fill="#fff" stroke="#000" stroke-width="10" stroke-linejoin="round" paint-order="stroke">${text}</g>
  </svg>`);
}

async function videoSeconds(videoPath) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoPath
  ], { windowsHide: true });
  return Number(stdout) || 0;
}

/** A 1280x720 thumbnail: a frame from the video with the title on it. */
async function thumbnailFromVideo(videoPath, title, outputPath) {
  const framePath = `${outputPath}.frame.png`;
  try {
    const at = (await videoSeconds(videoPath)) * 0.4;
    await run('ffmpeg', [
      '-y', '-v', 'error', '-ss', at.toFixed(2), '-i', videoPath, '-frames:v', '1', framePath
    ], { windowsHide: true });

    // A vertical video keeps its whole frame, over a blurred copy that fills the sides
    const frame = await sharp(framePath).resize(WIDTH, HEIGHT, { fit: 'contain', background: '#0000' }).png().toBuffer();
    await sharp(framePath)
      .resize(WIDTH, HEIGHT, { fit: 'cover' })
      .blur(24)
      .composite([{ input: frame }, { input: titleOverlay(title) }])
      .jpeg({ quality: 88 })
      .toFile(outputPath);
  } finally {
    await fs.rm(framePath, { force: true });
  }
  const { size } = await fs.stat(outputPath);
  return { path: outputPath, dimensions: { width: WIDTH, height: HEIGHT }, fileSize: size };
}

module.exports = { thumbnailFromVideo, titleOverlay, wrapTitle, videoSeconds };
