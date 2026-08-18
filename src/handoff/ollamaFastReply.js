const OLLAMA_DEFAULT_URL = "http://127.0.0.1:11434";
const OPENCLAW_FALLBACK_TOKEN = "__OPENCLAW__";

function normalize(text) {
  return (text || "").trim().replace(/\s+/g, " ");
}

function sanitizeReply(text, maxChars) {
  let value = normalize(String(text || "").replace(/^\s*(assistant|bot)\s*:\s*/i, ""));

  if (!value) {
    return "";
  }

  if (value === OPENCLAW_FALLBACK_TOKEN) {
    return value;
  }

  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("“") && value.endsWith("”"))
  ) {
    value = value.slice(1, -1).trim();
  }

  if (["yes", "yeah", "yep", "no", "nope", "okay", "ok", "thanks", "you're welcome", "you’re welcome"].includes(value.toLowerCase())) {
    return OPENCLAW_FALLBACK_TOKEN;
  }

  if (value.length <= maxChars) {
    return value;
  }

  const clipped = value.slice(0, maxChars).trimEnd();
  const sentenceMatches = clipped.match(/(.+[.!?])(?:\s|$)/g);
  if (sentenceMatches?.length) {
    return sentenceMatches.join(" ").trim();
  }

  return `${clipped}…`;
}

class OllamaFastReplyPolicy {
  constructor({ logger, config }) {
    this.logger = logger;
    this.config = {
      ...config,
      url: config.url.replace(/\/+$/, ""),
    };
  }

  shouldHandle(transcript) {
    const text = normalize(transcript).toLowerCase();
    if (!text) {
      return false;
    }

    const compact = text.replace(/[“”"'.,!?;:()-]/g, "").trim();
    const wordCount = text.split(" ").filter(Boolean).length;
    const deepReasoningHints = [
      "walk me through",
      "step by step",
      "why is",
      "why does",
      "what caused",
      "root cause",
      "analyze",
      "investigate",
      "compare",
      "tradeoff",
      "explain why",
      "how does",
      "how do i fix",
      "how can i fix",
      "debug",
      "refactor",
      "architecture",
      "design",
    ];
    const technicalHints = [
      "error",
      "bug",
      "exception",
      "stack",
      "trace",
      "log",
      "api",
      "config",
      "gateway",
      "discord",
      "voice",
      "token",
      "session",
      "latency",
      "performance",
      "code",
      "script",
      "json",
      "node",
      "npm",
      "cli",
      "websocket",
      "tool",
      "command",
      "terminal",
    ];
    const toolOrExternalHints = [
      "set a reminder",
      "create a reminder",
      "reminder",
      "take a note",
      "create a note",
      "calendar",
      "schedule",
      "send a message",
      "send a text",
      "send an email",
      "search for",
      "look up",
      "browse",
      "browser",
      "website",
      "github",
      "pull request",
      "weather",
      "forecast",
      "what time is it",
      "what day is it",
      "what's the date",
      "whats the date",
      "latest news",
    ];

    if (wordCount > this.config.maxWords) {
      return false;
    }

    if (wordCount <= 2) {
      return false;
    }

    if (["ow", "oww", "ouch", "huh", "uh", "um", "hmm", "mm", "mhm", "huh?", "what?"].includes(compact)) {
      return false;
    }

    if (text.includes("?") || text.startsWith("who ") || text.startsWith("what ") || text.startsWith("when ") || text.startsWith("where ") || text.startsWith("which ")) {
      return false;
    }

    if (deepReasoningHints.some((hint) => text.includes(hint))) {
      return false;
    }

    if (technicalHints.some((hint) => text.includes(hint))) {
      return false;
    }

    if (toolOrExternalHints.some((hint) => text.includes(hint))) {
      return false;
    }

    return true;
  }

  async maybeBuildReply(transcript, username) {
    if (!this.shouldHandle(transcript)) {
      return null;
    }

    const startedAt = Date.now();

    try {
      const response = await fetch(`${this.config.url}/api/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(this.buildRequestBody({ transcript, username })),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Ollama returned HTTP ${response.status}: ${body.slice(0, 200)}`);
      }

      const data = await response.json();
      const reply = sanitizeReply(
        data?.message?.content || data?.response || "",
        this.config.maxReplyChars,
      );
      const elapsedMs = Date.now() - startedAt;

      if (!reply || reply === OPENCLAW_FALLBACK_TOKEN) {
        this.logger.info("ollama fast reply declined", {
          model: this.config.model,
          elapsedMs,
          reason: reply === OPENCLAW_FALLBACK_TOKEN ? "model-requested-openclaw" : "empty-reply",
        });
        return null;
      }

      this.logger.info("ollama fast reply", {
        model: this.config.model,
        elapsedMs,
        transcript,
        reply,
      });

      return reply;
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      this.logger.warn("ollama fast reply failed", {
        model: this.config.model,
        elapsedMs,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  buildRequestBody({ transcript, username }) {
    const speaker = username ? `${username}` : "user";

    return {
      model: this.config.model,
      stream: false,
      keep_alive: this.config.keepAlive,
      messages: [
        {
          role: "system",
          content: [
            "You are the fast conversational layer for a Discord voice bot.",
            "Reply as spoken dialogue, not written prose.",
            "Use one short natural sentence, or two only if truly necessary.",
            "Stay warm, direct, and natural.",
            "Do not use markdown, lists, speaker labels, stage directions, or filler.",
            "If the user is asking a factual question, a technical question, a tool request, or anything you are not highly confident about, do not guess.",
            `In those cases, reply with exactly ${OPENCLAW_FALLBACK_TOKEN}.`,
            "Never answer with a bare one-word acknowledgement unless the user is clearly just acknowledging you first.",
          ].join(" "),
        },
        {
          role: "user",
          content: `Discord voice transcript from ${speaker}:\n${normalize(transcript)}`,
        },
      ],
      options: {
        temperature: this.config.temperature,
        top_p: this.config.topP,
        num_predict: this.config.maxTokens,
        num_ctx: this.config.maxContextTokens,
      },
    };
  }

  static fromConfig(config, logger) {
    if (!config?.enabled) {
      return null;
    }

    logger.info("ollama fast replies enabled", {
      model: config.model,
      url: config.url,
      timeoutMs: config.timeoutMs,
      maxWords: config.maxWords,
    });

    return new OllamaFastReplyPolicy({ logger, config });
  }
}

module.exports = {
  OllamaFastReplyPolicy,
  OLLAMA_DEFAULT_URL,
};
