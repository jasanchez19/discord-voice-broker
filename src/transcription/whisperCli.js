const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

function nowMs() {
  return Date.now();
}

class WhisperCliTranscriber {
  constructor(config, logger) {
    this.config = config;
    this.logger = logger;
  }

  assertAvailable() {
    const result = spawnSync(this.config.binary, ["--help"], {
      stdio: "ignore",
    });

    if (result.error || result.status !== 0) {
      throw new Error(
        `Unable to execute whisper binary "${this.config.binary}". Install Whisper CLI and ensure it is on PATH.`,
      );
    }
  }

  async transcribe(audioFilePath) {
    await fs.mkdir(this.config.outputDir, { recursive: true });
    const args = [
      audioFilePath,
      "--model",
      this.config.model,
      "--output_dir",
      this.config.outputDir,
      "--output_format",
      "txt",
      "--verbose",
      "False",
      "--fp16",
      "False",
      "--task",
      "transcribe",
      "--condition_on_previous_text",
      "False",
      "--temperature",
      "0",
      "--best_of",
      "1",
      "--beam_size",
      "1",
      "--patience",
      "0",
    ];

    if (this.config.language) {
      args.push("--language", this.config.language);
    }

    const startedAt = nowMs();
    this.logger.debug("starting whisper transcription", {
      audioFilePath,
      model: this.config.model,
    });

    await new Promise((resolve, reject) => {
      const child = spawn(this.config.binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stderr = "";
      let stdout = "";

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(
          new Error(
            `Whisper exited with code ${code}. stdout=${stdout.trim()} stderr=${stderr.trim()}`,
          ),
        );
      });
    });

    const transcriptPath = path.join(
      this.config.outputDir,
      `${path.parse(audioFilePath).name}.txt`,
    );
    const transcript = (await fs.readFile(transcriptPath, "utf8")).trim();
    const elapsedMs = nowMs() - startedAt;

    this.logger.info("whisper transcription complete", {
      audioFilePath,
      model: this.config.model,
      elapsedMs,
      transcript,
    });

    return {
      transcript,
      transcriptPath,
    };
  }
}

module.exports = {
  WhisperCliTranscriber,
};
