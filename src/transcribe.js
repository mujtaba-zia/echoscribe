import { config } from './config.js';
import { withRetry } from './util.js';

/**
 * Send a WAV buffer to an OpenAI-compatible /audio/transcriptions endpoint
 * (OpenAI, Groq, a local faster-whisper server, ...) and return the text.
 */
export async function transcribeWav(wav, { prompt } = {}) {
  const { apiKey, baseUrl, model, language } = config.transcribe;

  return withRetry(
    async () => {
      const form = new FormData();
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', model);
      form.append('response_format', 'json');
      if (language) form.append('language', language);
      // A short prompt (e.g. participant names) helps the model spell names right.
      if (prompt) form.append('prompt', prompt.slice(0, 800));

      const res = await fetch(`${baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`Transcription HTTP ${res.status}: ${body.slice(0, 300)}`);
        // 4xx (other than rate limits) won't succeed on retry.
        err.retryable = res.status === 429 || res.status >= 500;
        throw err;
      }
      const data = await res.json();
      return (data.text ?? '').trim();
    },
    { label: 'transcription' },
  );
}

// Whisper-family models famously "hear" these on silence/noise. Drop them.
const HALLUCINATIONS = [
  /^thank(s| you)( so much)?( for watching)?[.!]*$/i,
  /^(please )?subscribe[.!]*$/i,
  /^you[.!]*$/i,
  /^bye[.!]*$/i,
  /^\.+$/,
  /^(\[|\().*(music|silence|blank_audio|inaudible).*(\]|\))$/i,
];

export function isLikelyHallucination(text) {
  const t = text.trim();
  if (!t) return true;
  return HALLUCINATIONS.some((re) => re.test(t));
}
