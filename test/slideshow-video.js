// Renders a slideshow offline from generated images and a tone, then checks its frames.
// Usage: npm run test:video [-- output.mp4]   (needs ffmpeg and Playwright's Chromium)
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AIVideoGenerator } = require('../utils/ai-video-generator');

const AUDIO_SECONDS = 30;
const COLORS = ['red', 'lime', 'blue'];

const script = {
  title: 'Three Habits for <Better> Mornings & Days',
  hook: { text: 'Most people lose the first hour of the day without noticing.' },
  introduction: { greeting: 'Welcome back!', topicIntro: 'Today we fix your morning.' },
  mainContent: {
    sections: [
      {
        title: 'The Challenge',
        content: ['Mornings feel rushed.', '[Show a clock]', 'The phone comes first.', 'Breakfast gets skipped.']
      },
      {
        title: 'The Solution',
        steps: [
          { title: 'Step 1: Wake at the same time', description: 'A steady wake time does most of the work.' },
          { title: 'Step 2: Drink a glass of water', description: 'Do it before coffee.' },
          { title: 'Step 3: Plan one priority', description: 'Write down the one thing that matters.' }
        ]
      }
    ]
  },
  conclusion: { finalThought: 'Start with one habit tomorrow.' }
};

function ffmpeg(...args) {
  return execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28 });
}

// Small RGB copy of the frame at a given time
function readFrame(video, seconds) {
  return ffmpeg('-ss', seconds.toFixed(3), '-i', video, '-frames:v', '1',
    '-vf', 'scale=192:108', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
}

function meanDifference(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
  return total / a.length;
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slideshow-'));
  const video = path.resolve(process.argv[2] || path.join(tempDir, 'sample.mp4'));

  try {
    // One solid color per slide, so each image can be recognized in the frames
    const images = COLORS.map((color, i) => {
      const image = path.join(tempDir, `image_${i}.png`);
      ffmpeg('-f', 'lavfi', '-i', `color=${color}:size=1792x1024`, '-frames:v', '1', image);
      return image;
    });
    const audio = path.join(tempDir, 'narration.mp3');
    ffmpeg('-f', 'lavfi', '-i', `sine=frequency=220:duration=${AUDIO_SECONDS}`, '-af', 'volume=0.1', audio);

    const generator = new AIVideoGenerator({});
    await generator.generateSlideshowVideo(script, images, audio, video);

    const durations = generator.calculateSlideDurations(script, await generator.getMediaDuration(audio));
    const total = durations.reduce((sum, seconds) => sum + seconds, 0);
    const actual = await generator.getMediaDuration(video);
    assert(Math.abs(actual - total) < 0.2, `video is ${actual}s, expected ${total}s`);

    let start = 0;
    let previous = null;
    durations.forEach((seconds, slide) => {
      assert(seconds >= 4, `slide ${slide} lasts only ${seconds}s`);

      // Skip the fade in, then the slide must not change until the next one starts
      const first = readFrame(video, start + 0.6);
      for (const time of [start + seconds / 2, start + seconds - 0.1]) {
        const change = meanDifference(first, readFrame(video, time));
        assert(change < 1.5, `slide ${slide} changes while on screen (${change.toFixed(2)})`);
      }

      if (previous) {
        assert(meanDifference(first, previous) > 1.5, `slide ${slide} looks the same as the one before`);
      }

      // The image tints the corner towards its own color; the last slide has no image
      if (slide < COLORS.length) {
        const corner = [...first.subarray(0, 3)];
        const plain = [102, 126, 234]; // top left of the page's background gradient
        const shift = corner.map((value, channel) => value - plain[channel]);
        assert.strictEqual(shift.indexOf(Math.max(...shift)), slide, `image ${slide} is not visible (${corner})`);
      }

      // White text appears at full size in the middle; the decorative dots are too small to count
      const middle = ffmpeg('-ss', (start + seconds / 2).toFixed(3), '-i', video, '-frames:v', '1',
        '-vf', 'crop=1600:600', '-f', 'rawvideo', '-pix_fmt', 'gray', '-');
      const brightPixels = middle.filter(value => value > 230).length;
      assert(brightPixels > 2000, `slide ${slide} has no readable text (${brightPixels} bright pixels)`);

      console.log(`Slide ${slide + 1}: ${seconds.toFixed(1)}s, steady, text visible`);
      previous = first;
      start += seconds;
    });

    console.log(`Slideshow video OK (${actual.toFixed(1)}s)`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
