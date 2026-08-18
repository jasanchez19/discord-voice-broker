const fs = require("node:fs/promises");

const INPUT_SAMPLE_RATE = 48000;
const OUTPUT_SAMPLE_RATE = 16000;
const CHANNELS_IN = 2;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const DOWNSAMPLE_RATIO = INPUT_SAMPLE_RATE / OUTPUT_SAMPLE_RATE;

function calculateRmsStereo16(buffer) {
  let sumSquares = 0;
  let frames = 0;

  for (let offset = 0; offset + 3 < buffer.length; offset += 4) {
    const left = buffer.readInt16LE(offset);
    const right = buffer.readInt16LE(offset + 2);
    const mono = (left + right) / 2;
    sumSquares += mono * mono;
    frames += 1;
  }

  if (frames === 0) {
    return 0;
  }

  return Math.sqrt(sumSquares / frames);
}

function stereoPcmToMono16k(pcmBuffer) {
  const sourceSamples = pcmBuffer.length / (CHANNELS_IN * BYTES_PER_SAMPLE);
  const outputSamples = Math.floor(sourceSamples / DOWNSAMPLE_RATIO);
  const output = Buffer.allocUnsafe(outputSamples * BYTES_PER_SAMPLE);

  for (let index = 0; index < outputSamples; index += 1) {
    const sourceIndex = Math.floor(index * DOWNSAMPLE_RATIO);
    const offset = sourceIndex * CHANNELS_IN * BYTES_PER_SAMPLE;
    const left = pcmBuffer.readInt16LE(offset);
    const right = pcmBuffer.readInt16LE(offset + 2);
    const mono = Math.max(-32768, Math.min(32767, Math.round((left + right) / 2)));
    output.writeInt16LE(mono, index * BYTES_PER_SAMPLE);
  }

  return output;
}

function buildWavBuffer(pcmMono16k) {
  const blockAlign = BYTES_PER_SAMPLE;
  const byteRate = OUTPUT_SAMPLE_RATE * blockAlign;
  const dataSize = pcmMono16k.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(OUTPUT_SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmMono16k]);
}

async function writeStereoPcmAsMonoWav(inputPcm, filePath) {
  const downsampled = stereoPcmToMono16k(inputPcm);
  const wavBuffer = buildWavBuffer(downsampled);
  await fs.writeFile(filePath, wavBuffer);
}

module.exports = {
  calculateRmsStereo16,
  stereoPcmToMono16k,
  buildWavBuffer,
  writeStereoPcmAsMonoWav,
  INPUT_SAMPLE_RATE,
  OUTPUT_SAMPLE_RATE,
};
