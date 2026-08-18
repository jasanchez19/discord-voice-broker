const fs = require("node:fs/promises");

const { getConfig } = require("./config");
const { createLogger } = require("./logging");
const { WhisperCliTranscriber } = require("./transcription/whisperCli");
const { UtteranceHandoff } = require("./handoff/utteranceHandoff");
const { OpenClawGatewayClient } = require("./handoff/openclawGatewayClient");
const { FastReplyPolicy } = require("./handoff/fastReply");
const { OllamaFastReplyPolicy } = require("./handoff/ollamaFastReply");
const { DiscordVoiceBroker } = require("./discord/brokerClient");

async function main() {
  const config = getConfig();
  const logger = createLogger(config.logLevel);

  await fs.mkdir(config.capture.tempRoot, { recursive: true });

  const transcriber = new WhisperCliTranscriber(config.whisper, logger);
  transcriber.assertAvailable();

  const openclawClient = OpenClawGatewayClient.fromEnv(logger);

  const handoff = new UtteranceHandoff({
    logger,
    enableReplyStub: config.broker.enableReplyStub,
    openclawClient,
    fastReplyPolicy: new FastReplyPolicy(logger),
    llmFastReplyPolicy: OllamaFastReplyPolicy.fromConfig(config.broker.ollamaFastReplies, logger),
  });

  const broker = new DiscordVoiceBroker({
    config: {
      ...config.discord,
      ...config.capture,
      ...config.broker,
    },
    logger,
    transcriber,
    handoff,
  });

  const shutdown = async (signal) => {
    logger.info("shutting down", { signal });
    await broker.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await broker.start();
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${new Date().toISOString()} ERROR broker startup failed ${message}`);
  process.exit(1);
});
