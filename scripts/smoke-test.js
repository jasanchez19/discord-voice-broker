const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const { buildWavBuffer, stereoPcmToMono16k, INPUT_SAMPLE_RATE } = require("../src/audio/pcm");

function generateStereoSinePcm(durationMs = 1000, frequency = 440) {
  const sampleCount = Math.floor((INPUT_SAMPLE_RATE * durationMs) / 1000);
  const buffer = Buffer.alloc(sampleCount * 4);

  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * i) / INPUT_SAMPLE_RATE) * 12000);
    const offset = i * 4;
    buffer.writeInt16LE(sample, offset);
    buffer.writeInt16LE(sample, offset + 2);
  }

  return buffer;
}

async function main() {
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "discord-voice-broker-smoke-"));
  const wavPath = path.join(outputDir, "smoke.wav");

  const whisperCheck = spawnSync(process.env.WHISPER_BINARY || "whisper", ["--help"], {
    stdio: "ignore",
  });

  if (whisperCheck.status !== 0 || whisperCheck.error) {
    throw new Error("Whisper CLI is not callable from PATH.");
  }

  const stereo = generateStereoSinePcm();
  const mono = stereoPcmToMono16k(stereo);
  const wav = buildWavBuffer(mono);
  await fs.writeFile(wavPath, wav);

  const stat = await fs.stat(wavPath);
  if (stat.size <= 44) {
    throw new Error("Generated WAV file is unexpectedly small.");
  }

  const header = (await fs.readFile(wavPath)).subarray(0, 12).toString("ascii");
  if (!header.startsWith("RIFF") || !header.endsWith("WAVE")) {
    throw new Error("Generated WAV file header is invalid.");
  }

  const result = {
    whisperBinary: process.env.WHISPER_BINARY || "whisper",
    wavPath,
    bytes: stat.size,
    fullWhisperRun: false,
  };

  if (process.env.SMOKE_TEST_RUN_WHISPER === "1") {
    const whisper = spawnSync(
      process.env.WHISPER_BINARY || "whisper",
      [
        wavPath,
        "--model",
        process.env.WHISPER_MODEL || "base",
        "--output_dir",
        outputDir,
        "--output_format",
        "txt",
        "--verbose",
        "False",
        "--fp16",
        "False",
      ],
      {
        encoding: "utf8",
      },
    );

    if (whisper.status !== 0) {
      throw new Error(`Whisper transcription smoke test failed: ${whisper.stderr}`);
    }

    result.fullWhisperRun = true;
  }

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
