const env = process.env;

function int(name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  discordToken: env.DISCORD_TOKEN,
  clientId: env.DISCORD_CLIENT_ID,
  devGuildId: env.DEV_GUILD_ID || null,

  transcribe: {
    apiKey: env.TRANSCRIBE_API_KEY || env.OPENAI_API_KEY,
    baseUrl: (env.TRANSCRIBE_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: env.TRANSCRIBE_MODEL || 'whisper-1',
    language: env.TRANSCRIBE_LANGUAGE || null,
    concurrency: int('TRANSCRIBE_CONCURRENCY', 3),
  },

  summary: {
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.SUMMARY_MODEL || 'claude-sonnet-5-5',
  },

  silenceMs: int('SILENCE_MS', 1200),
  minSegmentMs: int('MIN_SEGMENT_MS', 600),
  maxSegmentSeconds: int('MAX_SEGMENT_SECONDS', 30),
  autoLeaveSeconds: int('AUTO_LEAVE_SECONDS', 60),
};

export function assertConfig({ needsApis = true } = {}) {
  const missing = [];
  if (!config.discordToken) missing.push('DISCORD_TOKEN');
  if (!config.clientId) missing.push('DISCORD_CLIENT_ID');
  if (needsApis) {
    if (!config.transcribe.apiKey) missing.push('TRANSCRIBE_API_KEY');
    if (!config.summary.apiKey) missing.push('ANTHROPIC_API_KEY');
  }
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. See .env.example.`);
  }
}
