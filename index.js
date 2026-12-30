require('./utils/env');
const express = require('express');
const path = require('path');
const { Logger } = require('./utils/logger');
const { Database } = require('./database/db');
const { CredentialManager } = require('./utils/credential-manager');
const { ContentStrategyAgent } = require('./agents/content-strategy-agent');
const { ScriptWriterAgent } = require('./agents/script-writer-agent');
const { ThumbnailDesignerAgent } = require('./agents/thumbnail-designer-agent');
const { SEOOptimizerAgent } = require('./agents/seo-optimizer-agent');
const { ProductionManagementAgent } = require('./agents/production-management-agent');
const { PublishingSchedulingAgent } = require('./agents/publishing-scheduling-agent');
const { AnalyticsOptimizationAgent } = require('./agents/analytics-optimization-agent');
const { DailyAutomation } = require('./schedules/daily-automation');
const { ContentPipeline } = require('./utils/content-pipeline');
const { Studio } = require('./utils/studio');
const { localOnly, studioProxy } = require('./utils/studio-proxy');
const { createChannelRouter, youtubeCallback } = require('./utils/channel-routes');
const { mountFactory } = require('./src/factory/routes');
const chalk = require('chalk');
const { name } = require('./package.json');

// LumReels can read files on this computer, so the app is only reachable from it
const HOST = '127.0.0.1';

class YouTubeAutomationAgent {
  constructor() {
    this.logger = new Logger('MainAgent');
    this.db = null;
    this.credentials = null;
    this.agents = {};
    this.app = express();
    this.studio = new Studio();
    this.pipeline = null;
    this.port = process.env.PORT === undefined || process.env.PORT === "" ? 3456 : Number(process.env.PORT);
    this.isInitialized = false;
  }

  async initialize() {
    try {
      console.log(chalk.cyan.bold('\n🎬 YouTube Automation Agent v2.0'));
      console.log(chalk.gray('─'.repeat(50)));
      
      // Initialize database
      this.logger.info('Initializing database...');
      this.db = new Database();
      await this.db.initialize();
      
      // Load credentials
      this.logger.info('Loading credentials...');
      this.credentials = new CredentialManager();
      const credentialsValid = await this.credentials.validateAll();
      
      if (!credentialsValid) {
        console.log(chalk.yellow('\n⚠️  Starting in limited mode until the items above are set up.\n'));
      }
      
      // Initialize agents
      this.logger.info('Initializing agents...');
      await this.initializeAgents();
      
      this.pipeline = new ContentPipeline(this.agents, this.db);
      
      // Setup API endpoints
      await this.setupAPI();
      
      // Initialize scheduler
      this.logger.info('Setting up automation scheduler...');
      this.scheduler = new DailyAutomation(this.agents, this.db, this.pipeline);
      await this.scheduler.initialize();
      
      this.isInitialized = true;
      this.logger.success('YouTube Automation Agent initialized successfully!');
      
      return true;
    } catch (error) {
      this.logger.error('Failed to initialize:', error);
      return false;
    }
  }

  async initializeAgents() {
    this.agents = {
      strategy: new ContentStrategyAgent(this.db, this.credentials),
      scriptWriter: new ScriptWriterAgent(this.db, this.credentials),
      thumbnailDesigner: new ThumbnailDesignerAgent(this.db, this.credentials),
      seoOptimizer: new SEOOptimizerAgent(this.db, this.credentials),
      production: new ProductionManagementAgent(this.db, this.credentials, this.studio),
      publishing: new PublishingSchedulingAgent(this.db, this.credentials),
      analytics: new AnalyticsOptimizationAgent(this.db, this.credentials)
    };

    // Initialize each agent
    for (const [name, agent] of Object.entries(this.agents)) {
      await agent.initialize();
      this.logger.info(`✓ ${name} agent initialized`);
    }
  }

  async setupAPI() {
    // Bodies are parsed route by route: requests for LumReels must reach it untouched
    const json = express.json();
    this.app.use(localOnly(() => this.port));
    this.app.use('/channel', json, createChannelRouter(this));
    this.app.get('/oauth2callback', youtubeCallback(this));
    this.app.use(express.static(path.join(__dirname, 'dashboard')));
    await mountFactory(this.app);
    
    // Health check
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'healthy',
        app: name,
        directory: __dirname,
        initialized: this.isInitialized,
        agents: Object.keys(this.agents),
        missingCredentials: this.credentials.getMissingCredentials(),
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
      });
    });

    // Manual content generation
    this.app.post('/generate', json, async (req, res) => {
      try {
        const { topic, length } = req.body;
        const result = await this.generateContent(topic, length);
        res.json({ success: true, result });
      } catch (error) {
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Get analytics
    this.app.get('/analytics', async (req, res) => {
      try {
        const analytics = await this.agents.analytics.getRecentAnalytics();
        res.json(analytics);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get upcoming schedule
    this.app.get('/schedule', async (req, res) => {
      try {
        const schedule = await this.db.getUpcomingSchedule();
        res.json(schedule);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Manual publish
    this.app.post('/publish/:contentId', async (req, res) => {
      try {
        const { contentId } = req.params;
        const result = await this.agents.publishing.publishContent(contentId);
        res.json({ success: true, result });
      } catch (error) {
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // Everything else belongs to LumReels, whose page is at /studio
    this.app.use(studioProxy(this.studio));
  }

  async generateContent(topic = null, format = null) {
    const { production, script, simulated } = await this.pipeline.run({ topic, format });
    return {
      contentId: production.id,
      title: script.title,
      simulated,
      scheduledFor: production.scheduledPublishTime
    };
  }

  async start() {
    const initialized = await this.initialize();
    
    if (!initialized) {
      console.log(chalk.red('\n❌ Failed to initialize. Please check your configuration.'));
      process.exit(1);
    }
    
    const PORT = this.port;
    process.on('exit', () => this.studio.stop());
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

    const server = this.app.listen(PORT, HOST, () => {
      this.port = server.address().port; // PORT=0: the OS picked the port
      this.studio.start();
      console.log(chalk.green(`\n✅ YouTube Automation Agent running on port ${server.address().port}`));
      console.log(chalk.gray('─'.repeat(50)));
      console.log(chalk.white('📊 Dashboard: ') + chalk.cyan(`http://localhost:${this.port}`));
      console.log(chalk.white('🎞️  Video studio: ') + chalk.cyan(`http://localhost:${this.port}/studio`));
      console.log(chalk.white('🔧 API Health: ') + chalk.cyan(`http://localhost:${this.port}/health`));
      console.log(chalk.white('📅 Schedule: ') + chalk.cyan(`http://localhost:${this.port}/schedule`));
      console.log(chalk.white('📈 Analytics: ') + chalk.cyan(`http://localhost:${this.port}/analytics`));
      console.log(chalk.gray('─'.repeat(50)));
      console.log(chalk.yellow('\n🤖 Scheduled videos are published automatically. Turn daily video making on or off on the dashboard.'));
    });
    server.on('error', error => {
      console.error(chalk.red(error.code === 'EADDRINUSE'
        ? `\n❌ Port ${PORT} is in use. Set PORT in .env to another number.`
        : `\n❌ ${error.message}`));
      process.exit(1);
    });
  }
}

// Start the agent
if (require.main === module) {
  const agent = new YouTubeAutomationAgent();
  agent.start().catch(error => {
    console.error(chalk.red('Fatal error:'), error);
    process.exit(1);
  });
}

module.exports = { YouTubeAutomationAgent };