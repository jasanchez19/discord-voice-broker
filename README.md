# Discord Voice Broker

A local-first Discord voice pipeline for macOS. It joins a configured voice channel as a bot, captures per-user packets, segments utterances, transcribes them through a local Whisper CLI, and routes the text through low-latency or agent-backed response paths.

## What it demonstrates

- Joins one configured Discord voice channel with a bot token.
- Receives Discord voice audio with `@discordjs/voice`.
- Builds utterances from incoming packet activity with a small energy gate.
- Converts Discord PCM to mono 16 kHz WAV locally.
- Transcribes via installed `whisper` CLI using `base` by default.
- Logs transcripts clearly and can route short conversational turns through local Ollama first, with OpenClaw as fallback for deeper or tool-oriented requests.
- Can synthesize OpenClaw replies back into the same Discord voice connection with macOS `say`.
- Uses bounded timeouts, temporary-file cleanup, graceful shutdown handling, and an offline reply stub when agent handoff is disabled.

## Project layout

- `src/index.js`: process bootstrap and shutdown handling.
- `src/discord/brokerClient.js`: Discord login, guild/channel resolution, voice connection, and capture session lifecycle.
- `src/audio/captureSession.js`: per-user capture, utterance assembly, and transcription trigger.
- `src/audio/pcm.js`: PCM RMS measurement and WAV conversion utilities.
- `src/transcription/whisperCli.js`: local `whisper` CLI wrapper.
- `src/handoff/utteranceHandoff.js`: transcript router for rule-based fast replies, local Ollama replies, and OpenClaw fallback.
- `src/handoff/ollamaFastReply.js`: low-latency local Ollama reply path for short conversational turns.
- `src/handoff/openclawGatewayClient.js`: local Gateway handoff client for agent replies.
- `scripts/smoke-test.js`: local self-check for WAV generation and Whisper availability.

## Prerequisites

- macOS with Node.js 22 or newer.
- A Discord bot token with permission to connect to the target guild and voice channel.
- Installed local `whisper` CLI available on `PATH`.
- FFmpeg is not required for this first pass because WAV conversion is handled in-process.

## Setup

1. Install dependencies:

```bash
npm install
```

2. Copy the environment file and fill in your bot/channel configuration:

```bash
cp .env.example .env
```

3. Set at least:

- `DISCORD_BOT_TOKEN`
- `DISCORD_GUILD_ID` or `DISCORD_GUILD_NAME`
- `DISCORD_VOICE_CHANNEL_ID` or `DISCORD_VOICE_CHANNEL_NAME`

## Run

With a local `.env` file:

```bash
npm run start:env
```

Or with exported environment variables:

```bash
npm start
```

Expected startup flow:

1. The broker validates configuration.
2. It checks that `whisper` is callable.
3. It logs into Discord and joins the configured voice channel.
4. As users speak, utterances are captured, transcribed, and logged.

Example log lines:

```text
2026-04-10T12:00:00.000Z INFO voice connection ready {"guildName":"Example","channelName":"General"}
2026-04-10T12:00:05.000Z INFO captured utterance {"userId":"123","username":"alice","utteranceMs":1840}
2026-04-10T12:00:07.000Z INFO transcript {"userId":"123","username":"alice","transcript":"hello there","utteranceMs":1840}
```

## Environment variables

Discord:

- `DISCORD_BOT_TOKEN`: bot token.
- `DISCORD_GUILD_ID`: target guild id.
- `DISCORD_VOICE_CHANNEL_ID`: target voice channel id.
- `DISCORD_GUILD_NAME`: optional name-based lookup if id is omitted.
- `DISCORD_VOICE_CHANNEL_NAME`: optional name-based lookup if id is omitted.

Whisper:

- `WHISPER_BINARY`: whisper executable name or absolute path. Default: `whisper`
- `WHISPER_MODEL`: model name passed to whisper. Default: `base`
- `WHISPER_LANGUAGE`: optional language hint.
- `WHISPER_OUTPUT_DIR`: optional directory for whisper text outputs.

Capture and segmentation:

- `BROKER_PACKET_SILENCE_MS`: packet-gap threshold that closes an utterance. Default: `900`
- `BROKER_MIN_UTTERANCE_MS`: discard anything shorter than this. Default: `500`
- `BROKER_MAX_UTTERANCE_MS`: force-close very long turns. Default: `15000`
- `BROKER_ENERGY_THRESHOLD`: RMS threshold for first-frame gating. Default: `450`
- `BROKER_TRAILING_GRACE_MS`: short grace window for above-threshold frames. Default: `200`
- `BROKER_KEEP_AUDIO`: keep generated WAV files when set truthy.
- `BROKER_KEEP_TRANSCRIPTS`: keep generated transcript files when set truthy.

Behavior and logging:

- `BROKER_ENABLE_REPLY_STUB`: when truthy, logs a placeholder echo response after transcription.
- `BROKER_VOICE_REPLY_MODE`: set to `say` to synthesize replies back into Discord voice. Default: `none`
- `BROKER_TTS_COMMAND`: TTS binary to invoke. Default: `say`
- `BROKER_TTS_VOICE`: optional macOS voice name passed to `say -v`
- `BROKER_OLLAMA_FAST_REPLIES`: enable fast local conversational replies. Default: `true`
- `BROKER_OLLAMA_URL`: Ollama base URL. Default: `http://127.0.0.1:11434`
- `BROKER_OLLAMA_MODEL`: local model for quick replies. Default: `qwen2.5:3b`
- `BROKER_OLLAMA_TIMEOUT_MS`: local reply timeout before fallback. Default: `2200`
- `BROKER_OLLAMA_KEEP_ALIVE`: Ollama keep-alive hint. Default: `30m`
- `BROKER_OLLAMA_TEMPERATURE`: local reply temperature. Default: `0.2`
- `BROKER_OLLAMA_TOP_P`: local reply top-p. Default: `0.9`
- `BROKER_OLLAMA_MAX_TOKENS`: max generated reply tokens. Default: `36`
- `BROKER_OLLAMA_MAX_CONTEXT_TOKENS`: context window for fast replies. Default: `256`
- `BROKER_OLLAMA_MAX_REPLY_CHARS`: trims long local replies. Default: `180`
- `BROKER_OLLAMA_MAX_WORDS`: skip Ollama when a transcript is longer than this. Default: `24`
- `OPENCLAW_HANDOFF_ENABLED`: enable local OpenClaw gateway handoff.
- `OPENCLAW_GATEWAY_URL`: local gateway URL. Default: `ws://127.0.0.1:18789`
- `OPENCLAW_GATEWAY_TOKEN`: gateway token if not already exported in env.
- `OPENCLAW_SESSION_KEY`: existing OpenClaw session key to route replies into.
- `OPENCLAW_AGENT_ID`: optional agent id when not targeting an existing session key.
- `OPENCLAW_AGENT_THINKING`: thinking level for fast spoken requests. Default: `off`
- `OPENCLAW_AGENT_DEEP_THINKING`: thinking level for deeper requests. Default: `minimal`
- `OPENCLAW_AGENT_TIMEOUT_SECONDS`: fast-route agent timeout in seconds. Default: `20`
- `OPENCLAW_AGENT_DEEP_TIMEOUT_SECONDS`: deep-route agent timeout in seconds. Default: `45`
- `OPENCLAW_GATEWAY_TIMEOUT_MS`: websocket request timeout. Default: `90000`
- `LOG_LEVEL`: `debug`, `info`, `warn`, or `error`

## Architecture

The capture path is intentionally split into three layers:

1. Discord ingress: joins voice and creates one capture session per speaking user.
2. Utterance processing: accumulates user PCM until packet inactivity suggests an utterance boundary, then writes a temporary WAV and runs Whisper.
3. Handoff layer: receives `{ userId, username, transcript, utteranceMs, audioFilePath, transcriptPath }`, answers obvious greetings locally, sends short conversational turns to Ollama, and falls back to OpenClaw for deeper, technical, or tool-oriented requests.

This first pass does not perform speaker diarization beyond Discord user identity. With OpenClaw handoff plus `BROKER_VOICE_REPLY_MODE=say`, replies can now be synthesized locally and played back into the same Discord voice connection under the bot identity.

## Verification

Basic self-check:

```bash
npm run smoke-test
npm test
```

This verifies:

- `whisper` is callable
- the repo can generate a valid mono 16 kHz WAV from synthetic PCM

Optional heavier check:

```bash
SMOKE_TEST_RUN_WHISPER=1 npm run smoke-test
```

That path also invokes Whisper on a generated sine wave file to confirm end-to-end CLI execution.

## Known limitations

- Discord receive audio depends on users actively transmitting packets. Internal pauses are approximated from packet gaps, not a full VAD model.
- The in-process PCM downsampling is intentionally simple and production-safe, but not studio-grade resampling.
- The broker assumes one configured voice channel and does not yet reconnect across every Discord edge case.
- Reply playback currently uses macOS `say`, so live spoken replies require running the broker on macOS.
- The bot must have the correct guild permissions and voice access configured in Discord.

## Security

Bot and gateway tokens belong in `.env` or a secret manager and are never logged intentionally. See `SECURITY.md` for vulnerability reporting.

## License

MIT
