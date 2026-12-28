const path = require('path');
const fs = require('fs').promises;
const { Logger } = require('../utils/logger');
const { AIVideoGenerator } = require('../utils/ai-video-generator');
const { studioJobFromScript, narrationPlan, fitNarration, chooseTemplate, captionsFromNarration } = require('../utils/studio-content');
const { thumbnailFromVideo, videoSeconds } = require('../utils/title-thumbnail');
const { normalizeLanguage } = require('../utils/language');

const RENDERERS = ['auto', 'studio', 'slideshow'];

class ProductionManagementAgent {
  constructor(db, credentials, studio = null) {
    this.db = db;
    this.credentials = credentials;
    this.studio = studio;
    this.logger = new Logger('ProductionManagement');
    this.pipeline = [];
    this.assets = new Map();
    this.aiVideoGenerator = new AIVideoGenerator(credentials);
  }

  async initialize() {
    this.logger.info('Initializing Production Management Agent...');
    await this.setupDirectories();
    await this.loadPipeline();
    return true;
  }

  async setupDirectories() {
    const dirs = [
      'data/production',
      'data/assets',
      'data/videos',
      'data/audio',
      'data/scripts',
      'temp/processing'
    ];

    for (const dir of dirs) {
      await fs.mkdir(path.join(__dirname, '..', dir), { recursive: true });
    }
  }

  async loadPipeline() {
    try {
      const pipeline = await this.db.getProductionPipeline();
      this.pipeline = pipeline || [];
    } catch (error) {
      this.logger.warn('No existing pipeline found, starting fresh');
    }
  }

  /**
   * contentData.renderer: "studio" (LumReels only), "slideshow" (images and narration only)
   * or "auto", which tries LumReels first. onProgress receives a short status text.
   */
  async processContent(contentData, onProgress = () => {}) {
    try {
      this.logger.info('Processing content for production...');
      
      const { strategy, script, thumbnail, seo } = contentData;
      
      // Create production entry
      const productionId = this.generateProductionId();
      
      const productionData = {
        id: productionId,
        strategy,
        script,
        thumbnail,
        seo,
        status: 'processing',
        assets: {
          title: script.title,
          seo,
          script: await this.processScript(script),
          thumbnail: null, // Will be generated later
          audio: null, // Will be generated later
          video: null, // Will be generated later
          captions: null // Will be generated later
        },
        timeline: {
          created: new Date().toISOString(),
          scriptReady: new Date().toISOString(),
          thumbnailReady: null,
          audioGenerated: null,
          videoGenerated: null,
          captionsGenerated: null,
          readyForUpload: null
        },
        scheduledPublishTime: this.calculatePublishTime(strategy),
        priority: this.calculatePriority(strategy),
        estimatedDuration: script.duration,
        createdAt: new Date().toISOString()
      };
      
      // Add to pipeline
      this.pipeline.push(productionData);
      
      // Save to database
      await this.db.saveProductionData(productionData);
      
      const renderer = this.getRenderer(contentData.renderer);
      let rendered = false;
      if (renderer !== 'slideshow') {
        rendered = await this.renderInStudio(productionData, contentData.templateId, renderer === 'studio', onProgress);
      }
      if (!rendered) {
        onProgress('slideshow');
        await this.renderSlideshow(productionData, thumbnail);
      }
      
      // Mark as ready
      productionData.status = 'ready';
      productionData.timeline.readyForUpload = new Date().toISOString();
      
      await this.db.updateProductionData(productionData);
      
      this.logger.info(`Content processing complete: ${productionId}`);
      return productionData;
    } catch (error) {
      this.logger.error('Failed to process content:', error);
      throw error;
    }
  }

  getRenderer(requested) {
    const renderer = requested || (process.env.VIDEO_RENDERER || 'auto').trim().toLowerCase();
    if (!RENDERERS.includes(renderer)) {
      throw new Error(`Unknown video renderer "${renderer}". Use one of: ${RENDERERS.join(', ')}`);
    }
    return renderer;
  }

  // Returns false when LumReels could not make the video and a slideshow may be tried instead
  async renderInStudio(productionData, templateId, required, onProgress) {
    try {
      if (!this.studio) throw new Error('LumReels is not running');
      if (!await this.studio.sceneEngine()) {
        throw new Error('LumReels has no AI set up. Open the video studio and choose "Kiểm tra máy"');
      }

      const { script, strategy } = productionData;
      const template = templateId || chooseTemplate(await this.studio.listTemplates(), strategy.topic).id;
      const voice = await this.studio.hasVoice(normalizeLanguage(script.language));
      const job = await this.studio.makeVideo(
        studioJobFromScript(script, { templateId: template, channelName: strategy.channelName, voice }),
        update => onProgress(update.status)
      );

      const { assets, timeline } = productionData;
      assets.studioJob = { ref: `job/${job.id}`, templateId: template };
      const narration = await this.narrate(job, script, voice, onProgress).catch(error => {
        this.logger.warn(`The video has no spoken narration: ${error.message}`);
        assets.narrationError = error.message;
        return [];
      });
      assets.finalVideo = await this.saveStudioVideo(productionData.id, job.links.mp4);
      assets.thumbnail = await this.makeVideoThumbnail(productionData.id, assets.finalVideo.path, script.title);
      timeline.videoGenerated = timeline.thumbnailReady = new Date().toISOString();

      if (narration.length) {
        timeline.audioGenerated = new Date().toISOString();
        await this.saveCaptions(
          productionData, captionsFromNarration(narration, assets.finalVideo.durationSeconds)
        );
      }
      return true;
    } catch (error) {
      if (required) throw error;
      this.logger.warn(`LumReels did not make the video, trying a slideshow: ${error.message}`);
      productionData.assets.studioError = error.message;
      return false;
    }
  }

  // The lines spoken in the video, adding them when LumReels has not
  async narrate(job, script, hasVoice, onProgress) {
    if (!hasVoice) throw new Error('No voice is installed. Run: pip install vieneu edge-tts');
    const present = await this.studio.narrationOf(job);
    if (present.length) return present;

    const lines = fitNarration(narrationPlan(script), job.output.duration);
    if (!lines) throw new Error('The video came out too short for the script');
    onProgress('narrating');
    await this.studio.addNarration(job, lines);
    return lines;
  }

  async saveStudioVideo(productionId, route) {
    const videoPath = path.join(__dirname, '..', 'data', 'videos', `${productionId}_final.mp4`);
    await this.studio.download(route, videoPath);
    const { size } = await fs.stat(videoPath);
    return {
      path: videoPath,
      fileSize: size,
      durationSeconds: await videoSeconds(videoPath),
      generatedWith: 'LumReels',
      format: 'mp4'
    };
  }

  async makeVideoThumbnail(productionId, videoPath, title) {
    try {
      const thumbnailPath = path.join(__dirname, '..', 'data', 'assets', `${productionId}_thumbnail.jpg`);
      return await thumbnailFromVideo(videoPath, title, thumbnailPath);
    } catch (error) {
      this.logger.warn(`No thumbnail was made, YouTube will pick one: ${error.message}`);
      return null;
    }
  }

  /** Take a video already finished in LumReels (made, edited or cut there) into the channel. */
  async importFromStudio({ ref, title, description, language }, seoOptimizer) {
    const video = (await this.studio.listVideos()).find(item => item.ref === ref);
    if (!video) throw Object.assign(new Error('That video is not in the studio any more'), { status: 404 });

    // A video this app ordered has the order as its caption, so its earlier description is used
    const earlier = (await this.db.getRecentProductions(200))
      .find(item => item.assets.studioJob?.ref === ref && item.assets.seo);
    if (earlier) description = description || earlier.assets.seo.description;

    const id = this.generateProductionId();
    const name = (title || video.title || '').trim() || ref;
    const finalVideo = await this.saveStudioVideo(id, video.mp4);
    const thumbnail = await this.makeVideoThumbnail(id, finalVideo.path, name);

    const topic = name.slice(0, 100);
    const seo = await seoOptimizer.optimize(
      { title: name, fullScript: description || video.caption || name, introduction: { valueProposition: video.caption || name } },
      { topic, keywords: topic.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [], contentType: 'Imported', language }
    );
    if (description) seo.description = description.slice(0, 4900).replace(/[<>]/g, '');

    const now = new Date().toISOString();
    const production = {
      id,
      script: { title: name },
      seo,
      status: 'ready',
      assets: { title: name, seo, finalVideo, thumbnail, captions: null, studioJob: { ref } },
      timeline: { created: now, readyForUpload: now },
      scheduledPublishTime: this.calculatePublishTime({}),
      priority: 50,
      estimatedDuration: `${Math.round(finalVideo.durationSeconds)}s`
    };
    this.pipeline.push(production);
    await this.db.saveProductionData(production);
    this.logger.info(`Imported ${ref} as ${id}`);
    return production;
  }

  async renderSlideshow(productionData, thumbnail) {
    productionData.assets.thumbnail = await this.processThumbnail(thumbnail);
    productionData.timeline.thumbnailReady = new Date().toISOString();
    await this.generateVideoContent(productionData);
    await this.generateAudioNarration(productionData);
    await this.generateCaptions(productionData);
    await this.assembleVideo(productionData);
  }

  generateProductionId() {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 15);
    const extra = Math.random().toString(36).substring(2, 15);
    return `prod_${timestamp}_${random}_${extra}`;
  }

  async processScript(script) {
    const scriptPath = path.join(__dirname, '..', 'data', 'scripts', `${Date.now()}_script.json`);
    
    // Create formatted script for TTS
    const ttsScript = this.formatScriptForTTS(script);
    
    // Save script files
    await fs.writeFile(scriptPath, JSON.stringify(script, null, 2));
    await fs.writeFile(
      scriptPath.replace('.json', '_tts.txt'), 
      ttsScript
    );
    
    return {
      originalPath: scriptPath,
      ttsPath: scriptPath.replace('.json', '_tts.txt'),
      duration: script.duration,
      sections: script.mainContent.sections.length
    };
  }

  formatScriptForTTS(script) {
    let ttsText = '';
    
    // Add hook
    if (script.hook) {
      ttsText += `${script.hook.text}\n\n`;
    }
    
    // Add introduction
    if (script.introduction) {
      ttsText += `${script.introduction.greeting}\n`;
      ttsText += `${script.introduction.topicIntro}\n`;
      ttsText += `${script.introduction.valueProposition}\n`;
      ttsText += `${script.introduction.credibility}\n\n`;
    }
    
    // Add main content
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        ttsText += `${section.title}.\n`;
        
        if (Array.isArray(section.content)) {
          section.content.forEach(line => {
            if (typeof line === 'string' && !line.startsWith('[')) {
              ttsText += `${line}\n`;
            }
          });
        } else if (section.steps) {
          section.steps.forEach(step => {
            ttsText += `${step.title}. ${step.description}\n`;
            ttsText += `${step.tip}\n`;
          });
        } else if (section.items) {
          section.items.forEach(item => {
            ttsText += `Number ${item.number}: ${item.title}. ${item.description}\n`;
          });
        } else if (typeof section.content === 'string') {
          ttsText += `${section.content}\n`;
        }
        
        ttsText += '\n';
      });
    }
    
    // Add conclusion
    if (script.conclusion) {
      script.conclusion.recap.forEach(line => {
        if (typeof line === 'string') {
          ttsText += `${line}\n`;
        }
      });
      ttsText += `\n${script.conclusion.finalThought}\n\n`;
    }
    
    // Add CTA
    if (script.callToAction) {
      ttsText += `${script.callToAction.subscribe}\n`;
      ttsText += `${script.callToAction.like}\n`;
      ttsText += `${script.callToAction.comment}\n`;
    }
    
    return ttsText;
  }

  async processThumbnail(thumbnail) {
    try {
      // Try to generate AI thumbnail first
      const script = thumbnail.script || { title: 'Ethereal Dreamscript Video' };
      const aiThumbnail = await this.aiVideoGenerator.generateThumbnail(script, 'ethereal');
      
      if (!aiThumbnail.simulated) {
        return {
          path: aiThumbnail.path,
          originalPath: thumbnail.path,
          dimensions: aiThumbnail.dimensions,
          fileSize: aiThumbnail.fileSize,
          generatedWith: 'AI'
        };
      }
      
      this.logger.warn('No AI thumbnail available, using the designed thumbnail instead');
    } catch (error) {
      this.logger.error('AI thumbnail generation failed:', error);
    }
    
    // Fallback to the thumbnail made by the designer agent
    const productionThumbnailPath = path.join(
      __dirname, '..', 'data', 'assets', 
      `thumbnail_${Date.now()}.jpg`
    );
    
    if (thumbnail.path && await fs.access(thumbnail.path).then(() => true).catch(() => false)) {
      const originalBuffer = await fs.readFile(thumbnail.path);
      await fs.writeFile(productionThumbnailPath, originalBuffer);
    } else {
      // Create placeholder
      await fs.writeFile(productionThumbnailPath + '.placeholder', 'Thumbnail placeholder');
    }
    
    return {
      path: productionThumbnailPath,
      originalPath: thumbnail.path,
      dimensions: thumbnail.dimensions || { width: 1792, height: 1024 },
      fileSize: thumbnail.fileSize || 0
    };
  }

  calculatePublishTime(strategy) {
    // Use strategy's recommended time or calculate optimal time
    if (strategy.bestPublishTime) {
      return strategy.bestPublishTime;
    }
    
    // Default: next optimal publishing window
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    tomorrow.setHours(14, 0, 0, 0); // 2 PM default
    
    return tomorrow.toISOString();
  }

  calculatePriority(strategy) {
    let priority = 50; // Base priority
    
    // Adjust based on estimated views
    if (strategy.estimatedViews > 100000) priority += 30;
    else if (strategy.estimatedViews > 50000) priority += 20;
    else if (strategy.estimatedViews > 10000) priority += 10;
    
    // Adjust based on trend score
    if (strategy.competitorAnalysis && strategy.competitorAnalysis.length > 0) {
      priority += 10;
    }
    
    // Time sensitivity
    const hoursUntilPublish = (new Date(strategy.bestPublishTime) - new Date()) / (1000 * 60 * 60);
    if (hoursUntilPublish < 24) priority += 20;
    else if (hoursUntilPublish < 48) priority += 10;
    
    return Math.min(100, priority);
  }

  async generateVideoContent(productionData) {
    this.logger.info('Generating AI video content...');
    
    try {
      const { strategy, script } = productionData;
      
      // Generate visual assets using DALL-E
      const visualPrompts = this.createVisualPromptsFromScript(script);
      const visualAssets = [];
      
      for (const prompt of visualPrompts) {
        const assets = await this.aiVideoGenerator.generateVisualAssets(prompt, 'ethereal', 1);
        visualAssets.push(...assets);
      }
      
      productionData.assets.video = {
        visualAssets: visualAssets,
        duration: productionData.estimatedDuration,
        format: 'mp4',
        resolution: '1920x1080',
        fps: 30,
        generatedWith: 'AI'
      };
      
      productionData.timeline.videoGenerated = new Date().toISOString();
      
      return visualAssets;
    } catch (error) {
      this.logger.error('AI video content generation failed:', error);
      // Fallback to placeholder
      return await this.createVideoElements(productionData);
    }
  }

  async createVideoElements(productionData) {
    const { script } = productionData;
    const elements = [];
    
    // Title slide
    elements.push({
      type: 'title_slide',
      content: script.title,
      duration: 3,
      style: 'modern',
      animation: 'fade_in'
    });
    
    // Content sections
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach((section, index) => {
        // Section title
        elements.push({
          type: 'section_title',
          content: section.title,
          duration: 2,
          style: 'minimal',
          animation: 'slide_in'
        });
        
        // Content visuals
        if (section.type === 'list_items' && section.items) {
          section.items.forEach(item => {
            elements.push({
              type: 'list_item',
              content: {
                number: item.number,
                title: item.title,
                description: item.description
              },
              duration: 15,
              style: 'countdown',
              animation: 'zoom_in'
            });
          });
        } else if (section.type === 'solution_steps' && section.steps) {
          section.steps.forEach(step => {
            elements.push({
              type: 'step',
              content: {
                number: step.number,
                title: step.title,
                description: step.description
              },
              duration: 20,
              style: 'tutorial',
              animation: 'step_by_step'
            });
          });
        } else {
          // Generic content slide
          elements.push({
            type: 'content_slide',
            content: section.title,
            duration: section.duration || 30,
            style: 'informative',
            animation: 'fade_transition'
          });
        }
      });
    }
    
    // Conclusion slide
    elements.push({
      type: 'conclusion',
      content: 'Key Takeaways',
      duration: 5,
      style: 'summary',
      animation: 'reveal'
    });
    
    // Subscribe reminder
    elements.push({
      type: 'subscribe_reminder',
      content: 'Subscribe for More!',
      duration: 3,
      style: 'call_to_action',
      animation: 'bounce'
    });
    
    return elements;
  }

  async generateAudioNarration(productionData) {
    this.logger.info('Generating AI audio narration...');
    
    try {
      const { script } = productionData;
      const audioPath = path.join(__dirname, '..', 'data', 'audio', `${productionData.id}_narration.mp3`);
      
      // Read the TTS script
      const ttsText = await fs.readFile(productionData.assets.script.ttsPath, 'utf8');
      
      // Generate audio using AI TTS
      const resultPath = await this.aiVideoGenerator.generateTTSAudio(ttsText, audioPath);
      
      // Without a voice service the generator writes a placeholder file instead of audio
      if (resultPath !== audioPath) {
        this.logger.warn('No narration was generated: OPENAI_API_KEY is not set');
        return await this.simulateAudioGeneration(productionData);
      }
      
      productionData.assets.audio = {
        path: audioPath,
        duration: productionData.estimatedDuration,
        format: 'mp3',
        generatedWith: 'AI',
        quality: 'high'
      };
      
      productionData.timeline.audioGenerated = new Date().toISOString();
      
      return audioPath;
    } catch (error) {
      this.logger.error('AI audio generation failed:', error);
      // Fallback to simulation
      return await this.simulateAudioGeneration(productionData);
    }
  }

  async simulateTTSGeneration(scriptPath, outputPath, config) {
    // This is a simulation - in production, you'd integrate with actual TTS services
    this.logger.info(`Simulating TTS generation: ${config.voice}`);
    
    // Create a placeholder audio file reference
    await fs.writeFile(outputPath + '.info', JSON.stringify({
      message: 'TTS audio would be generated here',
      config,
      timestamp: new Date().toISOString()
    }, null, 2));
  }

  async generateCaptions(productionData) {
    this.logger.info('Generating captions...');
    
    // Generate SRT captions based on script timing
    return this.saveCaptions(productionData, await this.createSRTCaptions(productionData));
  }

  async saveCaptions(productionData, captions) {
    const captionsPath = path.join(__dirname, '..', 'data', 'captions', `${productionData.id}_captions.srt`);
    
    await fs.mkdir(path.dirname(captionsPath), { recursive: true });
    await fs.writeFile(captionsPath, captions);
    
    productionData.assets.captions = {
      path: captionsPath,
      format: 'srt',
      language: normalizeLanguage(productionData.script.language),
      autoGenerated: true
    };
    
    productionData.timeline.captionsGenerated = new Date().toISOString();
    
    return captionsPath;
  }

  async createSRTCaptions(productionData) {
    const { script } = productionData;
    let srt = '';
    let captionIndex = 1;
    let currentTime = 0;
    
    // Helper function to format time for SRT
    const formatSRTTime = (seconds) => {
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const secs = Math.floor(seconds % 60);
      const ms = Math.floor((seconds % 1) * 1000);
      
      return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
    };
    
    // Process script sections for captions
    const processText = (text, startTime, duration) => {
      const words = text.split(' ');
      const wordsPerCaption = 8; // Optimal words per caption
      
      for (let i = 0; i < words.length; i += wordsPerCaption) {
        const captionWords = words.slice(i, i + wordsPerCaption);
        const captionDuration = (duration / Math.ceil(words.length / wordsPerCaption));
        const captionStartTime = startTime + (i / words.length) * duration;
        const captionEndTime = captionStartTime + captionDuration;
        
        srt += `${captionIndex}\n`;
        srt += `${formatSRTTime(captionStartTime)} --> ${formatSRTTime(captionEndTime)}\n`;
        srt += `${captionWords.join(' ')}\n\n`;
        
        captionIndex++;
      }
    };
    
    // Hook
    if (script.hook && script.hook.text) {
      processText(script.hook.text, currentTime, 5);
      currentTime += 5;
    }
    
    // Introduction
    if (script.introduction) {
      const introText = `${script.introduction.greeting} ${script.introduction.topicIntro} ${script.introduction.valueProposition}`;
      processText(introText, currentTime, 15);
      currentTime += 15;
    }
    
    // Main content
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        let sectionText = '';
        
        if (Array.isArray(section.content)) {
          sectionText = section.content.filter(line => 
            typeof line === 'string' && !line.startsWith('[')
          ).join(' ');
        } else if (section.steps) {
          sectionText = section.steps.map(step => 
            `${step.title}. ${step.description}`
          ).join(' ');
        } else if (section.items) {
          sectionText = section.items.map(item => 
            `Number ${item.number}: ${item.title}. ${item.description}`
          ).join(' ');
        } else if (typeof section.content === 'string') {
          sectionText = section.content;
        }
        
        if (sectionText) {
          processText(sectionText, currentTime, section.duration || 60);
          currentTime += section.duration || 60;
        }
      });
    }
    
    // Conclusion
    if (script.conclusion) {
      const conclusionText = script.conclusion.recap.join(' ') + ' ' + script.conclusion.finalThought;
      processText(conclusionText, currentTime, 30);
      currentTime += 30;
    }
    
    return srt;
  }

  async assembleVideo(productionData) {
    this.logger.info('Assembling final AI-generated video...');
    
    if (productionData.assets.audio.simulated) {
      this.logger.warn('No video was rendered because there is no narration; saved a placeholder');
      return await this.simulateVideoAssembly(productionData);
    }
    
    try {
      const finalVideoPath = path.join(__dirname, '..', 'data', 'videos', `${productionData.id}_final.mp4`);
      
      // Use AI Video Generator to create the final video
      const resultPath = await this.aiVideoGenerator.generateVideo(
        productionData.script,
        productionData.assets.video.visualAssets || [],
        productionData.assets.audio.path,
        finalVideoPath
      );
      
      // The generator logs why rendering failed and returns a placeholder path
      if (resultPath !== finalVideoPath) {
        return await this.simulateVideoAssembly(productionData);
      }
      
      // Get file stats
      const stats = await fs.stat(finalVideoPath);
      
      productionData.assets.finalVideo = {
        path: finalVideoPath,
        fileSize: stats.size,
        duration: productionData.estimatedDuration,
        generatedWith: 'AI',
        resolution: '1920x1080',
        format: 'mp4'
      };
      
      this.logger.info('AI video assembly complete');
      return finalVideoPath;
    } catch (error) {
      this.logger.error('AI video assembly failed:', error);
      // Fallback to simulation
      return await this.simulateVideoAssembly(productionData);
    }
  }

  async simulateVideoRendering(instructions) {
    this.logger.info('Simulating video rendering...');
    
    // Create a placeholder that indicates video would be rendered
    await fs.writeFile(instructions.outputPath + '.placeholder', JSON.stringify({
      message: 'Final video would be rendered here',
      instructions,
      timestamp: new Date().toISOString()
    }, null, 2));
  }

  async getPipelineStatus() {
    return this.pipeline.map(item => ({
      id: item.id,
      title: item.script?.title || 'Untitled',
      status: item.status,
      priority: item.priority,
      scheduledPublishTime: item.scheduledPublishTime,
      progress: this.calculateProgress(item)
    }));
  }

  calculateProgress(productionData) {
    const milestones = [
      'scriptReady',
      'thumbnailReady',
      'audioGenerated',
      'videoGenerated',
      'captionsGenerated',
      'readyForUpload'
    ];
    
    const completed = milestones.filter(milestone => 
      productionData.timeline[milestone] !== null
    ).length;
    
    return Math.round((completed / milestones.length) * 100);
  }

  async getNextReadyContent() {
    const ready = this.pipeline
      .filter(item => item.status === 'ready')
      .sort((a, b) => b.priority - a.priority);
    
    return ready[0] || null;
  }

  // Helper method to create visual prompts from script content
  createVisualPromptsFromScript(script) {
    const prompts = [];
    
    // Title prompt
    prompts.push(`${script.title}, ethereal storytelling, mystical background`);
    
    // Content-based prompts
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        if (section.title) {
          prompts.push(`${section.title}, ethereal dreamscape, creative visualization`);
        }
      });
    }
    
    // Ensure we have at least 3 prompts
    while (prompts.length < 3) {
      prompts.push('ethereal dreamscape, mystical storytelling, creative visualization');
    }
    
    return prompts.slice(0, 5); // Limit to 5 for cost control
  }

  // Fallback simulation methods
  async simulateAudioGeneration(productionData) {
    const audioPath = path.join(__dirname, '..', 'data', 'audio', `${productionData.id}_narration.mp3`);
    
    await fs.writeFile(audioPath + '.info', JSON.stringify({
      message: 'AI TTS audio would be generated here',
      timestamp: new Date().toISOString()
    }, null, 2));
    
    productionData.assets.audio = {
      path: audioPath + '.info',
      duration: productionData.estimatedDuration,
      format: 'mp3',
      simulated: true
    };
    
    return audioPath + '.info';
  }

  async simulateVideoAssembly(productionData) {
    const finalVideoPath = path.join(__dirname, '..', 'data', 'videos', `${productionData.id}_final.mp4`);
    
    const assemblyInstructions = {
      message: 'AI video would be assembled here',
      assets: productionData.assets,
      timestamp: new Date().toISOString()
    };
    
    await fs.writeFile(
      finalVideoPath + '.assembly.json',
      JSON.stringify(assemblyInstructions, null, 2)
    );
    
    productionData.assets.finalVideo = {
      path: finalVideoPath + '.assembly.json',
      fileSize: 0,
      duration: productionData.estimatedDuration,
      simulated: true
    };
    
    return finalVideoPath + '.assembly.json';
  }
}

module.exports = { ProductionManagementAgent };