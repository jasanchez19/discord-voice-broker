const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Readable } = require("node:stream");
const {
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  StreamType,
} = require("@discordjs/voice");

const execFileAsync = promisify(execFile);

function parseWavePcm(buffer) {
  if (buffer.subarray(0, 4).toString("ascii") !== "RIFF" || buffer.subarray(8, 12).toString("ascii") !== "WAVE") {
    throw new Error("Generated TTS file is not a WAVE file.");
  }

  let offset = 12;
  let format = null;
  let pcm = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;

    if (chunkEnd > buffer.length) {
      throw new Error("Generated TTS file has a truncated WAVE chunk.");
    }

    if (chunkId === "fmt ") {
      format = {
        audioFormat: buffer.readUInt16LE(chunkStart),
        channels: buffer.readUInt16LE(chunkStart + 2),
        sampleRate: buffer.readUInt32LE(chunkStart + 4),
        bitsPerSample: buffer.readUInt16LE(chunkStart + 14),
      };
    } else if (chunkId === "data") {
      pcm = buffer.subarray(chunkStart, chunkEnd);
    }

    offset = chunkEnd + (chunkSize % 2);
  }

  if (!format || !pcm) {
    throw new Error("Generated TTS file is missing required WAVE chunks.");
  }

  if (format.audioFormat !== 1 || format.bitsPerSample !== 16 || format.sampleRate !== 48000) {
    throw new Error(
      `Unsupported TTS WAVE format audioFormat=${format.audioFormat} bits=${format.bitsPerSample} sampleRate=${format.sampleRate}.`,
    );
  }

  return {
    ...format,
    pcm,
  };
}

function monoToStereoPcm(monoPcm) {
  const stereo = Buffer.allocUnsafe(monoPcm.length * 2);

  for (let sourceOffset = 0, targetOffset = 0; sourceOffset + 1 < monoPcm.length; sourceOffset += 2, targetOffset += 4) {
    const sample = monoPcm.readInt16LE(sourceOffset);
    stereo.writeInt16LE(sample, targetOffset);
    stereo.writeInt16LE(sample, targetOffset + 2);
  }

  return stereo;
}

class TtsPlayer {
  constructor({ logger, config, connection }) {
    this.logger = logger;
    this.config = config;
    this.connection = connection;
    this.player = createAudioPlayer();
    this.connection.subscribe(this.player);
    this.queue = Promise.resolve();
  }

  async speak(text, context = {}) {
    if (!text || !text.trim()) {
      return;
    }

    this.queue = this.queue
      .catch(() => {})
      .then(() => this.speakNow(text.trim(), context));

    return this.queue;
  }

  async speakNow(text, context) {
    if (this.config.voiceReplyMode !== "say") {
      this.logger.info("voice reply skipped", {
        reason: "unsupported-mode",
        mode: this.config.voiceReplyMode,
      });
      return;
    }

    const tempDir = await fs.mkdtemp(path.join(this.config.tempRoot || os.tmpdir(), "discord-voice-reply-"));
    const outputPath = path.join(tempDir, "reply.wav");
    const args = [];

    if (this.config.ttsVoice) {
      args.push("-v", this.config.ttsVoice);
    }

    args.push(
      "-o",
      outputPath,
      "--file-format=WAVE",
      "--data-format=LEI16@48000",
      "--channels=1",
      text,
    );

    this.logger.info("voice reply start", {
      ...context,
      text,
    });

    try {
      await execFileAsync(this.config.ttsCommand || "say", args, {
        maxBuffer: 1024 * 1024 * 16,
      });

      const wav = await fs.readFile(outputPath);
      const parsed = parseWavePcm(wav);
      const stereoPcm = parsed.channels === 2 ? parsed.pcm : monoToStereoPcm(parsed.pcm);
      const resource = createAudioResource(Readable.from(stereoPcm), {
        inputType: StreamType.Raw,
      });

      this.player.play(resource);
      await new Promise((resolve, reject) => {
        const onIdle = () => {
          cleanup();
          resolve();
        };
        const onError = (error) => {
          cleanup();
          reject(error);
        };
        const cleanup = () => {
          this.player.off(AudioPlayerStatus.Idle, onIdle);
          this.player.off("error", onError);
        };

        this.player.once(AudioPlayerStatus.Idle, onIdle);
        this.player.once("error", onError);
      });

      this.logger.info("voice reply finished", {
        ...context,
        text,
      });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  async stop() {
    this.player.stop(true);
    await this.queue.catch(() => {});
  }
}

module.exports = {
  TtsPlayer,
};
