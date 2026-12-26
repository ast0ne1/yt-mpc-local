/** Pure helpers for recorded pads: no browser APIs, so Node can test them. */

const MIN_CHOP_SEC = 0.02;
const MAX_TAKE_SEC = 60;
const PAD_RANGES = {
  all: [0, 16],
  top: [0, 8],
  bottom: [8, 16],
};

/** Seconds in a number of 4/4 bars. */
function barsToSeconds(bars, bpm) {
  return (bars * 4 * 60) / bpm;
}

/** Split a take evenly over the pads in a range: [{ index, start, end }]. */
function equalChops(durationSec, range = "all") {
  const [from, to] = PAD_RANGES[range] || PAD_RANGES.all;
  const step = durationSec / (to - from);
  return Array.from({ length: to - from }, (_, i) => ({
    index: from + i,
    start: step * i,
    end: step * (i + 1),
  }));
}

/** Keep a chop inside its take and at least MIN_CHOP_SEC long. `edge` is the side being moved. */
function clampChop({ start, end }, durationSec, edge = "start") {
  let s = Math.min(Math.max(0, start), durationSec);
  let e = Math.min(Math.max(0, end), durationSec);
  if (e - s < MIN_CHOP_SEC) {
    if (edge === "start") s = Math.max(0, e - MIN_CHOP_SEC);
    else e = Math.min(durationSec, s + MIN_CHOP_SEC);
    if (e - s < MIN_CHOP_SEC) {
      s = Math.max(0, Math.min(s, durationSec - MIN_CHOP_SEC));
      e = Math.min(durationSec, s + MIN_CHOP_SEC);
    }
  }
  return { start: s, end: e };
}

/** How long a pad sounds, in seconds of real time. A pad slice shortens it; null and 0 play the whole chop. */
function playSeconds({ start, end }, rate = 1, slice = null) {
  const whole = (end - start) / rate;
  return slice > 0 ? Math.min(whole, slice) : whole;
}

function peakOf(channels) {
  let peak = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i += 1) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/** Bring a quiet take up to a working level, by at most 8x. Changes the arrays in place. */
function normalize(channels, target = 0.9, maxGain = 8) {
  const peak = peakOf(channels);
  if (peak < 0.001) return 1;
  const gain = Math.min(maxGain, target / peak);
  if (gain <= 1) return 1;
  for (const data of channels) {
    for (let i = 0; i < data.length; i += 1) data[i] *= gain;
  }
  return gain;
}

/** 16-bit WAV file as an ArrayBuffer. */
function encodeWav(channels, sampleRate) {
  const count = channels.length;
  const frames = channels[0].length;
  const bytes = frames * count * 2;
  const buffer = new ArrayBuffer(44 + bytes);
  const view = new DataView(buffer);
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true);
  view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, bytes, true);
  let at = 44;
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < count; c += 1) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(at, Math.round(v * 32767), true);
      at += 2;
    }
  }
  return buffer;
}

/** The input most likely to be the FM-1. Windows may show it as "Line (2- Felucca)". */
function pickInput(devices, savedId = "") {
  return (
    devices.find((d) => savedId && d.deviceId === savedId) ||
    devices.find((d) => /felucca|krater|fm-?1\b/i.test(d.label) && d.deviceId !== "default" && d.deviceId !== "communications") ||
    devices[0] ||
    null
  );
}

export {
  MAX_TAKE_SEC,
  MIN_CHOP_SEC,
  PAD_RANGES,
  barsToSeconds,
  clampChop,
  encodeWav,
  equalChops,
  normalize,
  peakOf,
  pickInput,
  playSeconds,
};
