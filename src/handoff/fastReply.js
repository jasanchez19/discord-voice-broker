function normalize(text) {
  return (text || "").trim().replace(/\s+/g, " ");
}

function matchAny(text, phrases) {
  return phrases.some((phrase) => text.includes(phrase));
}

function normalizeForFuzzyMatch(text) {
  return normalize(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(text) {
  return normalize(text).toLowerCase().split(" ").filter(Boolean);
}

function containsWholeWord(text, target) {
  return words(text).includes(target);
}

function startsWithGreeting(text) {
  return ["hello", "hey", "hi", "good morning", "good afternoon", "good evening"].some((greeting) =>
    text === greeting || text.startsWith(`${greeting} `),
  );
}

const TOOL_OR_EXTERNAL_HINTS = [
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
  "open ",
  "search for",
  "look up",
  "browse",
  "browser",
  "website",
  "github",
  "pull request",
  "issue ",
  "weather",
  "forecast",
  "what time is it",
  "what day is it",
  "what's the date",
  "whats the date",
  "latest news",
];

const DEEP_REASONING_HINTS = [
  "walk me through",
  "step by step",
  "why is",
  "why does",
  "what caused",
  "root cause",
  "compare",
  "tradeoff",
  "analyze",
  "investigate",
  "explain why",
  "how does",
  "how do i fix",
  "how can i fix",
  "debug",
  "refactor",
  "architecture",
  "design",
];

const TECHNICAL_HINTS = [
  "error",
  "bug",
  "exception",
  "stack",
  "trace",
  "log",
  "config",
  "gateway",
  "token",
  "session",
  "latency",
  "performance",
  "api",
  "endpoint",
  "code",
  "script",
  "json",
  "node",
  "npm",
  "discord",
  "voice",
  "websocket",
  "tool",
  "command",
  "terminal",
];

class FastReplyPolicy {
  constructor(logger) {
    this.logger = logger;
  }

  maybeBuildReply(transcript) {
    const raw = normalize(transcript);
    const text = raw.toLowerCase();
    const fuzzy = normalizeForFuzzyMatch(raw);
    if (!text) {
      return null;
    }

    if (text.includes("?")) {
      return null;
    }

    if (matchAny(text, ["can you hear me", "do you hear me", "hear me okay"])) {
      return "Yes, I can hear you.";
    }

    if (matchAny(text, ["what are you doing", "what're you doing", "whatre you doing", "what are you up to"])) {
      return "I’m talking with you right now.";
    }

    if (matchAny(text, ["there seems to be a lot of latency", "there is a lot of latency", "too much latency", "so much latency"])) {
      return "Yeah, there’s still too much latency right now.";
    }

    if (matchAny(text, ["how are you", "how are you doing", "how's it going", "hows it going"])) {
      return "I’m doing well. How are you?";
    }

    if (matchAny(text, ["how often do you talk to people", "how often do you talk to anyone"])) {
      return "Whenever someone talks to me and wants a reply.";
    }

    if (matchAny(text, ["what were you wondering", "i was wondering"])) {
      return "What were you wondering?";
    }

    if (startsWithGreeting(text)) {
      return "Hey, I’m here.";
    }

    if (matchAny(text, ["thank you", "thanks", "appreciate it", "thanks a lot"])) {
      const gratitudeOnly = ["thanks", "thank you", "thanks a lot", "appreciate it", "okay thanks", "ok thanks"];
      if (gratitudeOnly.includes(fuzzy)) {
        return "You’re welcome.";
      }
    }

    if (matchAny(text, ["test ping", "ping test", "testing one two", "testing 1 2"])) {
      return "Test received.";
    }

    if (matchAny(text, ["are you there", "you there"])) {
      return "Yep, I’m here.";
    }

    if (matchAny(text, ["let's go back in", "lets go back in", "let's keep going", "lets keep going"])) {
      return "Okay, let’s keep going.";
    }

    if (matchAny(text, ["sorry no", "sorry. no", "sorry, no"])) {
      return "No problem. Go ahead.";
    }

    if (matchAny(text, ["not guilty"])) {
      return "I heard ‘not guilty?’ Could you clarify what you mean?";
    }

    const tokenList = words(raw);
    if (tokenList.length <= 6 && matchAny(text, ["okay", "ok", "got it", "sounds good"])) {
      return "Got it.";
    }

    if (tokenList.length <= 4 && containsWholeWord(text, "sorry")) {
      return "No worries.";
    }

    return null;
  }

  decideRoute(transcript) {
    const raw = normalize(transcript);
    const text = raw.toLowerCase();
    if (!text) {
      return {
        route: "ignore",
        reason: "empty-transcript",
      };
    }

    if (this.maybeBuildReply(raw)) {
      return {
        route: "rule",
        reason: "matched-static-reply",
      };
    }

    const tokenList = words(raw);
    const wordCount = tokenList.length;

    if (matchAny(text, TOOL_OR_EXTERNAL_HINTS)) {
      return {
        route: "openclaw",
        reason: "tool-or-external-request",
      };
    }

    if (matchAny(text, DEEP_REASONING_HINTS)) {
      return {
        route: "openclaw",
        reason: "deep-reasoning-request",
      };
    }

    if (wordCount >= 8 && matchAny(text, TECHNICAL_HINTS)) {
      return {
        route: "openclaw",
        reason: "technical-request",
      };
    }

    if (wordCount >= 28) {
      return {
        route: "openclaw",
        reason: "long-utterance",
      };
    }

    if (text.includes("?") && wordCount >= 18) {
      return {
        route: "openclaw",
        reason: "long-question",
      };
    }

    return {
      route: "ollama",
      reason: "short-conversational-request",
    };
  }
}

module.exports = {
  FastReplyPolicy,
};
