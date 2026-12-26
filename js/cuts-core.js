/** Pure helpers for hand-made cuts: no browser APIs, so Node can test them. */

const MIN_CUT_SEC = 0.05;
const MAX_CUT_SEC = 600;
const DEFAULT_CUT_SEC = 2;
const MAX_CUTS = 64;

const ms = (seconds) => Math.round(seconds * 1e3) / 1e3;

/** A cut length in seconds, or null when there isn't a usable one. */
function sanitizeLength(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= MIN_CUT_SEC && n <= MAX_CUT_SEC ? ms(n) : null;
}

/** Keep a cut inside the video and at least MIN_CUT_SEC long. `edge` is the side being moved. */
function clampCut({ start, length }, duration = 0, edge = "start") {
  const limit = duration > 0 ? duration : Infinity;
  let s = Math.max(0, Math.min(start, limit - MIN_CUT_SEC));
  let e = Math.min(limit, start + length);
  if (e - s < MIN_CUT_SEC) {
    if (edge === "start") s = Math.max(0, e - MIN_CUT_SEC);
    e = Math.max(e, s + MIN_CUT_SEC);
  }
  return { start: ms(s), length: ms(Math.min(e - s, MAX_CUT_SEC)) };
}

/** Move one edge to a time; the other edge stays where it is. */
function moveEdge(cut, edge, time, duration) {
  const end = cut.start + cut.length;
  if (edge === "end") {
    const e = Math.max(cut.start + MIN_CUT_SEC, time);
    return clampCut({ start: cut.start, length: e - cut.start }, duration, "end");
  }
  const s = Math.max(0, Math.min(time, end - MIN_CUT_SEC));
  return clampCut({ start: s, length: end - s }, duration, "start");
}

/**
 * Mark a point: it starts a new cut, and ends the open one before it (the cut whose
 * end hasn't been set). Returns { cuts, id }, or null when the list is full.
 */
function markPoint(cuts, time, duration, id) {
  if (cuts.length >= MAX_CUTS) return null;
  const next = endOpenCut(cuts, time, duration) || cuts.map((c) => ({ ...c, open: false }));
  const cut = { id, ...clampCut({ start: time, length: DEFAULT_CUT_SEC }, duration), open: true };
  return { cuts: [...next, cut].sort((a, b) => a.start - b.start), id };
}

/** End the open cut at a time. Null when there's nothing to end there. */
function endOpenCut(cuts, time, duration) {
  const open = cuts.find((c) => c.open);
  if (!open || time - open.start < MIN_CUT_SEC) return null;
  return cuts.map((c) => (c === open ? { ...c, ...moveEdge(c, "end", time, duration), open: false } : c));
}

function sanitizeCuts(list) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, MAX_CUTS)
    .map((c, i) => {
      const start = Number(c?.start);
      const length = sanitizeLength(c?.length);
      return Number.isFinite(start) && start >= 0 && length ? { id: i + 1, start: ms(start), length, loop: Boolean(c.loop), open: false } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
}

/** Pads that "Fill pads" may use: not locked, not covered by a recording, not already a cut. */
function freePads(pads, isCovered = () => false) {
  return pads.flatMap((pad, i) => (pad.locked || pad.length || isCovered(i) ? [] : [i]));
}

/** Real time a YouTube pad sounds. A cut's length is video time, so the rate stretches it. 0 = until stopped. */
function padSeconds(pad, globalSlice = 0) {
  if (pad.length) return pad.length / (pad.rate || 1);
  return pad.slice ?? globalSlice;
}

/** The part of the video the trim strip shows, `span` seconds wide and kept inside the video. */
function viewWindow(center, span, duration) {
  if (!duration || span >= duration) return { from: 0, to: duration || span };
  const from = Math.min(Math.max(0, center - span / 2), duration - span);
  return { from, to: from + span };
}

export {
  DEFAULT_CUT_SEC,
  MAX_CUTS,
  MIN_CUT_SEC,
  clampCut,
  endOpenCut,
  freePads,
  markPoint,
  moveEdge,
  padSeconds,
  sanitizeCuts,
  sanitizeLength,
  viewWindow,
};
