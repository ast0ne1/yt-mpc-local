import {
  ACTIVE_PRESET_OFFSET, ALL_SIZE, CHUNK, OP, PADS, PRESET_SIZE, REG_PRESETS, REG_RUNTIME, RUNTIME_SIZE,
  bankOffset, controlsOffset, decode, identifyMessage, padOffset, rangeHeader, readMessage, readPad,
  saveMessage, validPresets, writeMessage,
} from "./pad-protocol.js";

const PORT_NAME = /SMC-PAD/i;
const TESTED_FIRMWARE = "004";
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Talks to one pad. Requests run strictly one at a time, because the pad's
 * acknowledgements do not say which write they belong to.
 */
export function createPadDevice({ timeout = 1500, probeTimeout = 600, onDisconnect = () => {} } = {}) {
  let access = null;
  let inputs = [];
  let output = null;
  let pending = null;
  let queue = Promise.resolve();
  let info = null;
  let presets = null;
  let runtime = null;
  let original = null;
  let unsaved = false;
  // Live lights: shown on the pad only, never in `presets`, so they can't end up in a backup or a save.
  let playing = new Map();
  const flashes = new Map();
  let wanted = new Map();
  const lit = new Map();
  let lighting = false;

  function onMessage(event) {
    const message = pending && event.data[0] === 0xf0 ? decode(event.data) : null;
    if (message && pending.match(message)) pending.resolve(message);
  }

  function request(message, match, ms = timeout) {
    if (!output) return Promise.reject(new Error("The pad is not connected"));
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        clearTimeout(timer);
        pending = null;
        fn(value);
      };
      const timer = setTimeout(() => finish(reject, new Error("The pad did not answer")), ms);
      pending = { match, resolve: (m) => finish(resolve, m), reject: (e) => finish(reject, e) };
      try {
        output.send(message);
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  /** Whole operations are queued, so nothing interleaves with a multi-step write. */
  function exclusive(task) {
    const run = queue.then(async () => {
      // The pad must show its real colours while they're being read, changed or saved.
      await showLights(new Map());
      return task();
    });
    queue = run.catch(() => {});
    queue.then(syncLights);
    return run;
  }

  const lightMessage = (at, rgb) => writeMessage(REG_PRESETS, at, rgb);

  /** Makes the pad show these lights (offset to RGB) and its own colours everywhere else. */
  async function showLights(target) {
    if (!info) return;
    for (const at of [...lit.keys()]) {
      if (target.has(at)) continue;
      await command(lightMessage(at, presets.slice(at, at + 3)));
      lit.delete(at);
    }
    for (const [at, rgb] of target) {
      if (lit.has(at) && same(lit.get(at), rgb)) continue;
      lit.set(at, rgb);
      await command(lightMessage(at, rgb));
    }
  }

  /** Catches up with the latest wanted lights, skipping any that changed in the meantime. */
  function syncLights() {
    if (lighting || !info?.writable) return;
    lighting = true;
    queue = queue.then(async () => {
      let shown;
      do {
        shown = wanted;
        await showLights(shown);
      } while (shown !== wanted);
    }).catch(() => {}).then(() => { lighting = false; });
  }

  /** `pads` maps hardware pads in the bank on show to RGB. */
  function setLights(pads) {
    if (!info?.writable) return;
    const preset = runtime[ACTIVE_PRESET_OFFSET];
    const bank = presets[bankOffset(preset)];
    playing = new Map([...pads].map(([pad, rgb]) => [padOffset(preset, bank, pad) + 5, rgb]));
    updateWanted();
  }

  function updateWanted() {
    wanted = new Map([...playing, ...flashes]);
    syncLights();
  }

  function clearLights() {
    playing = new Map();
    flashes.clear();
    wanted = new Map();
  }

  /** Lights one pad briefly, whatever else is going on. */
  async function flash(preset, bank, pad, rgb, ms = 500) {
    if (!info?.writable) return;
    const at = padOffset(preset, bank, pad) + 5;
    const mine = [...rgb];
    flashes.set(at, mine);
    updateWanted();
    await queue;
    await new Promise((done) => { setTimeout(done, ms); });
    // A newer flash of the same pad ends by itself.
    if (flashes.get(at) !== mine) return;
    flashes.delete(at);
    updateWanted();
    await queue;
  }

  /** For when the page closes: there's no time to wait for answers. */
  function dropLights() {
    clearLights();
    if (!output || !presets) return;
    for (const at of lit.keys()) output.send(lightMessage(at, presets.slice(at, at + 3)));
    lit.clear();
  }

  async function read(register, offset, count) {
    const out = new Uint8Array(count);
    for (let done = 0; done < count; done += CHUNK) {
      const size = Math.min(CHUNK, count - done);
      const header = rangeHeader(register, offset + done, size);
      const isReply = ({ op, body }) =>
        op === OP.READ && body.length === size + 8 && header.every((v, i) => body[i] === v);
      const message = readMessage(register, offset + done, size);
      // Reads are harmless to repeat, so ride out one garbled reply.
      const reply = await request(message, isReply).catch(() => request(message, isReply));
      out.set(reply.body.subarray(8), done);
    }
    return out;
  }

  async function command(message) {
    const { body } = await request(message, ({ op }) => op === OP.ACK);
    if (body.length !== 1 || body[0] !== 0) throw new Error("The pad rejected the change");
  }

  /** Writes, reads back, and only then updates our copy. Never retries a write. */
  async function write(register, offset, data) {
    if (!info?.writable) throw new Error("This firmware is untested, so changes are turned off");
    unsaved = true;
    for (let done = 0; done < data.length; done += CHUNK) {
      await command(writeMessage(register, offset + done, data.slice(done, done + CHUNK)));
    }
    const actual = await read(register, offset, data.length);
    (register === REG_PRESETS ? presets : runtime).set(actual, offset);
    if (!same(actual, Uint8Array.from(data))) throw new Error("The pad did not keep the change");
  }

  async function writeDifferences(register, offset, target, current) {
    for (let at = 0; at < target.length; at += CHUNK) {
      const wanted = target.slice(at, at + CHUNK);
      if (!same(wanted, current.slice(offset + at, offset + at + CHUNK).slice(0, wanted.length))) {
        await write(register, offset + at, wanted);
      }
    }
  }

  async function readAll() {
    const nextPresets = await read(REG_PRESETS, 0, ALL_SIZE);
    const nextRuntime = await read(REG_RUNTIME, 0, RUNTIME_SIZE);
    if (!validPresets(nextPresets) || nextRuntime[ACTIVE_PRESET_OFFSET] > 3) {
      throw new Error("The pad's settings are not in the expected format");
    }
    presets = nextPresets;
    runtime = nextRuntime;
    original ??= { presets: presets.slice(), runtime: runtime.slice() };
  }

  async function activate(preset, bank) {
    if (presets[bankOffset(preset)] !== bank) await write(REG_PRESETS, bankOffset(preset), [bank]);
    if (runtime[ACTIVE_PRESET_OFFSET] !== preset) await write(REG_RUNTIME, ACTIVE_PRESET_OFFSET, [preset]);
  }

  async function writeColors(preset, bank, colors) {
    for (let pad = 0; pad < PADS; pad += 1) {
      if (!colors[pad] || same(readPad(presets, preset, bank, pad).rgb, colors[pad])) continue;
      await write(REG_PRESETS, padOffset(preset, bank, pad) + 5, colors[pad]);
    }
  }

  function disconnect() {
    inputs.forEach((port) => { port.onmidimessage = null; });
    if (access) access.onstatechange = null;
    inputs = [];
    output = null;
    info = null;
    clearLights();
    lit.clear();
    pending?.reject(new Error("The pad was disconnected"));
  }

  async function connect() {
    disconnect();
    if (typeof navigator.requestMIDIAccess !== "function") {
      throw new Error("This browser does not support MIDI. Use Chrome or Edge.");
    }
    try {
      access = await navigator.requestMIDIAccess({ sysex: true });
    } catch {
      throw new Error("MIDI device control was blocked. Allow it in the browser's site settings, then try again.");
    }
    // Only ever send to ports named like the pad, never to other MIDI gear.
    inputs = [...access.inputs.values()].filter((p) => PORT_NAME.test(p.name) && p.state !== "disconnected");
    const outputs = [...access.outputs.values()].filter((p) => PORT_NAME.test(p.name) && p.state !== "disconnected");
    if (!inputs.length || !outputs.length) throw new Error("No SMC-PAD found. Plug it in by USB and switch it on.");
    inputs.forEach((port) => { port.onmidimessage = onMessage; });

    let identity = "";
    for (let attempt = 0; attempt < 2 && !identity; attempt += 1) {
      for (const candidate of outputs) {
        output = candidate;
        const reply = await request(
          identifyMessage(), ({ op, body }) => op === OP.IDENTIFY && body.length > 0, probeTimeout,
        ).catch(() => null);
        if (reply) {
          identity = String.fromCharCode(...reply.body).split("\0")[0];
          break;
        }
      }
    }
    if (!identity) {
      disconnect();
      throw new Error("The pad did not answer. Close MidiSuite if it is open, then try again.");
    }
    const firmware = /^SMC-PAD Pocket_(\w+)$/.exec(identity)?.[1];
    if (!firmware) {
      disconnect();
      throw new Error(`Found ${identity}, but only the SMC-PAD Pocket is supported.`);
    }
    const connected = output;
    access.onstatechange = ({ port }) => {
      if (port.id !== connected.id || port.state !== "disconnected") return;
      disconnect();
      onDisconnect();
    };
    try {
      await readAll();
    } catch (error) {
      disconnect();
      throw error;
    }
    // Only connected once its settings are known: everything that checks `info` goes on to use them.
    info = { identity, firmware, writable: firmware === TESTED_FIRMWARE };
    return info;
  }

  return {
    connect: () => exclusive(connect),
    disconnect,
    setLights,
    dropLights,
    refresh: () => exclusive(readAll),
    get info() { return info; },
    get presets() { return presets; },
    get unsaved() { return unsaved; },
    get activePreset() { return runtime[ACTIVE_PRESET_OFFSET]; },
    activeBank: (preset) => presets[bankOffset(preset)],
    get changed() {
      return Boolean(original) && !(same(presets, original.presets)
        && runtime[ACTIVE_PRESET_OFFSET] === original.runtime[ACTIVE_PRESET_OFFSET]);
    },

    activate: (preset, bank) => exclusive(() => activate(preset, bank)),
    setColors: (preset, bank, colors) => exclusive(() => writeColors(preset, bank, colors)),

    /** Point 16 pads at the app's notes, keeping each pad's MIDI channel. */
    setupBank: (preset, bank, notes, colors) => exclusive(async () => {
      const controls = controlsOffset(preset);
      if (presets.slice(controls, controls + PADS).some(Boolean)) {
        await write(REG_PRESETS, controls, new Uint8Array(PADS));
      }
      for (let pad = 0; pad < PADS; pad += 1) {
        const now = readPad(presets, preset, bank, pad);
        const velocity = now.type === 0 ? [now.min, now.max] : [0, 127];
        const wanted = [0, now.channel, notes[pad], ...velocity];
        if (!same(wanted, [now.type, now.channel, now.number, now.min, now.max])) {
          await write(REG_PRESETS, padOffset(preset, bank, pad), wanted);
        }
      }
      await writeColors(preset, bank, colors);
      await activate(preset, bank);
    }),

    flash,

    /** A full backup replaces all presets; a single .spp goes into `preset`. */
    restore: (data, preset) => exclusive(async () => {
      if (![ALL_SIZE, PRESET_SIZE].includes(data.length) || !validPresets(data)) {
        throw new Error("That file is not an SMC-PAD Pocket backup");
      }
      const offset = data.length === ALL_SIZE ? 0 : preset * PRESET_SIZE;
      await writeDifferences(REG_PRESETS, offset, data, presets);
    }),

    revert: () => exclusive(async () => {
      await writeDifferences(REG_PRESETS, 0, original.presets, presets);
      const preset = original.runtime[ACTIVE_PRESET_OFFSET];
      if (runtime[ACTIVE_PRESET_OFFSET] !== preset) await write(REG_RUNTIME, ACTIVE_PRESET_OFFSET, [preset]);
    }),

    save: () => exclusive(async () => {
      if (!info?.writable) throw new Error("This firmware is untested, so changes are turned off");
      await command(saveMessage());
      unsaved = false;
    }),
  };
}
