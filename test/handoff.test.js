const test = require("node:test");
const assert = require("node:assert/strict");

const { FastReplyPolicy } = require("../src/handoff/fastReply");
const { OllamaFastReplyPolicy } = require("../src/handoff/ollamaFastReply");
const { UtteranceHandoff } = require("../src/handoff/utteranceHandoff");

function createLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

test("fast reply policy routes short conversational turns to ollama", () => {
  const policy = new FastReplyPolicy(createLogger());

  assert.deepEqual(policy.decideRoute("tell me something fun"), {
    route: "ollama",
    reason: "short-conversational-request",
  });
});

test("fast reply policy routes technical requests to openclaw", () => {
  const policy = new FastReplyPolicy(createLogger());

  assert.equal(
    policy.decideRoute("can you debug this discord voice config error for me").route,
    "openclaw",
  );
});

test("ollama fast reply policy skips tool and current-fact requests", () => {
  const policy = new OllamaFastReplyPolicy({
    logger: createLogger(),
    config: {
      enabled: true,
      url: "http://127.0.0.1:11434",
      model: "qwen2.5:3b",
      timeoutMs: 2200,
      keepAlive: "30m",
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 36,
      maxContextTokens: 256,
      maxReplyChars: 180,
      maxWords: 24,
    },
  });

  assert.equal(policy.shouldHandle("tell me a joke"), true);
  assert.equal(policy.shouldHandle("what time is it right now"), false);
  assert.equal(policy.shouldHandle("can you debug this config error"), false);
});

test("utterance handoff uses local llm fast path before openclaw", async () => {
  let llmCalls = 0;
  let openclawCalls = 0;
  const spoken = [];

  const handoff = new UtteranceHandoff({
    logger: createLogger(),
    fastReplyPolicy: new FastReplyPolicy(createLogger()),
    llmFastReplyPolicy: {
      async maybeBuildReply() {
        llmCalls += 1;
        return "Sure, here's a quick joke.";
      },
    },
    openclawClient: {
      async requestAgentReply() {
        openclawCalls += 1;
        return { replyText: "OpenClaw reply", elapsedMs: 10 };
      },
    },
    replySpeaker: async (text, context) => {
      spoken.push({ text, context });
    },
  });

  await handoff.handleTranscription({
    userId: "1",
    username: "alice",
    transcript: "tell me something fun",
    utteranceMs: 1000,
  });

  assert.equal(llmCalls, 1);
  assert.equal(openclawCalls, 0);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].context.route, "fast-local-llm");
});

test("utterance handoff bypasses local llm for technical requests and falls back to openclaw", async () => {
  let llmCalls = 0;
  let openclawCalls = 0;
  const spoken = [];

  const handoff = new UtteranceHandoff({
    logger: createLogger(),
    fastReplyPolicy: new FastReplyPolicy(createLogger()),
    llmFastReplyPolicy: {
      async maybeBuildReply() {
        llmCalls += 1;
        return "This should not be used.";
      },
    },
    openclawClient: {
      async requestAgentReply() {
        openclawCalls += 1;
        return { replyText: "Let's dig into that config error.", elapsedMs: 10 };
      },
    },
    replySpeaker: async (text, context) => {
      spoken.push({ text, context });
    },
  });

  await handoff.handleTranscription({
    userId: "1",
    username: "alice",
    transcript: "can you debug this discord voice config error for me",
    utteranceMs: 1000,
  });

  assert.equal(llmCalls, 0);
  assert.equal(openclawCalls, 1);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].context.route, "openclaw");
});
