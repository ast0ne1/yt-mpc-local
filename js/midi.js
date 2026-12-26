import { PADS, flipRows } from "./pad-protocol.js";

const MIDI_BASE_NOTE = 36;
const ECHO_MS = 40;
const SIDE_PORT = /^MIDIIN\d+ \((.+)\)$/i;

/**
 * One device can show up as several inputs: Windows lists the SMC-PAD Pocket as "SMC-PAD Pocket",
 * "MIDIIN2 (SMC-PAD Pocket)" and "MIDIIN3 (SMC-PAD Pocket)". A hit that arrives on more than one
 * of them must only play once. Returns a function that says whether to play a note.
 */
function createEchoFilter() {
  const devices = new Map();
  return (port, time) => {
    const side = SIDE_PORT.exec(port);
    const name = side ? side[1] : port;
    const device = devices.get(name) || { mainSeen: false, port: "", time: -Infinity };
    devices.set(name, device);
    if (!side) device.mainSeen = true;
    // Once the main input has sent notes, the side ones only repeat them.
    else if (device.mainSeen) return false;
    if (device.port !== port && time - device.time < ECHO_MS) return false;
    device.port = port;
    device.time = time;
    return true;
  };
}

/** Which pad a note plays, or -1. `flip` only turns the SMC-PAD around, not other MIDI gear. */
function padForNote(note, port, flip) {
  const pad = note - MIDI_BASE_NOTE;
  if (pad < 0 || pad >= PADS) return -1;
  return flip && /SMC-PAD/i.test(port) ? flipRows(pad) : pad;
}

function createMidi({ onNote, onStatus, onTakenOver }) {
  let access = null;
  let accept = createEchoFilter();
  // Every open tab hears the pads, so the last one to switch MIDI on gets them.
  const tabs = typeof BroadcastChannel === "function" ? new BroadcastChannel("yt-mpc:midi") : null;

  function supported() {
    return typeof navigator.requestMIDIAccess === "function";
  }

  async function enable() {
    if (!supported()) {
      onStatus("MIDI is not supported in this browser");
      return false;
    }
    try {
      access = await navigator.requestMIDIAccess();
    } catch {
      onStatus("MIDI access was denied");
      return false;
    }
    accept = createEchoFilter();
    access.onstatechange = listen;
    listen();
    tabs?.postMessage("taken");
    return true;
  }

  function listen() {
    const names = new Set();
    for (const input of access.inputs.values()) {
      input.onmidimessage = (event) => onMessage(input.name || input.id, event);
      const name = input.name || "MIDI device";
      names.add(SIDE_PORT.exec(name)?.[1] || name);
    }
    onStatus(names.size ? `MIDI: ${[...names].join(", ")}` : "MIDI on — connect a device");
  }

  function disable(message = "MIDI off") {
    if (!access) return;
    for (const input of access.inputs.values()) input.onmidimessage = null;
    access.onstatechange = null;
    access = null;
    onStatus(message);
  }

  function onMessage(port, event) {
    const [status, note, velocity] = event.data;
    if ((status & 0xf0) !== 0x90 || velocity === 0) return;
    if (accept(port, event.timeStamp || performance.now())) onNote(note, velocity / 127, port);
  }

  if (tabs) {
    tabs.onmessage = () => {
      if (!access) return;
      disable("MIDI moved to another yt-mpc tab");
      onTakenOver?.();
    };
  }

  return { enable, disable, supported };
}

export { MIDI_BASE_NOTE, createEchoFilter, createMidi, padForNote };
