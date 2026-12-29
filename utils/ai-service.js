const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const OpenAI = require('openai');
const { Logger } = require('./logger');

const DEFAULT_MODEL = 'gpt-6.2-sol';

// Offered by the setup wizard. The first entry is the default.
const MODEL_CHOICES = [DEFAULT_MODEL, 'gpt-6.3-astra', 'gpt-6-luna'];

// Earlier versions of the setup wizard saved these names. OpenAI has shut them down.
const RETIRED_MODELS = [
  'gpt-4-turbo-preview',
  'gpt-4',
  'gpt-3.5-turbo',
  'gpt-3.5-turbo-16k'
];

// Values shipped in .env.example, config/credentials.example.json and the README.
const PLACEHOLDER_KEYS = [
  'YOUR_OPENAI_API_KEY',
  'your-openai-api-key-here',
  'your-key-here'
];

// Includes the model's reasoning tokens as well as the text it returns.
const MAX_COMPLETION_TOKENS = 16000;

const STUDIO_DIRECTORY = path.join(__dirname, '..', 'studio');
const STUDIO_MAX_TOKENS = 8000;

// Describes where an answer does not match the schema, or returns null when it does.
// OpenAI enforces the schema itself; other providers only see it in the prompt.
function schemaProblem(value, schema, at = 'answer') {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at} is not an object`;
    for (const key of schema.required || []) {
      const problem = schemaProblem(value[key], schema.properties[key], `${at}.${key}`);
      if (problem) return problem;
    }
    return null;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${at} is not a list`;
    for (const [index, item] of value.entries()) {
      const problem = schemaProblem(item, schema.items, `${at}[${index}]`);
      if (problem) return problem;
    }
    return null;
  }
  return typeof value === schema.type ? null : `${at} is not a ${schema.type}`;
}

// The JSON object in a reply that may be wrapped in a code fence or a sentence
function extractJSON(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object');
  return JSON.parse(text.slice(start, end + 1));
}

/**
 * Text generation. Uses OpenAI when it has a key, otherwise the AI chosen in LumReels
 * (Anthropic, Claude Code, OpenRouter, Gemini, Ollama...). AI_PROVIDER=openai or studio
 * forces one of them. Settings are read on each call, so changes apply without a restart.
 */
class AIService {
  constructor(credentialManager) {
    this.credentialManager = credentialManager;
    this.logger = new Logger('AIService');
  }

  getProvider() {
    const wanted = (process.env.AI_PROVIDER || 'auto').trim().toLowerCase();
    if (wanted === 'openai' || wanted === 'studio') return wanted;
    return this.getApiKey() ? 'openai' : 'studio';
  }

  // The part of LumReels that calls its configured AI, or null when LumReels is not installed
  async loadStudioAI() {
    if (!fs.existsSync(path.join(STUDIO_DIRECTORY, 'node_modules'))) return null;
    const load = file => import(pathToFileURL(path.join(STUDIO_DIRECTORY, file)).href);
    const [config, text, llm] = await Promise.all([
      load('generator/config.mjs'), load('edit/llm-text.mjs'), load('generator/llm.mjs')
    ]);
    // Picks up a key saved on the LumReels settings screen since the last call
    config.applyKeyPriority();
    return { ...text, providerConfig: llm.providerConfig };
  }

  // { ready, label } for the AI that would be used now
  async status() {
    if (this.getProvider() === 'openai') {
      return { ready: this.isConfigured(), label: 'OpenAI' };
    }
    const studio = await this.loadStudioAI();
    const engine = studio && studio.textEngine();
    if (!engine) return { ready: false, label: null };
    return { ready: true, label: engine === 'cli' ? 'Claude Code' : studio.providerConfig().label };
  }

  getApiKey() {
    const candidates = [
      this.credentialManager?.credentials?.openai?.apiKey,
      process.env.OPENAI_API_KEY
    ];

    return candidates
      .map(key => (key || '').trim())
      .find(key => key && !PLACEHOLDER_KEYS.includes(key));
  }

  isConfigured() {
    return Boolean(this.getApiKey());
  }

  getModel() {
    const configured = process.env.OPENAI_MODEL
      || this.credentialManager?.credentials?.openai?.model
      || DEFAULT_MODEL;

    if (RETIRED_MODELS.includes(configured)) {
      this.logger.warn(`OpenAI has retired ${configured}; using ${DEFAULT_MODEL} instead`);
      return DEFAULT_MODEL;
    }

    return configured;
  }

  /**
   * Ask the model for an object that matches a JSON schema.
   * Returns { data, model }.
   */
  async generateJSON(request) {
    if (this.getProvider() === 'studio') {
      const studio = await this.loadStudioAI();
      if (studio && studio.textEngine()) return this.generateWithStudio(studio, request);
    }
    return this.generateWithOpenAI(request);
  }

  async generateWithStudio(studio, { system, user, schema }) {
    const prompt = [
      system,
      user,
      'Answer with one JSON object and nothing else: no code fence, no comment. It must match this JSON schema:',
      JSON.stringify(schema)
    ].join('\n\n');

    let problem;
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await studio.callText(
        problem ? `${prompt}\n\nYour previous answer was rejected: ${problem}. Send the corrected JSON.` : prompt,
        { maxTokens: STUDIO_MAX_TOKENS, log: message => this.logger.info(message) }
      );
      try {
        const data = extractJSON(reply.text);
        problem = schemaProblem(data, schema);
        if (!problem) return { data, model: reply.model };
      } catch (error) {
        problem = 'it is not valid JSON';
      }
    }
    throw new Error(`The AI model did not return a usable answer: ${problem}`);
  }

  async generateWithOpenAI({ system, user, schemaName, schema }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error(
        'No AI is set up: LumReels has none configured and no OpenAI API key is set. ' +
        'Open the video studio, choose "Kiểm tra máy" and add a key or sign in to Claude Code, ' +
        'or set the OPENAI_API_KEY environment variable.'
      );
    }

    const model = this.getModel();
    const client = new OpenAI({ apiKey });

    let completion;
    try {
      completion = await client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: schemaName, strict: true, schema }
        },
        max_completion_tokens: MAX_COMPLETION_TOKENS
      });
    } catch (error) {
      throw this.describeRequestError(error, model);
    }

    const choice = completion.choices?.[0];

    if (choice?.message?.refusal) {
      throw new Error(`The AI model declined the request: ${choice.message.refusal}`);
    }
    if (choice?.finish_reason === 'length') {
      throw new Error('The AI model ran out of output tokens before it finished');
    }
    if (choice?.finish_reason === 'content_filter') {
      throw new Error('OpenAI\'s content filter stopped the response');
    }

    try {
      return { data: JSON.parse(choice.message.content), model };
    } catch (error) {
      throw new Error('The AI model did not return valid JSON');
    }
  }

  describeRequestError(error, model) {
    if (error.status === 401) {
      return new Error('OpenAI rejected the API key. Check it, or run "npm run credentials:setup" to replace it.');
    }
    if (error.status === 404) {
      return new Error(`OpenAI model "${model}" is not available to this API key. Set OPENAI_MODEL to another model.`);
    }
    return new Error(`The OpenAI request failed: ${error.message}`);
  }
}

module.exports = { AIService, schemaProblem, extractJSON, DEFAULT_MODEL, MODEL_CHOICES };
