/**
 * SMC-PAD Pocket configuration protocol (SysEx). Pure functions, no I/O.
 * Register map per the DiscoFloor project's PROTOCOL.md (MIT, krisvandecruys),
 * checked against a Pocket_004 read on 2026-12-18.
 */
export const PRESETS = 4;
export const BANKS = 7;
export const PADS = 16;
export const RECORD_SIZE = 26;
export const PRESET_SIZE = 2931;
export const ALL_SIZE = PRESETS * PRESET_SIZE;
export const RUNTIME_SIZE = 8;
export const REG_RUNTIME = 4;
export const REG_PRESETS = 5;
export const ACTIVE_PRESET_OFFSET = 7; // in the runtime register
/** 1009-byte replies arrive corrupted through Windows MIDI; 256 is reliable. */
export const CHUNK = 256;

export const OP = { ACK: 0x00, IDENTIFY: 0x11, WRITE: 0x22, READ: 0x23 };

const CONTROLS = 2912;
const BANK_BYTE = 2928;
const sum = (bytes) => bytes.reduce((total, b) => (total + b) & 255, 0);

/** 8-bit bytes to an LSB-first stream of 7-bit values. */
export function pack(raw) {
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const byte of raw) {
    acc |= byte << bits;
    bits += 8;
    while (bits >= 7) {
      out.push(acc & 127);
      acc >>= 7;
      bits -= 7;
    }
  }
  if (bits) out.push(acc & 127);
  return out;
}

export function unpack(packed) {
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const value of packed) {
    acc |= value << bits;
    bits += 7;
    if (bits >= 8) {
      out.push(acc & 255);
      acc >>= 8;
      bits -= 8;
    }
  }
  return out;
}

export function encode(op, body = []) {
  const raw = [0x00, 0x59, op, body.length & 255, body.length >> 8, 0, ...body, 255 - sum(body)];
  return Uint8Array.from([0xf0, ...pack(raw), 0xf7]);
}

/** @returns {{ op: number, body: Uint8Array } | null} null when not a valid pad message. */
export function decode(message) {
  if (message.length < 9 || message[0] !== 0xf0 || message[message.length - 1] !== 0xf7) return null;
  const packed = message.slice(1, -1);
  if (packed.some((b) => b > 127)) return null;
  const raw = unpack(packed);
  if (raw[0] !== 0x00 || raw[1] !== 0x59) return null;
  const length = raw[3] | (raw[4] << 8);
  if (raw.length !== length + 7 || sum(raw.slice(6)) !== 255) return null;
  return { op: raw[2], body: Uint8Array.from(raw.slice(6, -1)) };
}

export function rangeHeader(register, offset, count) {
  return [
    register,
    offset & 255, (offset >> 8) & 255, (offset >> 16) & 255, (offset >>> 24) & 255,
    count & 255, (count >> 8) & 255, (count >> 16) & 255,
  ];
}

export const identifyMessage = () => encode(OP.IDENTIFY);
export const readMessage = (register, offset, count) => encode(OP.READ, rangeHeader(register, offset, count));
/** A zero-length preset write is the pad's "save to flash", for all four presets. */
export const saveMessage = () => encode(OP.WRITE, rangeHeader(REG_PRESETS, 0, 0));

export function writeMessage(register, offset, data) {
  const size = register === REG_PRESETS ? ALL_SIZE : register === REG_RUNTIME ? RUNTIME_SIZE : 0;
  if (!data.length || data.length > CHUNK || offset < 0 || offset + data.length > size) {
    throw new RangeError("Refusing to write outside the pad's known settings");
  }
  return encode(OP.WRITE, [...rangeHeader(register, offset, data.length), ...data]);
}

/* Preset, bank and pad numbers below are all zero based. */
export const presetOffset = (preset) => preset * PRESET_SIZE;
export const padOffset = (preset, bank, pad) => presetOffset(preset) + (bank * PADS + pad) * RECORD_SIZE;
export const controlsOffset = (preset) => presetOffset(preset) + CONTROLS;
export const bankOffset = (preset) => presetOffset(preset) + BANK_BYTE;

export function readPad(data, preset, bank, pad) {
  const at = padOffset(preset, bank, pad);
  return {
    type: data[at],
    channel: data[at + 1],
    number: data[at + 2],
    min: data[at + 3],
    max: data[at + 4],
    rgb: [data[at + 5], data[at + 6], data[at + 7]],
    control: data[controlsOffset(preset) + pad],
  };
}

/** Guards restores: a file must look like real presets before it goes near the pad. */
export function validPresets(data) {
  if (!data.length || data.length % PRESET_SIZE) return false;
  for (let base = 0; base < data.length; base += PRESET_SIZE) {
    for (let at = base; at < base + CONTROLS; at += RECORD_SIZE) {
      if (data[at] > 4 || data[at + 1] > 15 || data[at + 9] > 16) return false;
      if (data[at + 2] > 127 || data[at + 3] > 127 || data[at + 4] > 127) return false;
    }
    for (let i = 0; i < PADS; i += 1) if (data[base + CONTROLS + i] > 8) return false;
    if (data[base + BANK_BYTE] >= BANKS || data[base + 2929] > 3 || data[base + 2930] > 1) return false;
  }
  return true;
}

/**
 * Screen pad (0 = top left) for a hardware pad (0 = bottom left).
 * "screen" lines the two grids up; "mpc" keeps the factory numbering.
 */
export function screenPadFor(hardwarePad, layout) {
  return layout === "screen" ? flipRows(hardwarePad) : hardwarePad;
}

/** Swaps the top and bottom rows of a 4x4 grid, columns stay. Doing it twice undoes it. */
export function flipRows(pad) {
  return (3 - Math.floor(pad / 4)) * 4 + (pad % 4);
}

/** Screen colours are muted; LEDs need them purer and at full level. */
export function ledColor(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return [250, 250, 250];
  const rgb = [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16));
  const floor = Math.min(...rgb) * 0.85;
  const peak = Math.max(...rgb) - floor;
  return peak > 0 ? rgb.map((v) => Math.round(((v - floor) / peak) * 250)) : [0, 0, 0];
}

/** A light that stands out from a pad's own colour: white, or red or blue on bright pads. */
export function contrastColor(rgb) {
  const distance = (other) => Math.hypot(...rgb.map((v, i) => v - other[i]));
  const white = [250, 250, 250];
  if (distance(white) >= 300) return white;
  return [[250, 0, 0], [0, 0, 250]].sort((a, b) => distance(b) - distance(a))[0];
}
