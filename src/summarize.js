import { config } from './config.js';
import { withRetry } from './util.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
// Keep each request comfortably inside the context window; longer calls get map-reduced.
const MAX_CHARS_PER_REQUEST = 300_000;

const SYSTEM_PROMPT = `You are EchoScribe, a meeting-notes assistant for Discord voice calls.
You receive a timestamped, speaker-labelled transcript produced by automatic speech recognition.
The transcript may contain recognition errors, cross-talk and filler; infer meaning sensibly and never invent facts.
Write in the same language the participants mostly spoke.`;

const OUTPUT_SPEC = `Respond with ONLY a JSON object (no markdown fences) of this shape:
{
  "title": "short descriptive title for the call (max 80 chars)",
  "summary": "2-5 sentence overview of what the call was about",
  "key_points": ["the most important points discussed, max 10, each one sentence"],
  "decisions": ["decisions that were actually made; empty array if none"],
  "action_items": [{"owner": "person's name or null", "task": "what they will do", "due": "deadline if mentioned, else null"}],
  "open_questions": ["unresolved questions or topics to follow up on; empty array if none"]
}`;

async function callClaude({ system, user, maxTokens = 2000 }) {
  return withRetry(
    async () => {
      const res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': config.summary.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: config.summary.model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: user }],
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`Claude HTTP ${res.status}: ${body.slice(0, 300)}`);
        err.retryable = res.status === 429 || res.status === 529 || res.status >= 500;
        throw err;
      }
      const data = await res.json();
      return data.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
    },
    { label: 'summary', retries: 3 },
  );
}

/** Pull the first JSON object out of a model reply, tolerating stray fences/prose. */
export function parseSummaryJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('No JSON object in model reply');
  const obj = JSON.parse(text.slice(start, end + 1));
  const arr = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
  return {
    title: String(obj.title || 'Voice call summary'),
    summary: String(obj.summary || ''),
    key_points: arr(obj.key_points).map(String),
    decisions: arr(obj.decisions).map(String),
    action_items: arr(obj.action_items).map((a) =>
      typeof a === 'string' ? { owner: null, task: a, due: null } : { owner: a.owner ?? null, task: String(a.task ?? ''), due: a.due ?? null },
    ),
    open_questions: arr(obj.open_questions).map(String),
  };
}

/** Split text on line boundaries into chunks no longer than maxChars. */
export function chunkLines(text, maxChars) {
  const chunks = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current && current.length + line.length + 1 > maxChars) {
      chunks.push(current);
      current = '';
    }
    current += (current ? '\n' : '') + line;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** If a transcript is too long for one request, keep the start and the end. */
function fitTranscript(transcript, maxChars = MAX_CHARS_PER_REQUEST) {
  if (transcript.length <= maxChars) return transcript;
  const half = Math.floor(maxChars / 2);
  return `${transcript.slice(0, half)}\n[… middle of the call omitted for length …]\n${transcript.slice(-half)}`;
}

/**
 * Answer a free-form question about a call ("what did Sam say about the budget?").
 * @param {string} transcript
 * @param {{channelName: string, participants: string[], durationText: string, startedAt: Date}} meta
 * @param {string} question
 * @param {{inProgress?: boolean}} [opts]
 */
export async function answerQuestion(transcript, meta, question, { inProgress = false } = {}) {
  const header = `Channel: #${meta.channelName}\nStarted: ${meta.startedAt.toISOString()}\nDuration: ${meta.durationText}${inProgress ? ' (call still in progress)' : ''}\nParticipants: ${meta.participants.join(', ')}`;
  return callClaude({
    system: `${SYSTEM_PROMPT}
Answer the user's question using only the transcript. Quote short phrases and cite timestamps like [12:34] where helpful.
If the transcript doesn't contain the answer, say so plainly. Keep answers under 250 words and use Discord markdown.`,
    user: `${header}\n\n<transcript>\n${fitTranscript(transcript)}\n</transcript>\n\nQuestion: ${question}`,
    maxTokens: 800,
  });
}

/**
 * Summarize a transcript.
 * @param {string} transcript  lines like "[00:12] Alice: hello"
 * @param {{channelName: string, participants: string[], durationText: string}} meta
 */
export async function summarizeTranscript(transcript, meta) {
  const header = `Channel: #${meta.channelName}\nDuration: ${meta.durationText}\nParticipants: ${meta.participants.join(', ')}`;

  let body = transcript;
  // Very long calls: summarize chunks into dense notes first, then summarize the notes.
  if (transcript.length > MAX_CHARS_PER_REQUEST) {
    const chunks = chunkLines(transcript, MAX_CHARS_PER_REQUEST);
    const notes = [];
    for (const [i, chunk] of chunks.entries()) {
      notes.push(
        await callClaude({
          system: SYSTEM_PROMPT,
          user: `${header}\n\nThis is part ${i + 1} of ${chunks.length} of the transcript. Write dense bullet-point notes capturing every topic, point, decision, action item (with owner) and open question, keeping the timestamps.\n\n<transcript>\n${chunk}\n</transcript>`,
          maxTokens: 3000,
        }),
      );
    }
    body = notes.map((n, i) => `--- Notes for part ${i + 1} ---\n${n}`).join('\n\n');
  }

  const reply = await callClaude({
    system: SYSTEM_PROMPT,
    user: `${header}\n\n<transcript>\n${body}\n</transcript>\n\n${OUTPUT_SPEC}`,
  });

  try {
    return parseSummaryJson(reply);
  } catch {
    // Fall back to showing the raw reply rather than losing the summary.
    return { title: 'Voice call summary', summary: reply.slice(0, 3500), key_points: [], decisions: [], action_items: [], open_questions: [] };
  }
}
