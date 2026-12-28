const { Logger } = require('./logger');
const { normalizeLanguage } = require('./language');
const { normalizeFormat } = require('./video-formats');
const { getChannelSettings } = require('./channel-settings');

/** Topic to finished video. Used by the dashboard, the API and the daily run, one at a time. */
class ContentPipeline {
  constructor(agents, db) {
    this.agents = agents;
    this.db = db;
    this.logger = new Logger('ContentPipeline');
    this.isRunning = false;
  }

  /**
   * options: topic, format, language, templateId, renderer, schedule, publishTime.
   * Anything left out comes from the channel settings. onStep(name, detail) reports progress.
   */
  async run(options = {}, onStep = () => {}) {
    if (this.isRunning) throw new Error('Another video is being made. Wait for it to finish.');
    this.isRunning = true;
    try {
      return await this.makeVideo(options, onStep);
    } finally {
      this.isRunning = false;
    }
  }

  async makeVideo(options, onStep) {
    const settings = await getChannelSettings(this.db);

    onStep('strategy');
    const strategy = await this.agents.strategy.generateContentStrategy(options.topic || null, {
      language: normalizeLanguage(options.language || settings.contentLanguage),
      format: normalizeFormat(options.format || settings.videoFormat),
      niche: settings.channelNiche,
      channelName: settings.channelName,
      audience: settings.channelAudience
    });

    onStep('script', strategy.topic);
    const script = await this.agents.scriptWriter.generateScript(strategy);

    onStep('seo', script.title);
    const thumbnail = await this.agents.thumbnailDesigner.generateThumbnail(script);
    const seo = await this.agents.seoOptimizer.optimize(script, strategy);

    onStep('video', script.title);
    const production = await this.agents.production.processContent({
      strategy, script, thumbnail, seo,
      templateId: options.templateId || settings.studioTemplate || null,
      renderer: options.renderer
    }, detail => onStep('video', detail));

    const simulated = Boolean(production.assets.finalVideo.simulated);
    let scheduled = null;
    if (options.schedule) {
      if (simulated) {
        this.logger.warn('Not scheduled: only a placeholder video was made. See the warnings above.');
      } else {
        if (options.publishTime) production.scheduledPublishTime = options.publishTime;
        scheduled = await this.agents.publishing.scheduleContent(production, {
          privacyStatus: settings.defaultPrivacy
        });
      }
    }

    return { production, strategy, script, simulated, scheduled };
  }
}

module.exports = { ContentPipeline };
