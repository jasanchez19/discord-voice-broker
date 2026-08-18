const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const prism = require("prism-media");
const { EndBehaviorType } = require("@discordjs/voice");

const { calculateRmsStereo16, writeStereoPcmAsMonoWav } = require("./pcm");

function safeTimestamp() {
  return new Date().toISOString().replaceAll(":", "-");
}

class UserCaptureSession {
  constructor({
    receiver,
    userId,
    username,
    transcriber,
    handoff,
    config,
    logger,
    onStreamClosed,
  }) {
    this.receiver = receiver;
    this.userId = userId;
    this.username = username;
    this.transcriber = transcriber;
    this.handoff = handoff;
    this.config = config;
    this.logger = logger;
    this.onStreamClosed = onStreamClosed;

    this.decoder = null;
    this.subscription = null;
    this.segmentBuffers = [];
    this.segmentStartedAt = 0;
    this.lastActiveAt = 0;
    this.lastAboveThresholdAt = 0;
    this.finalizeTimer = null;
    this.processing = Promise.resolve();
    this.finalizing = false;
    this.pendingSpeechStartAt = 0;
    this.preRollBuffers = [];
  }

  start() {
    if (this.isRunning()) {
      this.logger.info("capture session already running", {
        userId: this.userId,
        username: this.username,
      });
      return;
    }

    this.logger.info("capture session subscribe", {
      userId: this.userId,
      username: this.username,
    });

    this.subscription = this.receiver.subscribe(this.userId, {
      end: {
        behavior: EndBehaviorType.AfterInactivity,
        duration: Math.max(this.config.packetSilenceMs * 2, 2000),
      },
    });

    this.decoder = new prism.opus.Decoder({
      rate: 48000,
      channels: 2,
      frameSize: 960,
    });

    this.subscription.pipe(this.decoder);

    this.subscription.on("data", (chunk) => {
      this.logger.debug("opus packet", {
        userId: this.userId,
        username: this.username,
        bytes: chunk.length,
      });
    });

    this.decoder.on("data", (chunk) => {
      this.logger.debug("pcm chunk", {
        userId: this.userId,
        username: this.username,
        bytes: chunk.length,
      });
      this.onPcmChunk(chunk);
    });

    this.decoder.on("error", (error) => {
      this.logger.error("pcm decoder error", {
        userId: this.userId,
        username: this.username,
        error: error.message,
      });
    });

    this.subscription.on("close", () => {
      this.logger.debug("voice subscription closed", {
        userId: this.userId,
        username: this.username,
      });
      this.subscription = null;
      this.decoder = null;
      this.onStreamClosed?.(this.userId);
      this.scheduleFinalize(50);
    });

    this.subscription.on("error", (error) => {
      this.logger.error("voice subscription error", {
        userId: this.userId,
        username: this.username,
        error: error.message,
      });
      this.subscription = null;
      this.decoder = null;
      this.onStreamClosed?.(this.userId);
      this.scheduleFinalize(50);
    });
  }

  isRunning() {
    return Boolean(this.subscription) && !this.subscription.destroyed;
  }

  async stop() {
    clearTimeout(this.finalizeTimer);
    this.finalizeTimer = null;

    if (this.subscription && !this.subscription.destroyed) {
      this.subscription.destroy();
    }

    if (this.decoder) {
      this.decoder.removeAllListeners();
    }

    await this.processing.catch(() => {});
  }

  onPcmChunk(chunk) {
    const now = Date.now();
    const rms = calculateRmsStereo16(chunk);
    const aboveThreshold = rms >= this.config.energyThreshold;

    this.logger.debug("pcm rms", {
      userId: this.userId,
      username: this.username,
      rms,
      threshold: this.config.energyThreshold,
      aboveThreshold,
    });

    if (!this.segmentStartedAt) {
      this.preRollBuffers.push(Buffer.from(chunk));
      if (this.preRollBuffers.length > 8) {
        this.preRollBuffers.shift();
      }

      if (!aboveThreshold) {
        this.pendingSpeechStartAt = 0;
        return;
      }

      if (!this.pendingSpeechStartAt) {
        this.pendingSpeechStartAt = now;
        return;
      }

      if (now - this.pendingSpeechStartAt < 80) {
        return;
      }

      this.segmentStartedAt = this.pendingSpeechStartAt;
      this.segmentBuffers.push(...this.preRollBuffers);
      this.preRollBuffers = [];
      this.logger.debug("utterance started", {
        userId: this.userId,
        username: this.username,
      });
    }

    this.segmentBuffers.push(Buffer.from(chunk));
    this.lastActiveAt = now;

    if (aboveThreshold) {
      this.lastAboveThresholdAt = now;
    }

    const utteranceAge = now - this.segmentStartedAt;
    if (utteranceAge >= this.config.maxUtteranceMs) {
      this.scheduleFinalize(0);
      return;
    }

    this.scheduleFinalize(this.config.packetSilenceMs);
  }

  scheduleFinalize(delayMs) {
    clearTimeout(this.finalizeTimer);
    this.finalizeTimer = setTimeout(() => {
      this.maybeFinalize();
    }, delayMs);
  }

  maybeFinalize() {
    if (this.finalizing) {
      return;
    }

    if (!this.segmentStartedAt || this.segmentBuffers.length === 0) {
      return;
    }

    this.finalizing = true;

    const now = Date.now();
    const idleMs = now - this.lastActiveAt;
    const aboveThresholdRecently =
      this.lastAboveThresholdAt && now - this.lastAboveThresholdAt <= this.config.trailingGraceMs;

    if (idleMs < this.config.packetSilenceMs && aboveThresholdRecently) {
      this.finalizing = false;
      this.scheduleFinalize(this.config.packetSilenceMs - idleMs);
      return;
    }

    const utteranceMs = this.lastActiveAt - this.segmentStartedAt;
    if (utteranceMs < this.config.minUtteranceMs) {
      this.logger.debug("discarding short utterance", {
        userId: this.userId,
        username: this.username,
        utteranceMs,
      });
      this.resetSegment();
      this.finalizing = false;
      return;
    }

    const pcmBuffer = Buffer.concat(this.segmentBuffers);
    this.resetSegment();
    this.processing = this.processing
      .then(() =>
        this.processUtterance({
          pcmBuffer,
          utteranceMs,
        }),
      )
      .finally(() => {
        this.finalizing = false;
      });
  }

  resetSegment() {
    this.segmentBuffers = [];
    this.segmentStartedAt = 0;
    this.lastActiveAt = 0;
    this.lastAboveThresholdAt = 0;
    this.pendingSpeechStartAt = 0;
    this.preRollBuffers = [];
  }

  async processUtterance({ pcmBuffer, utteranceMs }) {
    const slug = this.username.replace(/[^a-z0-9_-]/gi, "_").toLowerCase() || this.userId;
    const workingDir = path.join(this.config.tempRoot || os.tmpdir(), safeTimestamp());
    const audioFilePath = path.join(workingDir, `${slug}-${this.userId}.wav`);

    await fs.mkdir(workingDir, { recursive: true });
    await writeStereoPcmAsMonoWav(pcmBuffer, audioFilePath);

    this.logger.info("captured utterance", {
      userId: this.userId,
      username: this.username,
      utteranceMs,
      audioFilePath,
    });

    try {
      const { transcript, transcriptPath } = await this.transcriber.transcribe(audioFilePath);

      await this.handoff.handleTranscription({
        userId: this.userId,
        username: this.username,
        transcript,
        utteranceMs,
        audioFilePath,
        transcriptPath,
      });

      if (!this.config.keepTranscripts && transcriptPath) {
        await fs.rm(transcriptPath, { force: true });
      }
    } catch (error) {
      this.logger.error("transcription failed", {
        userId: this.userId,
        username: this.username,
        error: error.message,
      });
    } finally {
      if (!this.config.keepAudio) {
        await fs.rm(audioFilePath, { force: true });
      }

      if (!this.config.keepAudio && !this.config.keepTranscripts) {
        await fs.rm(workingDir, { recursive: true, force: true });
      }
    }
  }
}

module.exports = {
  UserCaptureSession,
};
