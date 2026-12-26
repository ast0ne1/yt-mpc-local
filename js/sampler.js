import { clampChop, equalChops, normalize, peakOf, playSeconds } from "./sampler-core.js";
import { loadAll, saveAll } from "./sample-store.js";

const FADE_SEC = 0.003;
const TOGETHER_SEC = 0.02;
const PAD_COUNT = 16;

/** Recorded pads: takes, which pad plays which part of them, recording and playback. */
function createSampler({ onChange, onActive, onError }) {
  const takes = new Map();
  const pads = new Array(PAD_COUNT).fill(null);
  const voices = new Set();
  let ctx = null;
  let latestId = "";
  let choke = true;
  let input = null;
  let saveTimer = null;
  let saving = Promise.resolve();

  function context() {
    if (!ctx) ctx = new AudioContext({ latencyHint: "interactive" });
    return ctx;
  }

  /** Browsers only start audio after a click or key press. */
  function wake() {
    if (ctx?.state === "suspended") ctx.resume();
  }

  function addTake(take) {
    const buffer = context().createBuffer(take.channels.length, take.channels[0].length, take.sampleRate);
    take.channels.forEach((data, i) => buffer.copyToChannel(data, i));
    takes.set(take.id, { ...take, buffer });
    latestId = take.id;
  }

  async function restore() {
    const saved = await loadAll();
    if (!saved.takes.length) return;
    saved.takes.sort((a, b) => a.createdAt - b.createdAt).forEach(addTake);
    saved.pads.forEach((pad, i) => {
      const take = pad && takes.get(pad.takeId);
      if (take && i < PAD_COUNT) pads[i] = { takeId: pad.takeId, ...clampChop(pad, take.buffer.duration) };
    });
    onChange();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 300);
  }

  function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const used = new Set(pads.filter(Boolean).map((p) => p.takeId));
    used.add(latestId);
    for (const id of [...takes.keys()]) if (!used.has(id)) takes.delete(id);
    const payload = {
      takes: [...takes.values()].map(({ buffer, ...take }) => take),
      pads: pads.map((p) => (p ? { ...p } : null)),
    };
    saving = saving
      .then(() => saveAll(payload))
      .catch(() => onError("Couldn't save the recording in this browser. It will be gone after a reload"));
    return saving;
  }

  function changed() {
    scheduleSave();
    onChange();
  }

  // ---- Playback ----

  function release(voice, at) {
    if (voice.released) return;
    voice.released = true;
    const now = Math.max(at, context().currentTime);
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(voice.level, now);
    voice.gain.gain.linearRampToValueAtTime(0, now + FADE_SEC);
    voice.source.stop(now + FADE_SEC);
  }

  function play(index, velocity = 1, { rate = 1, slice = null, from = null, to = null, loop = false } = {}) {
    const own = pads[index];
    const take = own && takes.get(own.takeId);
    if (!take) return false;
    // Trimming listens to just a part of the pad.
    const pad = { start: from ?? own.start, end: to ?? own.end };
    const audio = context();
    wake();
    const now = audio.currentTime;
    for (const v of voices) {
      // Hits that land together (two sequencer rows) both sound; older ones are cut. Loops keep going.
      if (v.index === index || (choke && !v.loop && now - v.startedAt > TOGETHER_SEC)) release(v, now);
    }

    const seconds = playSeconds(pad, rate, slice);
    const level = Math.min(1, Math.max(0, velocity));
    const source = audio.createBufferSource();
    source.buffer = take.buffer;
    source.playbackRate.value = rate;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + Math.min(0.001, seconds / 4));
    if (loop) {
      source.loop = true;
      source.loopStart = pad.start;
      source.loopEnd = pad.start + seconds * rate;
    } else {
      gain.gain.setValueAtTime(level, now + Math.max(seconds - FADE_SEC, seconds / 2));
      gain.gain.linearRampToValueAtTime(0, now + seconds);
    }
    source.connect(gain).connect(audio.destination);
    source.start(now, pad.start);
    if (!loop) source.stop(now + seconds);

    const voice = { index, source, gain, level, startedAt: now, loop, rate, slice };
    voices.add(voice);
    source.onended = () => {
      voices.delete(voice);
      gain.disconnect();
      onActive();
    };
    onActive();
    return true;
  }

  /** Stops a looping pad. Returns true if it was looping. */
  function stopLoop(index) {
    let stopped = false;
    for (const v of voices) {
      if (v.index !== index || !v.loop || v.released) continue;
      release(v, context().currentTime);
      stopped = true;
    }
    return stopped;
  }

  /** A loop follows its pad while it's being trimmed. */
  function retrimLoops(index) {
    const pad = pads[index];
    for (const v of voices) {
      if (v.index !== index || !v.loop || !pad) continue;
      v.source.loopStart = pad.start;
      v.source.loopEnd = pad.start + playSeconds(pad, v.rate, v.slice) * v.rate;
    }
  }

  // ---- Recording ----

  async function listInputs() {
    // Names are hidden until the browser has been given access once.
    let devices = await navigator.mediaDevices.enumerateDevices();
    if (!devices.some((d) => d.kind === "audioinput" && d.label)) {
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach((t) => t.stop());
      devices = await navigator.mediaDevices.enumerateDevices();
    }
    return devices.filter((d) => d.kind === "audioinput");
  }

  async function openInput(deviceId, { onLevel, onStarted, onDone, onLost }) {
    closeInput();
    const audio = context();
    wake();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: { ideal: 2 },
        // Voice-call clean-up would ruin music.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const own = { stream, chunks: [], node: null, source: null };
    input = own;
    try {
      await audio.audioWorklet.addModule(new URL("./recorder-worklet.js", import.meta.url));
    } catch (error) {
      stream.getTracks().forEach((t) => t.stop());
      if (input === own) input = null;
      throw error;
    }
    if (input !== own) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    own.source = audio.createMediaStreamSource(stream);
    own.node = new AudioWorkletNode(audio, "ytmpc-recorder", { numberOfOutputs: 0 });
    own.node.port.onmessage = ({ data }) => {
      if (data.type === "level") onLevel(data.peak);
      else if (data.type === "started") onStarted();
      else if (data.type === "chunk") own.chunks.push(data.channels);
      else if (data.type === "done") onDone(finishTake(own));
    };
    own.source.connect(own.node);
    stream.getAudioTracks()[0].addEventListener("ended", () => {
      if (input !== own) return;
      own.node.port.postMessage({ type: "stop" });
      onLost();
    });
  }

  function closeInput() {
    if (!input) return;
    const old = input;
    input = null;
    old.stream.getTracks().forEach((t) => t.stop());
    old.source?.disconnect();
  }

  function startRecording({ seconds, waitForSound }) {
    if (!input?.node) return false;
    input.chunks = [];
    input.node.port.postMessage({
      type: "start",
      maxFrames: Math.round(seconds * context().sampleRate),
      waitForSound,
    });
    return true;
  }

  function stopRecording() {
    input?.node?.port.postMessage({ type: "stop" });
  }

  function finishTake(own) {
    const { chunks } = own;
    own.chunks = [];
    const frames = chunks.reduce((n, c) => n + c[0].length, 0);
    if (!frames) return null;
    const channels = [0, 1].map((c) => {
      const all = new Float32Array(frames);
      let at = 0;
      for (const chunk of chunks) {
        all.set(chunk[c], at);
        at += chunk[c].length;
      }
      return all;
    });
    const peak = peakOf(channels);
    if (peak < 0.001) return { silent: true };
    normalize(channels);
    const createdAt = Date.now();
    addTake({ id: `take-${createdAt}`, createdAt, sampleRate: context().sampleRate, channels });
    changed();
    return { id: latestId, peak, clipped: peak >= 0.999 };
  }

  // ---- Pads ----

  function chop(range) {
    const take = takes.get(latestId);
    if (!take) return 0;
    const chops = equalChops(take.buffer.duration, range);
    chops.forEach(({ index, start, end }) => {
      pads[index] = { takeId: take.id, start, end };
    });
    changed();
    return chops.length;
  }

  function moveEdge(index, edge, seconds) {
    const pad = pads[index];
    if (!pad) return;
    const next = clampChop({ ...pad, [edge]: seconds }, takes.get(pad.takeId).buffer.duration, edge);
    pads[index] = { ...pad, ...next };
    retrimLoops(index);
    changed();
  }

  function setRange(index, start, end) {
    const pad = pads[index];
    if (!pad) return;
    pads[index] = { ...pad, ...clampChop({ start, end }, takes.get(pad.takeId).buffer.duration) };
    retrimLoops(index);
    changed();
  }

  function clear(index = null) {
    pads.forEach((_, i) => { if (index === null || index === i) stopLoop(i); });
    if (index === null) pads.fill(null);
    else pads[index] = null;
    changed();
  }

  return {
    restore,
    flush,
    wake,
    play,
    stopLoop,
    listInputs,
    openInput,
    closeInput,
    startRecording,
    stopRecording,
    chop,
    moveEdge,
    setRange,
    clear,
    setChoke: (on) => {
      choke = on;
    },
    pad: (index) => pads[index],
    has: (index) => Boolean(pads[index]),
    any: () => pads.some(Boolean),
    take: (id) => takes.get(id) || null,
    latestTake: () => takes.get(latestId) || null,
    isActive: (index) => [...voices].some((v) => v.index === index),
  };
}

export { createSampler };
