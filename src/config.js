const os = require("node:os");
const path = require("node:path");
const { OLLAMA_DEFAULT_URL } = require("./handoff/ollamaFastReply");

function numberFromEnv(name, fallback) {
  const value = process.env[name];
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be a number.`);
  }

  return parsed;
}

function booleanFromEnv(name, fallback = false) {
  const value = process.env[name];
  if (value == null || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function stringFromEnv(name) {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

function getConfig() {
  const token = stringFromEnv("DISCORD_BOT_TOKEN");
  const guildId = stringFromEnv("DISCORD_GUILD_ID");
  const voiceChannelId = stringFromEnv("DISCORD_VOICE_CHANNEL_ID");
  const guildName = stringFromEnv("DISCORD_GUILD_NAME");
  const voiceChannelName = stringFromEnv("DISCORD_VOICE_CHANNEL_NAME");

  if (!token) {
    throw new Error("DISCORD_BOT_TOKEN is required.");
  }

  if (!guildId && !guildName) {
    throw new Error("Set DISCORD_GUILD_ID or DISCORD_GUILD_NAME.");
  }

  if (!voiceChannelId && !voiceChannelName) {
    throw new Error("Set DISCORD_VOICE_CHANNEL_ID or DISCORD_VOICE_CHANNEL_NAME.");
  }

  const tempRoot = path.join(os.tmpdir(), "discord-voice-broker");

  return {
    discord: {
      token,
      guildId,
      voiceChannelId,
      guildName,
      voiceChannelName,
    },
    whisper: {
      binary: stringFromEnv("WHISPER_BINARY") || "whisper",
      model: stringFromEnv("WHISPER_MODEL") || "base",
      language: stringFromEnv("WHISPER_LANGUAGE"),
      outputDir: stringFromEnv("WHISPER_OUTPUT_DIR") || tempRoot,
    },
    capture: {
      packetSilenceMs: numberFromEnv("BROKER_PACKET_SILENCE_MS", 900),
      minUtteranceMs: numberFromEnv("BROKER_MIN_UTTERANCE_MS", 500),
      maxUtteranceMs: numberFromEnv("BROKER_MAX_UTTERANCE_MS", 15000),
      energyThreshold: numberFromEnv("BROKER_ENERGY_THRESHOLD", 450),
      trailingGraceMs: numberFromEnv("BROKER_TRAILING_GRACE_MS", 200),
      keepAudio: booleanFromEnv("BROKER_KEEP_AUDIO", false),
      keepTranscripts: booleanFromEnv("BROKER_KEEP_TRANSCRIPTS", false),
      tempRoot,
    },
    broker: {
      enableReplyStub: booleanFromEnv("BROKER_ENABLE_REPLY_STUB", false),
      voiceReplyMode: stringFromEnv("BROKER_VOICE_REPLY_MODE") || "none",
      ttsCommand: stringFromEnv("BROKER_TTS_COMMAND"),
      ttsVoice: stringFromEnv("BROKER_TTS_VOICE"),
      ollamaFastReplies: {
        enabled: booleanFromEnv("BROKER_OLLAMA_FAST_REPLIES", true),
        url: stringFromEnv("BROKER_OLLAMA_URL") || OLLAMA_DEFAULT_URL,
        model: stringFromEnv("BROKER_OLLAMA_MODEL") || "qwen2.5:3b",
        timeoutMs: numberFromEnv("BROKER_OLLAMA_TIMEOUT_MS", 2200),
        keepAlive: stringFromEnv("BROKER_OLLAMA_KEEP_ALIVE") || "30m",
        temperature: numberFromEnv("BROKER_OLLAMA_TEMPERATURE", 0.2),
        topP: numberFromEnv("BROKER_OLLAMA_TOP_P", 0.9),
        maxTokens: numberFromEnv("BROKER_OLLAMA_MAX_TOKENS", 36),
        maxContextTokens: numberFromEnv("BROKER_OLLAMA_MAX_CONTEXT_TOKENS", 256),
        maxReplyChars: numberFromEnv("BROKER_OLLAMA_MAX_REPLY_CHARS", 180),
        maxWords: numberFromEnv("BROKER_OLLAMA_MAX_WORDS", 24),
      },
    },
    logLevel: stringFromEnv("LOG_LEVEL") || "info",
  };
}

module.exports = {
  getConfig,
};
