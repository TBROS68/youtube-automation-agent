const { google } = require('googleapis');
const fs = require('fs').promises;
const path = require('path');
const { Logger } = require('../utils/logger');

const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.mpg', '.mpeg'];
const PRIVACY_STATUSES = ['private', 'unlisted', 'public'];

class PublishingSchedulingAgent {
  constructor(db, credentials) {
    this.db = db;
    this.credentials = credentials;
    this.logger = new Logger('PublishingScheduling');
    this.youtube = null;
    this.publishQueue = [];
    this.publishesInProgress = new Set();
  }

  async initialize() {
    this.logger.info('Initializing Publishing & Scheduling Agent...');
    await this.setupYouTubeAPI();
    await this.loadPublishQueue();
    return true;
  }

  async setupYouTubeAPI() {
    if (!this.credentials.isYouTubeConfigured()) {
      this.logger.warn('YouTube is not connected, publishing is off');
      return;
    }

    try {
      const auth = this.credentials.getYouTubeAuth();
      this.youtube = google.youtube({ version: 'v3', auth });
      this.logger.info('YouTube API initialized');
    } catch (error) {
      this.logger.error('Failed to initialize YouTube API:', error);
      throw error;
    }
  }

  async loadPublishQueue() {
    try {
      const queue = await this.db.getPublishQueue();
      this.publishQueue = queue || [];
      this.logger.info(`Loaded ${this.publishQueue.length} items in publish queue`);
    } catch (error) {
      this.logger.error('Failed to load publish queue, queued videos will not publish:', error);
    }
  }

  async scheduleContent(productionData, { privacyStatus } = {}) {
    try {
      this.logger.info(`Scheduling content: ${productionData.id}`);
      
      const scheduleEntry = {
        productionId: productionData.id,
        title: productionData.script.title,
        publishTime: productionData.scheduledPublishTime,
        status: 'scheduled',
        priority: productionData.priority,
        metadata: {
          seo: productionData.seo,
          thumbnail: productionData.assets.thumbnail,
          video: productionData.assets.finalVideo,
          captions: productionData.assets.captions,
          privacyStatus: PRIVACY_STATUSES.includes(privacyStatus) ? privacyStatus : undefined
        },
        createdAt: new Date().toISOString()
      };
      
      // Save first, so the queue never holds an entry that a restart would lose
      await this.db.saveScheduleEntry(scheduleEntry);
      
      this.publishQueue.push(scheduleEntry);
      this.publishQueue.sort((a, b) => new Date(a.publishTime) - new Date(b.publishTime));
      
      this.logger.info(`Content scheduled for: ${scheduleEntry.publishTime}`);
      return scheduleEntry;
    } catch (error) {
      this.logger.error('Failed to schedule content:', error);
      throw error;
    }
  }

  async publishContent(contentId) {
    try {
      this.logger.info(`Publishing content: ${contentId}`);
      
      if (!this.youtube) {
        throw new Error('YouTube is not connected. Run: npm run credentials:setup');
      }
      
      const scheduleEntry = this.publishQueue.find(entry => 
        entry.productionId === contentId || entry.id === contentId
      );
      
      if (!scheduleEntry) {
        throw new Error(`Content not found in queue: ${contentId}`);
      }
      
      // A large upload can outlast the 15 minutes between queue runs
      if (this.publishesInProgress.has(scheduleEntry.id)) {
        throw new Error(`Publish already in progress: ${contentId}`);
      }
      
      // Held until the entry is saved and out of the queue, so no other run picks it up
      this.publishesInProgress.add(scheduleEntry.id);
      try {
        // An entry that already has a YouTube ID was uploaded, but saving that to the
        // database failed. Only the save is repeated, so the video is not uploaded twice.
        if (!scheduleEntry.youtubeId) {
          await this.uploadEntry(scheduleEntry);
        }
        
        // Update database
        await this.db.updateScheduleEntry(scheduleEntry);
        
        // Remove from queue
        this.publishQueue = this.publishQueue.filter(entry => entry.id !== scheduleEntry.id);
      } finally {
        this.publishesInProgress.delete(scheduleEntry.id);
      }
      
      this.logger.success(`Content published: ${scheduleEntry.youtubeUrl}`);
      return scheduleEntry;
    } catch (error) {
      this.logger.error('Failed to publish content:', error);
      throw error;
    }
  }

  async uploadEntry(scheduleEntry) {
    const uploadResult = await this.uploadToYouTube(scheduleEntry);
    
    scheduleEntry.status = 'published';
    scheduleEntry.publishedAt = new Date().toISOString();
    scheduleEntry.youtubeId = uploadResult.id;
    scheduleEntry.youtubeUrl = `https://www.youtube.com/watch?v=${uploadResult.id}`;
    scheduleEntry.error = null;
  }

  getPrivacyStatus() {
    const configured = (process.env.DEFAULT_PRIVACY_STATUS || 'private').trim().toLowerCase();
    if (PRIVACY_STATUSES.includes(configured)) {
      return configured;
    }
    this.logger.warn(`Unknown DEFAULT_PRIVACY_STATUS "${configured}", using private`);
    return 'private';
  }

  async uploadToYouTube(scheduleEntry) {
    const { metadata } = scheduleEntry;
    
    if (metadata.video?.simulated) {
      throw new Error('This content only has a placeholder video, so it cannot be published');
    }
    
    // Prepare video metadata
    const videoMetadata = {
      snippet: {
        title: metadata.seo.title,
        description: metadata.seo.description,
        tags: metadata.seo.tags,
        categoryId: metadata.seo.metadata.category.toString(),
        defaultLanguage: metadata.seo.metadata.language,
        defaultAudioLanguage: metadata.seo.metadata.language
      },
      status: {
        // No publishAt: the queue uploads once the publish time has passed, and
        // YouTube makes a private video public at once if publishAt is in the past.
        privacyStatus: metadata.privacyStatus || this.getPrivacyStatus(),
        selfDeclaredMadeForKids: false
      }
    };
    
    // Upload video file
    const videoUpload = await this.insertVideo(videoMetadata, metadata.video);
    
    const videoId = videoUpload.data && videoUpload.data.id;
    if (!videoId) {
      throw new Error('YouTube did not return a video ID');
    }
    this.logger.info(`Video uploaded with ID: ${videoId}`);
    
    // Upload thumbnail
    if (metadata.thumbnail && metadata.thumbnail.path && !metadata.thumbnail.simulated) {
      await this.uploadThumbnail(videoId, metadata.thumbnail.path);
    }
    
    // Upload captions
    if (metadata.captions && metadata.captions.path) {
      await this.uploadCaptions(videoId, metadata.captions.path, metadata.captions.language);
    }
    
    return videoUpload.data;
  }

  async insertVideo(requestBody, video) {
    const videoStream = await this.getVideoStream(video);
    const abortController = new AbortController();
    
    // The API client does not watch the stream for errors, so a failed read
    // would otherwise leave the request open forever.
    const readFailure = new Promise((resolve, reject) => {
      videoStream.once('error', error => {
        reject(new Error(`Failed to read video file: ${error.message}`));
        abortController.abort();
      });
    });
    
    try {
      return await Promise.race([
        this.youtube.videos.insert(
          { part: 'snippet,status', requestBody, media: { body: videoStream } },
          { signal: abortController.signal }
        ),
        readFailure
      ]);
    } finally {
      videoStream.destroy();
    }
  }

  async getVideoStream(video) {
    if (!video || !video.path) {
      throw new Error('No video file to upload');
    }
    
    // When rendering fails, production leaves a JSON placeholder in place of the video
    const extension = path.extname(video.path).toLowerCase();
    if (video.simulated || !VIDEO_EXTENSIONS.includes(extension)) {
      throw new Error(`Not a rendered video file: ${video.path}`);
    }
    
    const file = await fs.open(video.path, 'r');
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size === 0) {
        throw new Error(`Video file is empty or not a file: ${video.path}`);
      }
      return file.createReadStream();
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async uploadThumbnail(videoId, thumbnailPath) {
    try {
      const thumbnailBuffer = await fs.readFile(thumbnailPath);
      
      await this.youtube.thumbnails.set({
        videoId: videoId,
        media: {
          body: thumbnailBuffer
        }
      });
      
      this.logger.info(`Thumbnail uploaded for video: ${videoId}`);
    } catch (error) {
      this.logger.error(`Failed to upload thumbnail: ${error.message}`);
    }
  }

  async uploadCaptions(videoId, captionsPath, language = 'en') {
    try {
      const captionsContent = await fs.readFile(captionsPath, 'utf8');
      
      await this.youtube.captions.insert({
        part: 'snippet',
        requestBody: {
          snippet: {
            videoId: videoId,
            language,
            name: '',
            isDraft: false
          }
        },
        media: {
          body: captionsContent
        }
      });
      
      this.logger.info(`Captions uploaded for video: ${videoId}`);
    } catch (error) {
      this.logger.error(`Failed to upload captions: ${error.message}`);
    }
  }

  async processPublishQueue() {
    // Leave entries scheduled so they go out once YouTube is connected
    if (!this.youtube) {
      this.logger.warn('YouTube is not connected, publish queue left as it is');
      return 0;
    }
    
    this.logger.info('Processing publish queue...');
    
    const now = new Date();
    const readyToPublish = this.publishQueue.filter(entry => {
      const publishTime = new Date(entry.publishTime);
      return publishTime <= now && this.isWaitingToPublish(entry);
    });
    let publishedCount = 0;
    
    for (const entry of readyToPublish) {
      // It may have been published or paused while earlier videos were uploading
      if (!this.publishQueue.includes(entry) || !this.isWaitingToPublish(entry)) {
        continue;
      }
      
      try {
        await this.publishContent(entry.id);
        publishedCount++;
        this.logger.info(`Auto-published: ${entry.title}`);
      } catch (error) {
        this.logger.error(`Failed to auto-publish ${entry.title}:`, error);
        
        if (entry.youtubeId) {
          // The video is on YouTube and only the save failed; the next run saves again
          continue;
        }
        
        // Mark as failed but don't stop processing other items
        entry.status = 'failed';
        entry.error = error.message;
        try {
          await this.db.updateScheduleEntry(entry);
        } catch (saveError) {
          this.logger.error(`Failed to save status of ${entry.title}:`, saveError);
        }
      }
    }
    
    return publishedCount;
  }

  isWaitingToPublish(entry) {
    if (this.publishesInProgress.has(entry.id)) {
      return false;
    }
    // A published entry still in the queue was uploaded but not saved
    return entry.status === 'scheduled' || (entry.status === 'published' && Boolean(entry.youtubeId));
  }

  async getUpcomingSchedule(days = 7) {
    const now = new Date();
    const endDate = new Date(now.getTime() + (days * 24 * 60 * 60 * 1000));
    
    return this.publishQueue
      .filter(entry => {
        const publishTime = new Date(entry.publishTime);
        return publishTime >= now && publishTime <= endDate;
      })
      .sort((a, b) => new Date(a.publishTime) - new Date(b.publishTime));
  }

  async optimizePublishTimes() {
    // Analyze channel analytics to find optimal publish times
    const analytics = await this.getChannelAnalytics();
    const optimalTimes = this.calculateOptimalTimes(analytics);
    
    // Update scheduled content with better times
    for (const entry of this.publishQueue) {
      if (entry.status === 'scheduled') {
        const currentTime = new Date(entry.publishTime);
        const betterTime = this.findBetterTime(currentTime, optimalTimes);
        
        if (betterTime && betterTime.getTime() !== currentTime.getTime()) {
          entry.publishTime = betterTime.toISOString();
          await this.db.updateScheduleEntry(entry);
          this.logger.info(`Optimized publish time for: ${entry.title}`);
        }
      }
    }
  }

  async getChannelAnalytics() {
    try {
      // Get channel analytics for the last 30 days
      const endDate = new Date();
      const startDate = new Date(endDate.getTime() - (30 * 24 * 60 * 60 * 1000));
      
      const response = await this.youtube.channels.list({
        part: 'statistics',
        mine: true
      });
      
      // In a full implementation, you'd use YouTube Analytics API
      // For now, we'll return simulated data
      return {
        totalViews: response.data.items[0]?.statistics?.viewCount || 0,
        subscribers: response.data.items[0]?.statistics?.subscriberCount || 0,
        videos: response.data.items[0]?.statistics?.videoCount || 0,
        optimalDays: ['Tuesday', 'Wednesday', 'Thursday'], // Most active days
        optimalHours: [14, 15, 16, 20] // Most active hours
      };
    } catch (error) {
      this.logger.error('Failed to get channel analytics:', error);
      return {
        optimalDays: ['Tuesday', 'Wednesday', 'Thursday'],
        optimalHours: [14, 15, 16]
      };
    }
  }

  calculateOptimalTimes(analytics) {
    const { optimalDays, optimalHours } = analytics;
    
    return {
      bestDays: optimalDays,
      bestHours: optimalHours,
      worstDays: ['Monday', 'Friday'],
      worstHours: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 22, 23]
    };
  }

  findBetterTime(currentTime, optimalTimes) {
    const currentDay = currentTime.toLocaleDateString('en-US', { weekday: 'long' });
    const currentHour = currentTime.getHours();
    
    // If current time is already optimal, return null
    if (optimalTimes.bestDays.includes(currentDay) && 
        optimalTimes.bestHours.includes(currentHour)) {
      return null;
    }
    
    // Find the next optimal time
    const nextOptimalTime = new Date(currentTime);
    
    // Try to find an optimal hour on the same day
    for (const hour of optimalTimes.bestHours) {
      if (hour > currentHour) {
        nextOptimalTime.setHours(hour, 0, 0, 0);
        if (optimalTimes.bestDays.includes(currentDay)) {
          return nextOptimalTime;
        }
      }
    }
    
    // Find next optimal day
    for (let i = 1; i <= 7; i++) {
      const testDate = new Date(currentTime.getTime() + (i * 24 * 60 * 60 * 1000));
      const testDay = testDate.toLocaleDateString('en-US', { weekday: 'long' });
      
      if (optimalTimes.bestDays.includes(testDay)) {
        testDate.setHours(optimalTimes.bestHours[0], 0, 0, 0);
        return testDate;
      }
    }
    
    return null; // No better time found
  }

  // Loads a failed or cancelled entry back into the queue, so it can be used again
  async findEntry(id) {
    const queued = this.publishQueue.find(entry => entry.id === id);
    if (queued) return queued;
    const stored = await this.db.getScheduleEntry(id);
    if (!stored) throw Object.assign(new Error('That video is not in the publishing list'), { status: 404 });
    if (stored.status === 'published') {
      throw Object.assign(new Error('That video is already on YouTube'), { status: 409 });
    }
    this.publishQueue.push(stored);
    return stored;
  }

  /** status: "scheduled", "paused" or "cancelled". publishTime is optional. */
  async changeEntry(id, { status, publishTime }) {
    const entry = await this.findEntry(id);
    if (this.publishesInProgress.has(id) || entry.youtubeId) {
      throw Object.assign(new Error('That video is already being uploaded'), { status: 409 });
    }
    entry.status = status;
    if (status === 'scheduled') entry.error = null;
    if (publishTime) entry.publishTime = publishTime;
    await this.db.updateScheduleEntry(entry);
    if (status === 'cancelled') {
      this.publishQueue = this.publishQueue.filter(item => item.id !== id);
    }
    return entry;
  }

  async createPublishingReport() {
    const report = {
      queueStatus: {
        total: this.publishQueue.length,
        scheduled: this.publishQueue.filter(e => e.status === 'scheduled').length,
        published: this.publishQueue.filter(e => e.status === 'published').length,
        failed: this.publishQueue.filter(e => e.status === 'failed').length
      },
      upcomingPublications: await this.getUpcomingSchedule(7),
      recentPublications: this.publishQueue
        .filter(e => e.status === 'published' && 
                new Date(e.publishedAt) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))
        .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)),
      performance: await this.getPublishingPerformance(),
      generatedAt: new Date().toISOString()
    };
    
    return report;
  }

  async getPublishingPerformance() {
    const published = this.publishQueue.filter(e => e.status === 'published');
    
    if (published.length === 0) {
      return {
        totalPublished: 0,
        averageScheduleAccuracy: 0,
        publishingFrequency: 0
      };
    }
    
    // Calculate schedule accuracy
    let totalDelay = 0;
    let accuratePublishes = 0;
    
    published.forEach(entry => {
      const scheduledTime = new Date(entry.publishTime);
      const actualTime = new Date(entry.publishedAt);
      const delay = Math.abs(actualTime - scheduledTime) / (1000 * 60); // minutes
      
      totalDelay += delay;
      if (delay <= 5) accuratePublishes++; // Within 5 minutes is considered accurate
    });
    
    const averageDelay = totalDelay / published.length;
    const accuracyRate = (accuratePublishes / published.length) * 100;
    
    return {
      totalPublished: published.length,
      averageScheduleAccuracy: `${accuracyRate.toFixed(1)}%`,
      averageDelay: `${averageDelay.toFixed(1)} minutes`,
      publishingFrequency: this.calculatePublishingFrequency(published)
    };
  }

  calculatePublishingFrequency(published) {
    if (published.length < 2) return 'Insufficient data';
    
    const dates = published.map(p => new Date(p.publishedAt)).sort((a, b) => a - b);
    const totalDays = (dates[dates.length - 1] - dates[0]) / (1000 * 60 * 60 * 24);
    const frequency = published.length / totalDays;
    
    if (frequency >= 1) return `${frequency.toFixed(1)} videos per day`;
    if (frequency >= 0.14) return `${(frequency * 7).toFixed(1)} videos per week`;
    return `${(frequency * 30).toFixed(1)} videos per month`;
  }

  async emergencyPublish(contentId, delayMinutes = 0) {
    // For urgent publishing needs
    this.logger.info(`Emergency publish requested: ${contentId}`);
    
    const entry = this.publishQueue.find(e => 
      e.productionId === contentId || e.id === contentId
    );
    
    if (!entry) {
      throw new Error(`Content not found: ${contentId}`);
    }
    
    if (delayMinutes > 0) {
      const newPublishTime = new Date(Date.now() + (delayMinutes * 60 * 1000));
      entry.publishTime = newPublishTime.toISOString();
      await this.db.updateScheduleEntry(entry);
      this.logger.info(`Emergency scheduled for: ${entry.publishTime}`);
      return entry;
    } else {
      return await this.publishContent(contentId);
    }
  }

  async pauseScheduledContent(contentId) {
    const entry = this.publishQueue.find(e => 
      e.productionId === contentId || e.id === contentId
    );
    
    if (!entry) {
      throw new Error(`Content not found: ${contentId}`);
    }
    
    entry.status = 'paused';
    await this.db.updateScheduleEntry(entry);
    
    this.logger.info(`Content paused: ${entry.title}`);
    return entry;
  }

  async resumeScheduledContent(contentId, newPublishTime = null) {
    const entry = this.publishQueue.find(e => 
      e.productionId === contentId || e.id === contentId
    );
    
    if (!entry) {
      throw new Error(`Content not found: ${contentId}`);
    }
    
    entry.status = 'scheduled';
    if (newPublishTime) {
      entry.publishTime = new Date(newPublishTime).toISOString();
    }
    
    await this.db.updateScheduleEntry(entry);
    
    this.logger.info(`Content resumed: ${entry.title}`);
    return entry;
  }
}

module.exports = { PublishingSchedulingAgent };