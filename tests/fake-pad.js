/** A simulated SMC-PAD Pocket behind a fake MIDIAccess, for tests and UI checks. */
import { ALL_SIZE, OP, decode, encode } from "../js/pad-protocol.js";

export function createFakePad(presets, { identity = "SMC-PAD Pocket_004", runtime = [160, 0, 50, 2, 0, 0, 0, 0], delay = 0 } = {}) {
  const pad = {
    presets: Uint8Array.from(presets), runtime: Uint8Array.from(runtime),
    writes: [], saves: 0, dropWrites: false, rejectWrites: false, garbleNextRead: false, otherGearMessages: 0,
  };
  if (pad.presets.length !== ALL_SIZE) throw new Error("bad fixture");
  const port = (id, name, extra = {}) => ({ id, name, state: "connected", onmidimessage: null, ...extra });
  const inputs = [port("i1", "SMC-PAD Pocket"), port("i2", "MIDIIN2 (SMC-PAD Pocket)"), port("i9", "Other synth")];
  const reply = (op, body) => setTimeout(() => {
    const data = encode(op, body);
    if (op === OP.READ && pad.garbleNextRead) { pad.garbleNextRead = false; data[20] ^= 1; }
    inputs[0].onmidimessage?.({ data });
  }, delay);
  function receive(message) {
    const { op, body } = decode(Uint8Array.from(message));
    if (op === OP.IDENTIFY) {
      const out = new Uint8Array(27);
      [...identity].forEach((c, i) => { out[i] = c.charCodeAt(0); });
      reply(OP.IDENTIFY, [...out]);
      return;
    }
    const memory = { 4: pad.runtime, 5: pad.presets }[body[0]];
    const offset = body[1] | (body[2] << 8) | (body[3] << 16);
    const count = body[5] | (body[6] << 8);
    if (op === OP.READ) reply(OP.READ, [...body.slice(0, 8), ...memory.slice(offset, offset + count)]);
    if (op === OP.WRITE) {
      if (pad.rejectWrites) { reply(OP.ACK, [1]); return; }
      if (!count) pad.saves += 1;
      else {
        pad.writes.push({ register: body[0], offset, count });
        if (!pad.dropWrites) memory.set(body.slice(8), offset);
      }
      reply(OP.ACK, [0]);
    }
  }
  const outputs = [
    port("o9", "Other synth", { send: () => { pad.otherGearMessages += 1; } }),
    port("o2", "MIDIOUT2 (SMC-PAD Pocket)", { send: () => {} }),
    port("o1", "SMC-PAD Pocket", { send: receive }),
  ];
  const access = {
    inputs: new Map(inputs.map((p) => [p.id, p])), outputs: new Map(outputs.map((p) => [p.id, p])), onstatechange: null,
  };
  pad.unplug = () => {
    const out = access.outputs.get("o1");
    out.state = "disconnected";
    access.onstatechange?.({ port: out });
  };
  pad.requestMIDIAccess = async (options) => { pad.options = options; return access; };
  return pad;
}
