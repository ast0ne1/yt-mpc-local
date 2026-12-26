import test from "node:test";
import assert from "node:assert/strict";
import { createEchoFilter, padForNote } from "../js/midi.js";

const MAIN = "SMC-PAD Pocket";
const SIDE = "MIDIIN2 (SMC-PAD Pocket)";

test("a hit that arrives on several inputs of one device plays once", () => {
  const accept = createEchoFilter();
  assert.deepEqual([accept(MAIN, 0), accept(SIDE, 1), accept("MIDIIN3 (SMC-PAD Pocket)", 2)], [true, false, false]);
  assert.deepEqual([accept(SIDE, 500), accept(MAIN, 501)], [false, true]);
});

test("it doesn't matter which input is first", () => {
  const accept = createEchoFilter();
  assert.deepEqual([accept(SIDE, 0), accept(MAIN, 1)], [true, false]);
  assert.deepEqual([accept(SIDE, 200), accept(MAIN, 201)], [false, true]);
});

test("a device that only plays on a side input still works", () => {
  const accept = createEchoFilter();
  assert.deepEqual([accept(SIDE, 0), accept(SIDE, 5), accept(SIDE, 300)], [true, true, true]);
});

test("chords and other devices aren't filtered", () => {
  const accept = createEchoFilter();
  assert.deepEqual([accept(MAIN, 0), accept(MAIN, 0), accept("Keyboard", 1)], [true, true, true]);
});

test("flipping turns the SMC-PAD's rows around and leaves other gear alone", () => {
  assert.deepEqual([36, 39, 41, 48, 51].map((n) => padForNote(n, SIDE, true)), [12, 15, 9, 0, 3]);
  assert.equal(padForNote(36, MAIN, false), 0);
  assert.equal(padForNote(36, "Keyboard", true), 0);
  assert.deepEqual([padForNote(35, MAIN, true), padForNote(52, MAIN, true)], [-1, -1]);
});
