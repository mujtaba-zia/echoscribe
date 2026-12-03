# 🎙️ EchoScribe

**A Discord bot that sits in your voice call, listens, and drops a clean summary in chat when you're done** — what the call was about, key points, decisions, action items (with owners), and open questions, plus the full timestamped transcript as a Markdown file.

```
/scribe start     → joins your voice channel and starts taking notes
/scribe status    → how long it's been recording, who's been transcribed
/scribe stop      → leaves and posts the summary
/scribe ask       → ask about the live call or a past one ("what did we decide about the launch?")
/scribe history   → list recent calls in this server
/scribe recap     → re-post a past call's summary and transcript
```

It also wraps up automatically when everyone leaves the channel.

## How it works

```
Discord voice (Opus, 48 kHz stereo, E2EE via DAVE)
        │  @discordjs/voice receiver — one stream per speaker
        ▼
 decode Opus → PCM → 16 kHz mono WAV, cut into chunks on silence
        │  transcribed in the background *while the call is happening*
        ▼
 speech-to-text (any OpenAI-compatible /audio/transcriptions API)
        │  "[mm:ss] Speaker: text" lines, merged per speaker
        ▼
 Claude → title, summary, key points, decisions, action items, open questions
        ▼
 Embed in the text channel + transcript .md attachment
```

Because each person's audio arrives on its own stream, speaker labels come for free — no diarization guesswork. Chunks are transcribed during the call, so the summary shows up a few seconds after `/scribe stop`.

## Requirements

| What | Why |
|---|---|
| **Node.js 22.12+** | Required by `@discordjs/voice` 0.19 |
| **A Discord application + bot token** | [Developer Portal](https://discord.com/developers/applications) |
| **A speech-to-text API key** | OpenAI (`whisper-1`), Groq (`whisper-large-v3-turbo`), or any OpenAI-compatible server (e.g. self-hosted faster-whisper) |
| **An Anthropic API key** | For the summaries ([console.anthropic.com](https://console.anthropic.com)) |

No FFmpeg and no native build tools needed — Opus decoding uses `opusscript` (WASM), and Discord's DAVE end-to-end encryption is handled by `@discordjs/voice` (it ships `@snazzah/davey`). DAVE has been mandatory for all Discord voice connections since March 1, 2026, so make sure you stay on `@discordjs/voice` ≥ 0.19.

## Setup

### 1. Create the bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
2. **Bot** tab → **Reset Token** → copy it (this is `DISCORD_TOKEN`).
3. **General Information** → copy the **Application ID** (this is `DISCORD_CLIENT_ID`).
4. No privileged intents are needed — leave Message Content / Server Members / Presence **off**.

### 2. Invite it to your server

Replace `YOUR_CLIENT_ID`:

```
https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot+applications.commands&permissions=1100800
```

`1100800` = View Channel, Send Messages, Embed Links, Attach Files, Connect.

### 3. Configure & run

```bash
git clone https://github.com/<you>/echoscribe.git
cd echoscribe
npm install
cp .env.example .env        # then fill in the keys
npm run deploy-commands     # registers /scribe (set DEV_GUILD_ID for instant updates while testing)
npm start
```

On startup it prints a voice dependency report — check that an Opus library and DAVE show up.

### Or run it with Docker

```bash
docker build -t echoscribe .
docker run -d --name echoscribe --env-file .env -v echoscribe-data:/app/data --restart unless-stopped echoscribe
```

(Run `npm run deploy-commands` once from your machine first to register the slash commands.)

## Configuration

All settings live in `.env` (see [`.env.example`](.env.example)):

| Variable | Default | Notes |
|---|---|---|
| `TRANSCRIBE_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible endpoint |
| `TRANSCRIBE_MODEL` | `whisper-1` | |
| `TRANSCRIBE_LANGUAGE` | auto | ISO code like `en` improves accuracy |
| `TRANSCRIBE_CONCURRENCY` | `3` | Parallel transcription requests |
| `SUMMARY_MODEL` | `claude-sonnet-5-5` | |
| `SILENCE_MS` | `1200` | Pause length that closes a speech chunk |
| `MIN_SEGMENT_MS` | `600` | Ignore coughs and blips |
| `MAX_SEGMENT_SECONDS` | `30` | Long monologues are split into pieces |
| `AUTO_LEAVE_SECONDS` | `60` | Wrap up after the channel is empty this long |
| `DATA_DIR` | `./data` | Where past calls (summary + transcript JSON) are saved |

## Privacy & consent

Recording people has legal implications in many places (some require everyone's consent). EchoScribe announces itself in chat when it starts, shows up in the voice channel member list, and never stores audio on disk — chunks are held in memory only until they're transcribed. Transcripts and summaries of finished calls are saved as JSON under `DATA_DIR` so `/scribe ask`, `history` and `recap` work; delete that folder to wipe them. Transcripts and summaries are sent to the speech-to-text provider and to Anthropic. Tell people before you record them.

## Development

```bash
npm test     # unit tests for audio conversion, formatting, parsing (no Discord or API keys needed)
```

```
src/
  index.js            Discord client, slash commands, auto-leave, posting results
  session.js          One recording: per-speaker receive, chunking, background transcription
  audio.js            PCM downmix/resample, WAV encoding, RMS level
  transcribe.js       Speech-to-text client + Whisper hallucination filter
  summarize.js        Summaries + Q&A via Claude (map-reduce for very long calls)
  storage.js          Saves past calls as JSON files
  format.js           Transcript text/Markdown and the Discord embed
  commands.js         /scribe definition
  deploy-commands.js  Registers slash commands
```

## Roadmap

- [ ] Live captions channel (post lines as they're transcribed)
- [x] `/scribe ask <question>` — ask questions about the current or a past call
- [x] Save past calls (`/scribe history`, `/scribe recap`)
- [ ] Search across all past calls
- [ ] Per-server settings (summary language, auto-join, where to post)
- [ ] Local Whisper option for fully self-hosted transcription
- [x] Dockerfile
- [ ] One-click deploy (Railway / Fly.io)

## Caveats

Discord doesn't officially document receiving voice audio, so `@discordjs/voice` can't guarantee it stays stable — if receiving breaks after a Discord change, update `@discordjs/voice` first.

## License

MIT
