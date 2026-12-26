import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../js/cuts-core.js";
import { createDefaultPads, sanitizePads } from "../js/utils.js";
import { buildExportPayload, buildShareHash, parseImportPayload, parseShareHash } from "../js/share.js";

test("each point ends the open cut before it", () => {
  let { cuts } = C.markPoint([], 10, 100, 1);
  assert.deepEqual(cuts[0], { id: 1, start: 10, length: C.DEFAULT_CUT_SEC, open: true });
  ({ cuts } = C.markPoint(cuts, 14.5, 100, 2));
  assert.deepEqual(cuts.map((c) => [c.start, c.length, c.open]), [[10, 4.5, false], [14.5, 2, true]]);
});

test("a cut ended by hand is left alone by the next point", () => {
  let { cuts } = C.markPoint([], 10, 100, 1);
  cuts = C.endOpenCut(cuts, 11, 100);
  assert.equal(C.endOpenCut(cuts, 12, 100), null);
  ({ cuts } = C.markPoint(cuts, 50, 100, 2));
  assert.deepEqual(cuts.map((c) => c.length), [1, 2]);
});

test("a point before the open cut doesn't change it", () => {
  let { cuts } = C.markPoint([], 50, 100, 1);
  ({ cuts } = C.markPoint(cuts, 20, 100, 2));
  assert.deepEqual(cuts.map((c) => [c.id, c.start, c.length]), [[2, 20, 2], [1, 50, 2]]);
});

test("cuts stay inside the video and the list has a limit", () => {
  const { cuts } = C.markPoint([], 99.5, 100, 1);
  assert.deepEqual([cuts[0].start, cuts[0].length], [99.5, 0.5]);
  const full = Array.from({ length: C.MAX_CUTS }, (_, i) => ({ id: i, start: i, length: 1 }));
  assert.equal(C.markPoint(full, 5, 100, 99), null);
});

test("moving an edge keeps the other one still and never collapses the cut", () => {
  const cut = { start: 10, length: 2 };
  assert.deepEqual(C.moveEdge(cut, "start", 11, 100), { start: 11, length: 1 });
  assert.deepEqual(C.moveEdge(cut, "end", 15, 100), { start: 10, length: 5 });
  assert.deepEqual(C.moveEdge(cut, "start", 40, 100), { start: 11.95, length: 0.05 });
  assert.deepEqual(C.moveEdge(cut, "end", 3, 100), { start: 10, length: 0.05 });
  assert.deepEqual(C.moveEdge(cut, "end", 400, 100), { start: 10, length: 90 });
  assert.deepEqual(C.moveEdge(cut, "start", -4, 100), { start: 0, length: 12 });
});

test("a cut's length wins over slices and follows the rate", () => {
  assert.equal(C.padSeconds({ length: 3, rate: 0.5, slice: 1 }, 0.5), 6);
  assert.equal(C.padSeconds({ length: null, rate: 0.5, slice: 1 }, 0.5), 1);
  assert.equal(C.padSeconds({ slice: null }, 0.5), 0.5);
  assert.equal(C.padSeconds({ slice: 0 }, 0.5), 0);
});

test("filling skips locked pads, recordings and pads that are already cuts", () => {
  const pads = createDefaultPads();
  pads[0].locked = true;
  pads[2].length = 1;
  assert.deepEqual(C.freePads(pads, (i) => i === 1).slice(0, 2), [3, 4]);
});

test("the trim view stays inside the video", () => {
  assert.deepEqual(C.viewWindow(50, 10, 100), { from: 45, to: 55 });
  assert.deepEqual(C.viewWindow(1, 10, 100), { from: 0, to: 10 });
  assert.deepEqual(C.viewWindow(99, 10, 100), { from: 90, to: 100 });
  assert.deepEqual(C.viewWindow(5, 10, 8), { from: 0, to: 8 });
});

test("saved cuts are checked when they're loaded", () => {
  const cuts = C.sanitizeCuts([{ start: 9, length: 1 }, { start: -1, length: 1 }, { start: 2, length: "x" }, null, { start: 3, length: 2 }]);
  assert.deepEqual(cuts.map((c) => [c.start, c.length]), [[3, 2], [9, 1]]);
  assert.deepEqual(C.sanitizeCuts("nope"), []);
});

test("cut lengths and loops survive share links and exports, and old kits still load", () => {
  const pads = createDefaultPads();
  Object.assign(pads[0], { timestamp: 12.345, length: 1.234, loop: true });
  pads[3].loop = true;
  Object.assign(pads[1], { timestamp: 5, length: 2, locked: true, videoId: "UYIAfiVGluk", trackTitle: "Song" });
  const shared = parseShareHash(buildShareHash("UYIAfiVGluk", pads, null)).pads;
  const imported = parseImportPayload(JSON.parse(JSON.stringify(buildExportPayload("UYIAfiVGluk", pads, null)))).pads;
  for (const result of [shared, imported]) {
    assert.deepEqual(result.slice(0, 3).map((p) => p.length), [1.234, 2, null]);
    assert.deepEqual(result.slice(0, 4).map((p) => p.loop), [true, false, false, true]);
    assert.deepEqual([result[0].locked, result[1].locked, result[1].trackTitle], [false, true, "Song"]);
  }
  const old = createDefaultPads().map(({ length, loop, ...pad }) => pad);
  assert.equal(sanitizePads(old)[0].length, null);
});
