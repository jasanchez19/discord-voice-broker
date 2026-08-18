const crypto = require("node:crypto");

let gatewayRuntimePromise = null;

function buildGatewayUrl() {
  const explicit = process.env.OPENCLAW_GATEWAY_URL?.trim();
  if (explicit) {
    return explicit;
  }

  const port = process.env.OPENCLAW_GATEWAY_PORT?.trim() || "18789";
  return `ws://127.0.0.1:${port}`;
}

function buildGatewayToken() {
  const explicit = process.env.OPENCLAW_GATEWAY_TOKEN?.trim();
  if (explicit) {
    return explicit;
  }

  return undefined;
}

async function lazyImportGatewayRuntime() {
  if (!gatewayRuntimePromise) {
    const modulePath = pathToFileUrl(
      "/opt/homebrew/lib/node_modules/openclaw/dist/call-BjnDacVz.js",
    );
    gatewayRuntimePromise = import(modulePath.href);
  }

  return gatewayRuntimePromise;
}

function pathToFileUrl(filePath) {
  return new URL(`file://${filePath}`);
}

class OpenClawGatewayClient {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
  }

  async requestAgentReply({ transcript, username }) {
    const gateway = await lazyImportGatewayRuntime();
    const route = this.buildRoute({ transcript, username });
    const idempotencyKey = crypto.randomUUID();
    const startedAt = Date.now();

    this.logger.info("openclaw agent reply request", {
      username,
      route: route.kind,
      thinking: route.thinking,
      timeoutSeconds: route.timeoutSeconds,
      transcriptChars: transcript?.length || 0,
    });

    const result = await gateway.r({
      method: "agent",
      params: {
        message: route.message,
        sessionKey: this.config.sessionKey,
        agentId: this.config.agentId,
        thinking: route.thinking,
        deliver: false,
        timeout: route.timeoutSeconds,
        idempotencyKey,
      },
      expectFinal: true,
      timeoutMs: this.config.gatewayTimeoutMs,
      url: this.config.gatewayUrl,
      token: this.config.gatewayToken,
      clientName: "gateway-client",
      clientDisplayName: "Discord Voice Broker",
      mode: "backend",
      instanceId: this.config.instanceId,
    });

    const elapsedMs = Date.now() - startedAt;
    const payloads = result?.result?.payloads ?? [];
    const replyText = payloads
      .map((payload) => payload?.text)
      .filter((text) => typeof text === "string" && text.trim())
      .join("\n")
      .trim();

    this.logger.info("openclaw agent reply", {
      username,
      elapsedMs,
      replyText,
      route: route.kind,
      thinking: route.thinking,
    });

    return {
      replyText,
      elapsedMs,
      raw: result,
    };
  }

  buildRoute({ transcript, username }) {
    const speaker = username ? `${username}` : "user";
    const kind = this.classifyTranscript(transcript);
    const thinking = kind === "technical" ? this.config.deepThinking : this.config.fastThinking;
    const timeoutSeconds = kind === "technical" ? this.config.deepTimeoutSeconds : this.config.fastTimeoutSeconds;
    const instruction = kind === "technical"
      ? "Answer in a spoken, conversational way. Keep it concise, but include the key reason, answer, or next step."
      : "Give a short spoken reply, ideally one sentence unless two are truly needed. Be natural, direct, and brief.";

    return {
      kind,
      thinking,
      timeoutSeconds,
      message: [
        `Discord voice transcript from ${speaker}:`,
        transcript,
        "",
        instruction,
      ].join("\n"),
    };
  }

  classifyTranscript(transcript) {
    const text = (transcript || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!text) {
      return "fast";
    }

    const wordCount = text.split(" ").filter(Boolean).length;
    const lightweightConversationalHints = [
      "how often do you talk to people",
      "what were you wondering",
      "let's go back in",
      "lets go back in",
      "sorry no",
      "not guilty",
      "how are you",
      "can you hear me",
    ];
    const explicitDeepReasoningHints = [
      "walk me through",
      "step by step",
      "why is",
      "how does",
      "what is causing",
      "root cause",
      "debug",
      "investigate",
      "compare",
      "tradeoff",
      "explain why",
      "optimize",
      "architecture",
      "design",
      "refactor",
      "fix this",
    ];
    const technicalDomainHints = [
      "error",
      "bug",
      "stack",
      "trace",
      "log",
      "exception",
      "api",
      "endpoint",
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
    ];

    if (lightweightConversationalHints.some((hint) => text.includes(hint))) {
      return "fast";
    }

    if (explicitDeepReasoningHints.some((hint) => text.includes(hint))) {
      return "technical";
    }

    if (wordCount >= 18 && technicalDomainHints.some((hint) => text.includes(hint))) {
      return "technical";
    }

    return "fast";
  }

  static fromEnv(logger) {
    const enabled = ["1", "true", "yes", "on"].includes(
      (process.env.OPENCLAW_HANDOFF_ENABLED || "").toLowerCase(),
    );

    if (!enabled) {
      return null;
    }

    const sessionKey = process.env.OPENCLAW_SESSION_KEY?.trim();
    const agentId = process.env.OPENCLAW_AGENT_ID?.trim();

    if (!sessionKey && !agentId) {
      throw new Error(
        "When OPENCLAW_HANDOFF_ENABLED is set, provide OPENCLAW_SESSION_KEY or OPENCLAW_AGENT_ID.",
      );
    }

    const config = {
      gatewayUrl: buildGatewayUrl(),
      gatewayToken: buildGatewayToken(),
      sessionKey,
      agentId,
      fastThinking: process.env.OPENCLAW_AGENT_THINKING?.trim() || "off",
      deepThinking: process.env.OPENCLAW_AGENT_DEEP_THINKING?.trim() || "minimal",
      fastTimeoutSeconds: Number(process.env.OPENCLAW_AGENT_TIMEOUT_SECONDS || 20),
      deepTimeoutSeconds: Number(process.env.OPENCLAW_AGENT_DEEP_TIMEOUT_SECONDS || 45),
      gatewayTimeoutMs: Number(process.env.OPENCLAW_GATEWAY_TIMEOUT_MS || 90000),
      instanceId: process.env.OPENCLAW_BROKER_INSTANCE_ID?.trim() || "discord-voice-broker",
    };

    logger.info("openclaw handoff enabled", {
      gatewayUrl: config.gatewayUrl,
      sessionKey: config.sessionKey,
      agentId: config.agentId,
      fastThinking: config.fastThinking,
      deepThinking: config.deepThinking,
    });

    return new OpenClawGatewayClient(config, logger);
  }
}

module.exports = {
  OpenClawGatewayClient,
};
