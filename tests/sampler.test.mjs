import test from "node:test";
import assert from "node:assert/strict";
import { barsToSeconds, clampChop, encodeWav, equalChops, normalize, pickInput, playSeconds } from "../js/sampler-core.js";

test("two bars at 96 BPM are five seconds", () => {
  assert.equal(barsToSeconds(2, 96), 5);
});

test("equal chops cover the take without gaps", () => {
  const chops = equalChops(5);
  assert.equal(chops.length, 16);
  assert.equal(chops[0].start, 0);
  assert.equal(chops[15].end, 5);
  chops.slice(1).forEach((c, i) => assert.equal(c.start, chops[i].end));
});

test("eight pads get eight chops, and the other pads are left alone", () => {
  assert.deepEqual(equalChops(4, "bottom").map((c) => c.index), [8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(equalChops(4, "top")[7].end, 4);
});

test("a chop stays inside the take and never collapses", () => {
  assert.deepEqual(clampChop({ start: -1, end: 9 }, 5), { start: 0, end: 5 });
  const a = clampChop({ start: 2, end: 1 }, 5, "start");
  assert.ok(a.end === 1 && a.end - a.start > 0.019);
  const b = clampChop({ start: 5, end: 1 }, 5, "end");
  assert.ok(b.end === 5 && b.end - b.start > 0.019);
});

test("rate and pad slice set how long a pad sounds", () => {
  const chop = { start: 1, end: 2 };
  assert.equal(playSeconds(chop), 1);
  assert.equal(playSeconds(chop, 2), 0.5);
  assert.equal(playSeconds(chop, 1, 0.3), 0.3);
  assert.equal(playSeconds(chop, 1, 0), 1);
  assert.equal(playSeconds(chop, 1, 4), 1);
});

test("quiet takes are raised, loud and silent ones are not", () => {
  const quiet = [new Float32Array([0.3, -0.3])];
  normalize(quiet);
  assert.ok(Math.abs(quiet[0][0] - 0.9) < 1e-6);
  assert.equal(normalize([new Float32Array([0.95])]), 1);
  assert.equal(normalize([new Float32Array([0.0001])]), 1);
});

test("the FM-1 is picked from Windows' input list", () => {
  const list = [
    { deviceId: "default", label: "Default - Line (2- Felucca)" },
    { deviceId: "mic", label: "Microphone Array (Intel)" },
    { deviceId: "fm1", label: "Line (2- Felucca)" },
  ];
  assert.equal(pickInput(list).deviceId, "fm1");
  assert.equal(pickInput(list, "mic").deviceId, "mic");
  assert.equal(pickInput([list[1]]).deviceId, "mic");
  assert.equal(pickInput([]), null);
});

test("WAV header and samples", () => {
  const view = new DataView(encodeWav([new Float32Array([1, 0]), new Float32Array([-1, 0])], 48000));
  assert.equal(view.byteLength, 52);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getInt16(44, true), 32767);
  assert.equal(view.getInt16(46, true), -32767);
});
