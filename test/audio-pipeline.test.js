import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SpeakerGate,
  calculateRmsDb,
  downsample48kStereoTo16kMono,
  generateCooldownChime48kStereo,
  upsample24kMonoTo48kStereo,
} from '../src/audio-pipeline.js';

function createSinePcm16(sampleCount, amplitude = 10000) {
  const buf = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * amplitude);
    buf.writeInt16LE(val, i * 2);
  }
  return buf;
}

test('downsample48kStereoTo16kMono converts 960 stereo frames (3840B) to 320 mono samples (640B)', () => {
  const input = Buffer.alloc(960 * 4);
  for (let i = 0; i < 960; i++) {
    input.writeInt16LE(1200, i * 4);
    input.writeInt16LE(1200, i * 4 + 2);
  }

  const out = downsample48kStereoTo16kMono(input);
  assert.equal(out.length, 320 * 2);
  assert.equal(out.readInt16LE(0), 1200);
});

test('upsample24kMonoTo48kStereo converts 240 mono samples (480B) to 480 stereo frames (1920B)', () => {
  const input = Buffer.alloc(240 * 2);
  for (let i = 0; i < 240; i++) {
    input.writeInt16LE(1000, i * 2);
  }

  const out = upsample24kMonoTo48kStereo(input);
  assert.equal(out.length, 240 * 8);
  assert.equal(out.readInt16LE(0), 1000);
  assert.equal(out.readInt16LE(2), 1000);
});

test('calculateRmsDb returns -100 for silence and > -20 for loud sine wave', () => {
  const silence = Buffer.alloc(640);
  assert.equal(calculateRmsDb(silence), -100);

  const loud = createSinePcm16(320, 12000);
  assert.ok(calculateRmsDb(loud) > -20);
});

test('SpeakerGate enforces VAD threshold, 500ms tail buffer, and speaker lock', () => {
  let now = 1000;
  const gate = new SpeakerGate({ thresholdDb: -45, tailDurationMs: 500, nowFn: () => now });
  const speech = createSinePcm16(320, 8000);
  const silence = Buffer.alloc(640);

  // User A speaks -> accepted
  assert.equal(gate.evaluate('userA', speech).accept, true);

  // User B tries to interrupt within lock window -> rejected
  now += 100;
  assert.equal(gate.evaluate('userB', speech).accept, false);

  // User A stops speaking -> tail buffer accepted within 500ms
  now += 200;
  assert.equal(gate.evaluate('userA', silence).accept, true);

  // After 500ms tail expires -> silence rejected & User B can acquire lock
  now += 600;
  assert.equal(gate.evaluate('userA', silence).accept, false);
  assert.equal(gate.evaluate('userB', speech).accept, true);
});

test('generateCooldownChime48kStereo produces valid non-empty 48kHz stereo PCM', () => {
  const chime = generateCooldownChime48kStereo();
  assert.ok(chime.length > 0);
  assert.equal(chime.length % 4, 0);
});
