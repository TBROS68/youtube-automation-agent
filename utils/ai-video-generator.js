const OpenAI = require('openai');
const Replicate = require('replicate');
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const { Logger } = require('./logger');

const execFileAsync = promisify(execFile);

const VIDEO_FPS = 30;
const SLIDE_FADE_SECONDS = 0.5;
const MIN_SLIDE_SECONDS = 4;

class AIVideoGenerator {
  constructor(credentials) {
    this.logger = new Logger('AIVideoGenerator');
    
    // Initialize AI services with graceful fallback
    const openaiKey = credentials.openai?.apiKey || process.env.OPENAI_API_KEY;
    const replicateKey = credentials.replicate?.apiKey || process.env.REPLICATE_API_KEY;
    
    if (openaiKey) {
      this.openai = new OpenAI({ apiKey: openaiKey });
      this.logger.info('OpenAI service initialized');
    } else {
      this.logger.warn('OpenAI API key not found - AI features will be simulated');
    }
    
    if (replicateKey) {
      this.replicate = new Replicate({ auth: replicateKey });
      this.logger.info('Replicate service initialized');
    } else {
      this.logger.warn('Replicate API key not found - advanced video generation unavailable');
    }
    
    // ElevenLabs configuration
    this.elevenLabsApiKey = credentials.elevenLabs?.apiKey || process.env.ELEVENLABS_API_KEY;
    this.elevenLabsVoiceId = credentials.elevenLabs?.voiceId || process.env.ELEVENLABS_VOICE_ID;
    
    // Azure Speech configuration
    this.azureSpeechKey = credentials.azure?.speechKey || process.env.AZURE_SPEECH_KEY;
    this.azureSpeechRegion = credentials.azure?.speechRegion || process.env.AZURE_SPEECH_REGION;
  }

  async generateTTSAudio(text, outputPath) {
    this.logger.info('Generating TTS audio...');
    
    try {
      // Try ElevenLabs first (higher quality)
      if (this.elevenLabsApiKey && this.elevenLabsVoiceId) {
        return await this.generateElevenLabsTTS(text, outputPath);
      }
      
      // Fallback to OpenAI TTS
      if (this.openai) {
        return await this.generateOpenAITTS(text, outputPath);
      }
      
      // Final fallback to simulation
      return await this.simulateTTSGeneration(text, outputPath);
    } catch (error) {
      this.logger.error('TTS generation failed:', error);
      throw error;
    }
  }

  async generateElevenLabsTTS(text, outputPath) {
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${this.elevenLabsVoiceId}`;
    
    const data = {
      text: text,
      model_id: "eleven_monolingual_v1",
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.8,
        style: 0.0,
        use_speaker_boost: true
      }
    };

    const response = await axios({
      method: 'POST',
      url: url,
      data: data,
      headers: {
        'Accept': 'audio/mpeg',
        'Content-Type': 'application/json',
        'xi-api-key': this.elevenLabsApiKey
      },
      responseType: 'stream'
    });

    const writer = require('fs').createWriteStream(outputPath);
    response.data.pipe(writer);

    return new Promise((resolve, reject) => {
      writer.on('finish', () => {
        this.logger.info('ElevenLabs TTS generation complete');
        resolve(outputPath);
      });
      writer.on('error', reject);
    });
  }

  async generateOpenAITTS(text, outputPath) {
    const response = await this.openai.audio.speech.create({
      model: "tts-1-hd",
      voice: "nova",
      input: text,
      speed: 1.0
    });

    const buffer = Buffer.from(await response.arrayBuffer());
    await fs.writeFile(outputPath, buffer);
    
    this.logger.info('OpenAI TTS generation complete');
    return outputPath;
  }

  async generateVisualAssets(prompt, style = "ethereal", count = 1) {
    this.logger.info(`Generating ${count} visual assets with style: ${style}`);
    
    try {
      if (!this.openai) {
        return await this.simulateVisualAssets(prompt, style, count);
      }

      const enhancedPrompt = this.enhanceVisualPrompt(prompt, style);
      
      // Use DALL-E 3 for high-quality images
      const response = await this.openai.images.generate({
        model: "dall-e-3",
        prompt: enhancedPrompt,
        n: count,
        size: "1792x1024", // 16:9 aspect ratio for video
        quality: "hd",
        style: "natural"
      });

      const imageUrls = response.data.map(img => img.url);
      const localPaths = [];

      // Download images locally
      for (let i = 0; i < imageUrls.length; i++) {
        const imagePath = path.join(__dirname, '..', 'data', 'assets', `visual_${Date.now()}_${i}.png`);
        await this.downloadImage(imageUrls[i], imagePath);
        localPaths.push(imagePath);
      }

      this.logger.info(`Generated ${localPaths.length} visual assets`);
      return localPaths;
    } catch (error) {
      this.logger.error('Visual asset generation failed:', error);
      return await this.simulateVisualAssets(prompt, style, count);
    }
  }

  enhanceVisualPrompt(prompt, style) {
    const styleEnhancements = {
      ethereal: "ethereal, dreamy, mystical, soft lighting, floating particles, cosmic background",
      modern: "modern, clean, minimalist, professional, sleek design, contemporary",
      animated: "animated style, cartoon, vibrant colors, expressive, dynamic",
      cinematic: "cinematic lighting, dramatic, movie poster style, high contrast",
      abstract: "abstract art, geometric shapes, gradient colors, artistic composition"
    };

    const enhancement = styleEnhancements[style] || styleEnhancements.ethereal;
    return `${prompt}, ${enhancement}, high quality, 16:9 aspect ratio, digital art`;
  }

  async downloadImage(url, outputPath) {
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'stream'
    });

    const writer = require('fs').createWriteStream(outputPath);
    response.data.pipe(writer);

    return new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
    });
  }

  async generateVideo(script, visualAssets, audioPath, outputPath) {
    this.logger.info('Generating video from assets...');
    
    try {
      // Try Replicate for video generation first
      if (this.replicate && this.replicate.auth) {
        return await this.generateReplicateVideo(script, visualAssets, audioPath, outputPath);
      }
      
      // Fallback to simple slideshow with Playwright
      return await this.generateSlideshowVideo(script, visualAssets, audioPath, outputPath);
    } catch (error) {
      this.logger.error('Video generation failed:', error);
      return await this.simulateVideoGeneration(script, visualAssets, audioPath, outputPath);
    }
  }

  async generateReplicateVideo(script, visualAssets, audioPath, outputPath) {
    // Use Stable Video Diffusion or similar model
    const output = await this.replicate.run(
      "stability-ai/stable-video-diffusion:3f0457e4619daac51203dedb1a4f46e66251bb3bfb18edd25d728dda8aa28ab7",
      {
        input: {
          cond_aug: 0.02,
          decoding_t: 7,
          input_image: visualAssets[0], // Use first image as base
          video_length: "14_frames_with_svd",
          sizing_strategy: "maintain_aspect_ratio",
          motion_bucket_id: 127,
          fps_id: 6
        }
      }
    );

    // Download the generated video
    if (output && output.length > 0) {
      await this.downloadVideo(output[0], outputPath);
      
      // Add audio track
      await this.addAudioToVideo(outputPath, audioPath, outputPath);
    }

    return outputPath;
  }

  async generateSlideshowVideo(script, visualAssets, audioPath, outputPath) {
    this.logger.info('Creating slideshow video...');

    // The narration sets the pace, so check it is usable before rendering anything
    const audioDuration = await this.getMediaDuration(audioPath);
    const slideDurations = this.calculateSlideDurations(script, audioDuration);

    const workDir = await fs.mkdtemp(path.join(path.dirname(outputPath), 'slides_'));

    try {
      const slidePaths = await this.renderSlides(script, visualAssets, workDir);
      const videoPath = path.join(workDir, 'visual.mp4');
      await this.encodeSlides(slidePaths, slideDurations, videoPath);
      await this.addAudioToVideo(videoPath, audioPath, outputPath);
    } finally {
      await this.cleanupDirectory(workDir);
    }

    return outputPath;
  }

  // Take one still per slide; encodeSlides() holds each still for its duration
  async renderSlides(script, visualAssets, outputDir) {
    const { chromium } = require('playwright');
    const imageSources = await this.loadImageSources(visualAssets);
    const browser = await chromium.launch();

    try {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      await page.setContent(this.createSlideshowHTML(script, imageSources));

      const failedImages = await page.evaluate(() => window.prepareImages());
      if (failedImages > 0) {
        this.logger.warn(`${failedImages} slide image(s) could not be displayed`);
      }

      const slideCount = await page.evaluate(() => window.slideCount);
      const slidePaths = [];

      for (let i = 0; i < slideCount; i++) {
        await page.evaluate(index => window.showSlide(index), i);
        const slidePath = path.join(outputDir, `slide_${String(i).padStart(3, '0')}.png`);
        await page.screenshot({ path: slidePath });
        slidePaths.push(slidePath);
      }

      return slidePaths;
    } finally {
      await browser.close();
    }
  }

  // The slideshow page has no file access, so local images are embedded as data URLs.
  // Unreadable assets become null, which keeps the remaining images on their own slides.
  async loadImageSources(visualAssets) {
    return Promise.all(visualAssets.map(async asset => {
      if (/^(https?|data):/.test(asset)) return asset;

      try {
        const image = await fs.readFile(asset);
        // Browsers detect the real raster format from the bytes
        return `data:image/png;base64,${image.toString('base64')}`;
      } catch (error) {
        this.logger.warn(`Could not read slide image ${asset}: ${error.message}`);
        return null;
      }
    }));
  }

  async encodeSlides(slidePaths, slideDurations, videoPath) {
    const last = slidePaths.length - 1;
    const inputs = slidePaths.flatMap(slidePath => ['-framerate', String(VIDEO_FPS), '-i', slidePath]);

    // Every slide but the last is held a little longer to cover the fade into the next one
    const filters = slidePaths.map((_, i) => {
      const hold = slideDurations[i] + (i < last ? SLIDE_FADE_SECONDS : 0);
      return `[${i}:v]format=yuv420p,tpad=stop_mode=clone:stop_duration=${hold.toFixed(3)},trim=duration=${hold.toFixed(3)}[s${i}]`;
    });

    let output = 's0';
    let offset = 0;
    for (let i = 1; i <= last; i++) {
      offset += slideDurations[i - 1];
      filters.push(`[${output}][s${i}]xfade=transition=fade:duration=${SLIDE_FADE_SECONDS}:offset=${offset.toFixed(3)}[v${i}]`);
      output = `v${i}`;
    }

    await execFileAsync('ffmpeg', [
      '-y', '-loglevel', 'error',
      ...inputs,
      '-filter_complex', filters.join(';'),
      '-map', `[${output}]`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', String(VIDEO_FPS),
      videoPath
    ]);
  }

  async getMediaDuration(mediaPath) {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mediaPath
    ]);
    const duration = parseFloat(stdout);
    if (!(duration > 0)) {
      throw new Error(`Could not read the duration of ${mediaPath}`);
    }
    return duration;
  }

  createSlideshowHTML(script, visualAssets) {
    return `
<!DOCTYPE html>
<html>
<head>
    <style>
        body {
            margin: 0;
            padding: 0;
            width: 1920px;
            height: 1080px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            font-family: 'Arial', sans-serif;
            overflow: hidden;
        }
        
        .slide {
            position: absolute;
            width: 100%;
            height: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            opacity: 0;
        }
        
        .slide.active {
            opacity: 1;
        }
        
        .content {
            text-align: center;
            color: white;
            max-width: 80%;
        }
        
        h1 {
            font-size: 72px;
            margin-bottom: 30px;
            text-shadow: 2px 2px 4px rgba(0,0,0,0.5);
        }
        
        h2 {
            font-size: 48px;
            margin-bottom: 20px;
            text-shadow: 2px 2px 4px rgba(0,0,0,0.5);
        }
        
        p {
            font-size: 36px;
            line-height: 1.4;
            text-shadow: 1px 1px 2px rgba(0,0,0,0.5);
        }
        
        .background-image {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            object-fit: cover;
            opacity: 0.3;
            z-index: -1;
        }
        
        .particles {
            position: absolute;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            overflow: hidden;
            z-index: -1;
        }
        
        .particle {
            position: absolute;
            background: rgba(255,255,255,0.8);
            border-radius: 50%;
        }
    </style>
</head>
<body>
    <div class="particles"></div>
    
    <!-- Title Slide -->
    <div class="slide active">
        ${visualAssets[0] ? `<img class="background-image" src="${visualAssets[0]}" />` : ''}
        <div class="content">
            <h1>${this.escapeHtml(script.title)}</h1>
            <p>Ethereal Dreamscript</p>
        </div>
    </div>
    
    ${this.generateContentSlides(script, visualAssets).join('')}
    
    <!-- Subscribe Slide -->
    <div class="slide">
        <div class="content">
            <h2>✨ Subscribe for More Stories ✨</h2>
            <p>New content daily at 2:00 PM</p>
        </div>
    </div>
    
    <script>
        // Create floating particles
        function createParticles() {
            const container = document.querySelector('.particles');
            for (let i = 0; i < 20; i++) {
                const particle = document.createElement('div');
                particle.className = 'particle';
                particle.style.left = Math.random() * 100 + '%';
                particle.style.top = Math.random() * 100 + '%';
                particle.style.width = (Math.random() * 4 + 2) + 'px';
                particle.style.height = particle.style.width;
                container.appendChild(particle);
            }
        }
        
        const slides = document.querySelectorAll('.slide');
        window.slideCount = slides.length;
        
        window.showSlide = index => {
            slides.forEach((slide, i) => slide.classList.toggle('active', i === index));
        };
        
        // Wait for every image to decode, and drop any that can't be shown
        window.prepareImages = async () => {
            const results = await Promise.all([...document.images].map(image =>
                image.decode().then(() => true, () => {
                    image.remove();
                    return false;
                })
            ));
            return results.filter(loaded => !loaded).length;
        };
        
        createParticles();
    </script>
</body>
</html>`;
  }

  generateContentSlides(script, visualAssets) {
    const slides = [];
    
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach((section, index) => {
        const assetIndex = Math.min(index + 1, visualAssets.length - 1);
        
        slides.push(`
        <div class="slide">
            ${visualAssets[assetIndex] ? `<img class="background-image" src="${visualAssets[assetIndex]}" />` : ''}
            <div class="content">
                <h2>${this.escapeHtml(section.title)}</h2>
                ${this.formatSectionContent(section)}
            </div>
        </div>`);
      });
    }
    
    return slides;
  }

  formatSectionContent(section) {
    if (section.items && Array.isArray(section.items)) {
      return section.items.slice(0, 3).map(item => 
        `<p>${this.escapeHtml(`${item.number}. ${item.title}`)}</p>`
      ).join('');
    }
    
    if (section.steps && Array.isArray(section.steps)) {
      return section.steps.slice(0, 3).map(step => 
        `<p>${this.escapeHtml(step.title)}</p>`
      ).join('');
    }
    
    if (typeof section.content === 'string') {
      const text = section.content.length > 200 ? `${section.content.slice(0, 200)}...` : section.content;
      return `<p>${this.escapeHtml(text)}</p>`;
    }
    
    const lines = this.getSectionLines(section);
    if (lines.length > 0) {
      return lines.slice(0, 6).map(line => `<p>${this.escapeHtml(line)}</p>`).join('');
    }
    
    return '<p>Content coming soon...</p>';
  }

  // Script sections list their text under "content" or "points".
  // Lines starting with "[" are production cues and are not narrated.
  getSectionLines(section) {
    const lines = Array.isArray(section.content) ? section.content : section.points;
    return (Array.isArray(lines) ? lines : [])
      .filter(line => typeof line === 'string' && !line.startsWith('['));
  }

  escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // Approximate narrated words per slide: title, each section, then the closing slide
  getSlideWordCounts(script) {
    const countWords = parts => parts.filter(Boolean).join(' ').split(/\s+/).filter(Boolean).length;
    const { hook, introduction = {}, mainContent, conclusion = {}, callToAction = {} } = script;

    const sections = (mainContent?.sections || []).map(section => countWords([
      section.title,
      typeof section.content === 'string' ? section.content : '',
      ...this.getSectionLines(section),
      ...(section.items || []).flatMap(item => [item.title, item.description]),
      ...(section.steps || []).flatMap(step => [step.title, step.description, step.tip])
    ]));

    return [
      countWords([
        hook?.text, introduction.greeting, introduction.topicIntro,
        introduction.valueProposition, introduction.credibility
      ]),
      ...sections,
      countWords([
        ...(conclusion.recap || []), conclusion.finalThought,
        callToAction.subscribe, callToAction.like, callToAction.comment
      ])
    ];
  }

  // Share the narration time between slides by word count, so slides roughly follow the
  // voice. No slide is shorter than MIN_SLIDE_SECONDS, even if that outlasts the audio.
  calculateSlideDurations(script, audioDuration) {
    const words = this.getSlideWordCounts(script);
    const durations = words.map(() => MIN_SLIDE_SECONDS);
    let flexible = words.map((_, i) => i);
    let remaining = audioDuration;

    while (flexible.length > 0) {
      const totalWords = flexible.reduce((sum, i) => sum + words[i], 0);
      const share = i => (totalWords > 0 ? remaining * words[i] / totalWords : 0);
      const tooShort = flexible.filter(i => share(i) < MIN_SLIDE_SECONDS);

      if (tooShort.length === 0) {
        flexible.forEach(i => { durations[i] = share(i); });
        break;
      }

      remaining -= tooShort.length * MIN_SLIDE_SECONDS;
      flexible = flexible.filter(i => !tooShort.includes(i));
    }

    return durations;
  }

  async addAudioToVideo(videoPath, audioPath, outputPath) {
    // Pad the audio with silence so a short narration doesn't cut off the last slides
    await execFileAsync('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-i', videoPath, '-i', audioPath,
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad', '-shortest',
      outputPath
    ]);
    this.logger.info('Audio added to video successfully');
  }

  async downloadVideo(url, outputPath) {
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'stream'
    });

    const writer = require('fs').createWriteStream(outputPath);
    response.data.pipe(writer);

    return new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
    });
  }

  async cleanupDirectory(dirPath) {
    try {
      const files = await fs.readdir(dirPath);
      for (const file of files) {
        await fs.unlink(path.join(dirPath, file));
      }
      await fs.rmdir(dirPath);
    } catch (error) {
      this.logger.warn('Cleanup failed:', error.message);
    }
  }

  async generateThumbnail(script, style = "ethereal") {
    this.logger.info('Generating custom thumbnail...');
    
    try {
      if (!this.openai) {
        return await this.simulateThumbnailGeneration(script, style);
      }

      const prompt = `YouTube thumbnail for "${script.title}", ${style} style, eye-catching, high contrast text, professional design, clickable, engaging`;
      
      const response = await this.openai.images.generate({
        model: "dall-e-3",
        prompt: prompt,
        n: 1,
        size: "1792x1024",
        quality: "hd"
      });

      const thumbnailPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail_${Date.now()}.png`);
      await fs.mkdir(path.dirname(thumbnailPath), { recursive: true });
      
      await this.downloadImage(response.data[0].url, thumbnailPath);
      
      return {
        path: thumbnailPath,
        url: response.data[0].url,
        dimensions: { width: 1792, height: 1024 },
        fileSize: await this.getFileSize(thumbnailPath)
      };
    } catch (error) {
      this.logger.error('Thumbnail generation failed:', error);
      return await this.simulateThumbnailGeneration(script, style);
    }
  }

  async getFileSize(filePath) {
    const stats = await fs.stat(filePath);
    return stats.size;
  }

  // Simulation methods for when APIs are not available
  async simulateTTSGeneration(text, outputPath) {
    this.logger.info('Simulating TTS generation...');
    
    const infoPath = outputPath + '.info';
    await fs.writeFile(infoPath, JSON.stringify({
      message: 'AI TTS audio would be generated here',
      text: text.substring(0, 100) + '...',
      timestamp: new Date().toISOString()
    }, null, 2));
    
    return infoPath;
  }

  async simulateVisualAssets(prompt, style, count) {
    this.logger.info(`Simulating ${count} visual assets...`);
    
    const paths = [];
    for (let i = 0; i < count; i++) {
      const assetPath = path.join(__dirname, '..', 'data', 'assets', `visual_sim_${Date.now()}_${i}.info`);
      
      await fs.writeFile(assetPath, JSON.stringify({
        message: 'AI visual asset would be generated here',
        prompt: prompt,
        style: style,
        timestamp: new Date().toISOString()
      }, null, 2));
      
      paths.push(assetPath);
    }
    
    return paths;
  }

  async simulateVideoGeneration(script, visualAssets, audioPath, outputPath) {
    this.logger.info('Simulating video generation...');
    
    const infoPath = outputPath + '.info';
    await fs.writeFile(infoPath, JSON.stringify({
      message: 'AI video would be generated here',
      script: script.title,
      visualAssets: visualAssets.length,
      audioPath: audioPath,
      timestamp: new Date().toISOString()
    }, null, 2));
    
    return infoPath;
  }

  async simulateThumbnailGeneration(script, style) {
    this.logger.info('Simulating thumbnail generation...');
    
    const thumbnailPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail_sim_${Date.now()}.info`);
    await fs.mkdir(path.dirname(thumbnailPath), { recursive: true });
    
    await fs.writeFile(thumbnailPath, JSON.stringify({
      message: 'AI thumbnail would be generated here',
      title: script.title,
      style: style,
      timestamp: new Date().toISOString()
    }, null, 2));
    
    return {
      path: thumbnailPath,
      dimensions: { width: 1792, height: 1024 },
      fileSize: 1024,
      simulated: true
    };
  }
}

module.exports = { AIVideoGenerator };