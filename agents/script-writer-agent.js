const { Logger } = require('../utils/logger');
const { AIService } = require('../utils/ai-service');
const { LANGUAGES, normalizeLanguage } = require('../utils/language');
const { normalizeFormat, targetWords } = require('../utils/video-formats');

// OpenAI's text-to-speech endpoint rejects longer input. The target lengths in
// utils/video-formats.js keep the narration under it.
const TTS_CHARACTER_LIMIT = 4096;

const SYSTEM_PROMPT = `You write narration scripts for YouTube videos. A text-to-speech voice reads your words aloud exactly as written.

Accuracy rules. These matter more than making the script exciting:
- Never invent facts. This covers statistics, percentages, prices, dates, studies, quotes, case studies, named people and named products.
- Only state a specific fact if it is well established and you are confident it is correct. Otherwise make the point without the specific, or leave it out.
- Do not say or imply that something is recent, trending or new. You cannot look up current events.
- Do not claim experience, credentials, research or testing for the narrator or the channel.
- If you use a made-up example to explain an idea, introduce it as hypothetical, for example "imagine that".
- The suggested angle may promise more than the facts support. Tone it down or ignore it when it does. The title must describe what the script delivers.

Writing rules:
- Every section must teach something specific to this topic. If a sentence would still make sense with a different topic swapped in, rewrite it.
- Write only words to be spoken: no markdown, emoji, bullet characters, stage directions or bracketed placeholders.
- Put on-screen ideas in "visuals", never in the narration.
- Do not mention other videos on the channel, because you do not know what exists.
- Write every field in the language the request names, the way a native speaker would say it.
- Keep the whole script within the word range the request gives. Count every spoken field.`;

const text = description => ({ type: 'string', description });
const object = properties => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false
});

const SCRIPT_SCHEMA = object({
  title: text('Video title, under 70 characters, with no claim the script does not support'),
  hook: text('One or two opening sentences that give a reason to keep watching'),
  introduction: object({
    greeting: text('Short greeting'),
    topicIntro: text('What the video is about'),
    valueProposition: text('What the viewer will understand or be able to do by the end')
  }),
  sections: {
    type: 'array',
    description: 'Main sections, in order: one to three for a script under 250 words, otherwise three to six',
    items: object({
      title: text('Specific section heading, under 60 characters'),
      narration: text('The spoken words for this section'),
      visuals: {
        type: 'array',
        description: 'One to three ideas for what to show on screen',
        items: { type: 'string' }
      }
    })
  },
  conclusion: object({
    recap: {
      type: 'array',
      description: 'Two to four sentences recalling the main points actually made',
      items: { type: 'string' }
    },
    finalThought: text('Closing sentence')
  }),
  callToAction: object({
    subscribe: text('One sentence inviting the viewer to subscribe'),
    like: text('One sentence inviting the viewer to like the video'),
    comment: text('One question about this topic for the viewer to answer in the comments')
  })
});

class ScriptWriterAgent {
  constructor(db, credentials) {
    this.db = db;
    this.credentials = credentials;
    this.logger = new Logger('ScriptWriter');
    this.ai = new AIService(credentials);
    this.formats = this.loadFormats();
  }

  async initialize() {
    this.logger.info('Initializing Script Writer Agent...');
    if (!(await this.ai.status()).ready) {
      this.logger.warn('No AI is set up. Scripts cannot be generated until one is added.');
    }
    return true;
  }

  loadFormats() {
    return {
      tutorial: {
        guidance: 'Teach the viewer to do it: the problem, the steps in order, then common mistakes.',
        tone: 'educational',
        pacing: 'moderate'
      },
      explainer: {
        guidance: 'Pose the central question, give the background, explain how it works, then why it matters.',
        tone: 'informative',
        pacing: 'steady'
      },
      list: {
        guidance: 'Give one distinct item per section, and say why each one belongs on the list.',
        tone: 'engaging',
        pacing: 'quick'
      },
      review: {
        guidance: 'Cover what it is, strengths, weaknesses, alternatives and who it suits. Do not claim to have used or tested it.',
        tone: 'analytical',
        pacing: 'detailed'
      },
      story: {
        guidance: 'Tell it as a narrative with a setup, a conflict, a turning point and a lesson. If it is not a documented true story, say it is imagined.',
        tone: 'narrative',
        pacing: 'dynamic'
      }
    };
  }

  async generateScript(strategy) {
    try {
      this.logger.info(`Generating script for: ${strategy.topic}`);

      const format = this.formats[(strategy.contentType || '').toLowerCase()] || this.formats.explainer;

      const { data, model } = await this.ai.generateJSON({
        system: SYSTEM_PROMPT,
        user: this.buildPrompt(strategy, format),
        schemaName: 'video_script',
        schema: SCRIPT_SCHEMA
      });

      const script = this.buildScript(data, strategy, format, model);

      await this.db.saveScript(script);

      this.logger.info(`Script generated: ${script.title}`);
      return script;
    } catch (error) {
      this.logger.error('Failed to generate script:', error);
      throw error;
    }
  }

  buildPrompt(strategy, format) {
    const language = normalizeLanguage(strategy.language);
    const words = targetWords(strategy.format, language);
    const lines = [
      `Topic: ${strategy.topic}`,
      `Language: ${LANGUAGES[language].name}`,
      `Length: ${words.min} to ${words.max} words separated by spaces`,
      `Suggested angle: ${strategy.angle || 'none'}`,
      `Audience: ${strategy.targetAudience || 'general audience'}`,
      `Format: ${strategy.contentType || 'Explainer'}. ${format.guidance}`,
      `Tone: ${format.tone}, with ${format.pacing} pacing`
    ];

    if (strategy.keywords?.length) {
      lines.push(`Keywords to use where they fit naturally: ${strategy.keywords.join(', ')}`);
    }
    const channelName = strategy.channelName || process.env.CHANNEL_NAME;
    if (channelName) {
      lines.push(`Channel name: ${channelName}`);
    }

    return lines.join('\n');
  }

  // The production, SEO and video steps read this shape.
  buildScript(data, strategy, format, model) {
    if (!data.title?.trim() || !data.sections?.some(section => section.narration?.trim())) {
      throw new Error('The AI model returned a script with no title or no content');
    }

    const { introduction, conclusion, callToAction } = data;
    const language = normalizeLanguage(strategy.language);
    const seconds = spokenText => this.estimateSeconds(spokenText, language);

    const sections = data.sections.map(section => ({
      type: 'content',
      title: section.title,
      // Blank lines would split a caption in the SRT file.
      content: section.narration.trim().replace(/\s*\n\s*/g, '\n'),
      visuals: section.visuals,
      duration: seconds(section.narration)
    }));

    const introText = Object.values(introduction).join(' ');
    const closingText = [...conclusion.recap, conclusion.finalThought].join(' ');
    const ctaText = Object.values(callToAction).join(' ');
    const sectionsDuration = sections.reduce((total, section) => total + section.duration, 0);
    const totalDuration = sectionsDuration
      + [data.hook, introText, closingText, ctaText]
        .reduce((total, part) => total + seconds(part), 0);

    const script = {
      title: data.title.trim(),
      hook: { text: data.hook, duration: seconds(data.hook) },
      introduction: {
        ...introduction,
        // Read by the narration step. Left empty because the channel's experience is not known.
        credibility: '',
        duration: seconds(introText)
      },
      mainContent: { sections, totalDuration: sectionsDuration },
      conclusion: { ...conclusion, duration: seconds(closingText) },
      callToAction: { ...callToAction, duration: seconds(ctaText) },
      duration: this.formatDuration(totalDuration),
      durationSeconds: totalDuration,
      language,
      format: normalizeFormat(strategy.format),
      tone: format.tone,
      pacing: format.pacing,
      keywords: strategy.keywords || [],
      metadata: {
        strategy,
        model,
        generatedAt: new Date().toISOString(),
        version: '2.0'
      }
    };

    const narration = [data.hook, introText, ...sections.map(s => `${s.title} ${s.content}`), closingText, ctaText].join('\n');
    if (narration.length > TTS_CHARACTER_LIMIT) {
      this.logger.warn(
        `Script narration is ${narration.length} characters. OpenAI text-to-speech accepts ${TTS_CHARACTER_LIMIT}, so its audio may fail.`
      );
    }

    script.fullScript = this.formatFullScript(script);
    return script;
  }

  formatFullScript(script) {
    const { hook, introduction, mainContent, conclusion, callToAction } = script;
    const heading = (seconds, name) => `[${this.formatDuration(seconds)}] ${name}`;

    const parts = [
      `TITLE: ${script.title}`,
      '═'.repeat(50),
      `${heading(hook.duration, 'HOOK')}\n${hook.text}`,
      [
        heading(introduction.duration, 'INTRODUCTION'),
        introduction.greeting,
        introduction.topicIntro,
        introduction.valueProposition
      ].join('\n'),
      `MAIN CONTENT\n${'─'.repeat(30)}`,
      ...mainContent.sections.map(section => {
        const body = `${heading(section.duration, section.title.toUpperCase())}\n${section.content}`;
        return section.visuals?.length ? `${body}\n\n[VISUALS: ${section.visuals.join(', ')}]` : body;
      }),
      [
        heading(conclusion.duration, 'CONCLUSION'),
        ...conclusion.recap,
        conclusion.finalThought
      ].join('\n'),
      [
        heading(callToAction.duration, 'CALL TO ACTION'),
        callToAction.subscribe,
        callToAction.like,
        callToAction.comment
      ].join('\n'),
      '═'.repeat(50),
      [
        `ESTIMATED DURATION: ${script.duration}`,
        `TONE: ${script.tone}`,
        `PACING: ${script.pacing}`,
        `KEYWORDS: ${script.keywords.join(', ')}`
      ].join('\n')
    ];

    return parts.join('\n\n') + '\n';
  }

  estimateSeconds(spokenText, language) {
    const words = spokenText.split(/\s+/).filter(Boolean).length;
    return Math.ceil(words / LANGUAGES[normalizeLanguage(language)].wordsPerSecond);
  }

  formatDuration(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
  }
}

module.exports = { ScriptWriterAgent };
