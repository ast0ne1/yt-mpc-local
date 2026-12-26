/**
 * Captures the raw input. "arm" waits for the first sound (with a few ms kept from before it),
 * "record" starts at once, and maxFrames ends the take on an exact frame.
 */
const PREROLL_SEC = 0.003;
const THRESHOLD = 0.01;
const METER_BLOCKS = 12;

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = "idle";
    this.frames = 0;
    this.maxFrames = Infinity;
    this.pre = [];
    this.peak = 0;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === "start") {
        this.frames = 0;
        this.pre = [];
        this.maxFrames = data.maxFrames || Infinity;
        this.mode = data.waitForSound ? "armed" : "recording";
      } else if (data.type === "stop") {
        this.finish();
      }
    };
  }

  finish() {
    if (this.mode === "idle") return;
    this.mode = "idle";
    this.port.postMessage({ type: "done", frames: this.frames });
  }

  push(chunk) {
    const room = this.maxFrames - this.frames;
    const cut = chunk[0].length > room ? chunk.map((c) => c.slice(0, room)) : chunk;
    this.frames += cut[0].length;
    this.port.postMessage({ type: "chunk", channels: cut }, cut.map((c) => c.buffer));
    if (this.frames >= this.maxFrames) this.finish();
  }

  process([input]) {
    if (!input?.length) return true;
    // Always stereo, so a take never changes shape halfway.
    const chunk = [input[0].slice(), (input[1] || input[0]).slice()];

    let first = -1;
    for (let i = 0; i < chunk[0].length; i += 1) {
      const v = Math.max(Math.abs(chunk[0][i]), Math.abs(chunk[1][i]));
      if (v > this.peak) this.peak = v;
      if (first < 0 && v > THRESHOLD) first = i;
    }
    this.blocks += 1;
    if (this.blocks >= METER_BLOCKS) {
      this.port.postMessage({ type: "level", peak: this.peak });
      this.peak = 0;
      this.blocks = 0;
    }

    if (this.mode === "recording") {
      this.push(chunk);
    } else if (this.mode === "armed") {
      this.pre.push(chunk);
      const keep = Math.ceil(PREROLL_SEC * sampleRate);
      if (first < 0) {
        while (this.pre.length > Math.ceil(keep / chunk[0].length) + 1) this.pre.shift();
      } else {
        const joined = [0, 1].map((c) => {
          const all = new Float32Array(this.pre.reduce((n, p) => n + p[c].length, 0));
          let at = 0;
          for (const p of this.pre) {
            all.set(p[c], at);
            at += p[c].length;
          }
          return all;
        });
        const onset = joined[0].length - chunk[0].length + first;
        const from = Math.max(0, onset - keep);
        this.pre = [];
        this.mode = "recording";
        this.port.postMessage({ type: "started" });
        this.push(joined.map((c) => c.slice(from)));
      }
    }
    return true;
  }
}

registerProcessor("ytmpc-recorder", Recorder);
