import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as P from "../js/pad-protocol.js";
import { createPadDevice } from "../js/pad-device.js";
import { createFakePad } from "./fake-pad.js";

// The device backup is kept out of the repo; tests that need it are skipped without it.
const backupUrl = new URL("../smc-pad-backup-2026-12-18/presets-all.bin", import.meta.url);
const backup = existsSync(backupUrl) ? new Uint8Array(readFileSync(backupUrl)) : null;
const needsBackup = { skip: backup ? false : "no local pad backup" };
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const notes = (layout) => Array.from({ length: 16 }, (_, i) => 36 + P.screenPadFor(i, layout));
const red = Array(16).fill([250, 0, 0]);

async function connected(options) {
  const pad = createFakePad(backup, options);
  Object.defineProperty(globalThis, "navigator", { value: pad, configurable: true });
  const device = createPadDevice({ timeout: 60, probeTimeout: 30 });
  await device.connect();
  return { pad, device };
}

test("messages match the captured MidiSuite packets", () => {
  assert.equal(hex(P.identifyMessage()), "f000324500000040" + "7ff7");
  assert.equal(hex(P.saveMessage()), "f0003209410000400200000000000000007a01f7");
  assert.equal(hex(P.encode(P.OP.ACK, [0])), "f0003201080000000" + "07f01f7");
  // Requests and the reply below were exchanged with the real pad.
  assert.equal(hex(P.readMessage(4, 0, 8)), "f000320d41000000020000000000010000" + "7301f7");
  const reply = Buffer.from("f000320d010100000200000000000100002001481100000000003e00f7", "hex");
  assert.equal(hex(P.decode(Uint8Array.from(reply)).body), "0400000000080000a000320200000000");
});

test("round trips and rejects damaged messages", () => {
  for (const size of [1, 6, 7, 8, 255, 264]) {
    const body = Array.from({ length: size }, (_, i) => (i * 37) & 255);
    assert.deepEqual([...P.decode(P.encode(P.OP.READ, body)).body], body);
  }
  const bad = P.saveMessage();
  bad[10] ^= 1;
  assert.equal(P.decode(bad), null);
});

test("refuses writes outside presets and runtime settings", () => {
  assert.throws(() => P.writeMessage(3, 0, [1]));
  assert.throws(() => P.writeMessage(5, P.ALL_SIZE - 1, [1, 2]));
  assert.throws(() => P.writeMessage(5, 0, []));
});

test("real backup validates; damaged or wrong files do not", needsBackup, () => {
  assert.ok(P.validPresets(backup));
  assert.ok(!P.validPresets(backup.slice(1)));
  const broken = backup.slice();
  broken[0] = 9;
  assert.ok(!P.validPresets(broken));
});

test("screen layout flips rows", () => {
  assert.deepEqual([0, 3, 12, 15].map((i) => P.screenPadFor(i, "screen")), [12, 15, 0, 3]);
  assert.equal(P.screenPadFor(5, "mpc"), 5);
});

test("connect reads everything, writes nothing, and leaves other gear alone", needsBackup, async () => {
  const { pad, device } = await connected();
  assert.equal(pad.options.sysex, true);
  assert.equal(hex(device.presets), hex(backup));
  assert.equal(pad.writes.length, 0);
  assert.equal(pad.otherGearMessages, 0);
});

test("setup changes only the chosen bank, then revert restores it exactly", needsBackup, async () => {
  const { pad, device } = await connected();
  await device.setupBank(3, 1, notes("screen"), red);
  assert.equal(P.readPad(pad.presets, 3, 1, 0).number, 48);
  assert.equal(P.readPad(pad.presets, 3, 1, 12).number, 36);
  assert.deepEqual(P.readPad(pad.presets, 3, 1, 9), { type: 0, channel: 9, number: 41, min: 0, max: 127, rgb: [250, 0, 0], control: 0 });
  assert.equal(pad.runtime[7], 3);
  const from = P.padOffset(3, 1, 0);
  const tail = P.controlsOffset(3);
  pad.presets.forEach((v, i) => {
    const allowed = (i >= from && i < from + 16 * 26) || (i >= tail && i <= tail + 16);
    if (!allowed) assert.equal(v, backup[i]);
  });
  assert.ok(device.unsaved && device.changed);
  await device.revert();
  assert.equal(hex(pad.presets), hex(backup));
  assert.equal(pad.runtime[7], 0);
  assert.ok(!device.changed);
  assert.equal(pad.saves, 0);
});

test("flash restores the colour and does not mark changes", needsBackup, async () => {
  const { pad, device } = await connected();
  await device.flash(0, 2, 4, [250, 250, 250], 1);
  assert.equal(hex(pad.presets), hex(backup));
  assert.equal(pad.writes.length, 2);
  assert.ok(!device.unsaved);
});

test("save is only sent when asked", needsBackup, async () => {
  const { pad, device } = await connected();
  await device.setColors(0, 2, red);
  assert.equal(pad.saves, 0);
  await device.save();
  assert.equal(pad.saves, 1);
  assert.ok(!device.unsaved);
});

test("restores a full backup or one preset, and refuses junk", needsBackup, async () => {
  const { pad, device } = await connected();
  await device.setColors(0, 2, red);
  await device.restore(backup);
  assert.equal(hex(pad.presets), hex(backup));
  await device.restore(backup.slice(P.PRESET_SIZE, 2 * P.PRESET_SIZE), 3);
  assert.equal(hex(pad.presets.slice(3 * P.PRESET_SIZE)), hex(backup.slice(P.PRESET_SIZE, 2 * P.PRESET_SIZE)));
  const writes = pad.writes.length;
  await assert.rejects(device.restore(new Uint8Array(2931).fill(255), 0), /not an SMC-PAD/);
  assert.equal(pad.writes.length, writes);
});

test("failures are reported and the queue survives them", needsBackup, async () => {
  const { pad, device } = await connected();
  pad.dropWrites = true;
  await assert.rejects(device.setColors(0, 2, red), /did not keep/);
  pad.dropWrites = false;
  pad.rejectWrites = true;
  await assert.rejects(device.setColors(0, 2, red), /rejected/);
  pad.rejectWrites = false;
  pad.garbleNextRead = true;
  await device.refresh();
  await device.setColors(0, 2, red);
  assert.deepEqual(P.readPad(pad.presets, 0, 2, 15).rgb, [250, 0, 0]);
  pad.unplug();
  assert.equal(device.info, null);
  await assert.rejects(device.refresh(), /not connected/);
});

test("untested firmware is read-only; other models are refused", needsBackup, async () => {
  const { pad, device } = await connected({ identity: "SMC-PAD Pocket_100" });
  await assert.rejects(device.setColors(0, 2, red), /untested/);
  await assert.rejects(device.save(), /untested/);
  assert.equal(pad.writes.length + pad.saves, 0);
  await assert.rejects(connected({ identity: "SMC-PAD_010" }), /only the SMC-PAD Pocket/);
});

test("live lights show on the pad but never reach its settings or a save", needsBackup, async () => {
  const { pad, device } = await connected();
  const wait = () => new Promise((done) => { setTimeout(done, 40); });
  const before = pad.presets.slice();
  device.setLights(new Map([[2, [250, 250, 250]]]));
  await wait();
  assert.equal(pad.writes.length, 1);
  const at = pad.writes[0].offset;
  assert.deepEqual([...pad.presets.slice(at, at + 3)], [250, 250, 250]);
  assert.deepEqual(device.presets, before);
  assert.equal(device.unsaved, false);
  assert.equal(device.changed, false);

  // A save must happen with the pad's own colours. The light comes back after it.
  let atSave = null;
  Object.defineProperty(pad, "saves", { get: () => 0, set: () => { atSave = pad.presets.slice(); } });
  await device.save();
  assert.deepEqual(atSave, before);
  await wait();
  assert.deepEqual([...pad.presets.slice(at, at + 3)], [250, 250, 250]);

  device.setLights(new Map());
  await wait();
  assert.deepEqual(pad.presets, before);
});

test("quick light changes end on the latest one", needsBackup, async () => {
  const { pad, device } = await connected({ delay: 2 });
  const before = pad.presets.slice();
  for (let i = 0; i < 40; i += 1) device.setLights(new Map([[i % 16, [250, 250, 250]]]));
  device.setLights(new Map());
  await new Promise((done) => { setTimeout(done, 100); });
  assert.deepEqual(pad.presets, before);
  assert.ok(pad.writes.length < 10);
});

test("the pad only counts as connected once its settings are read", needsBackup, async () => {
  const pad = createFakePad(backup, { delay: 2 });
  Object.defineProperty(globalThis, "navigator", { value: pad, configurable: true });
  const device = createPadDevice({ timeout: 60, probeTimeout: 30 });
  const connecting = device.connect();
  let early = 0;
  const timer = setInterval(() => { if (device.info && !device.presets) early += 1; device.setLights(new Map([[0, [250, 0, 0]]])); }, 1);
  await connecting;
  clearInterval(timer);
  assert.equal(early, 0);
  assert.equal(device.info.writable, true);
});

test("a flash doesn't hold up the lights of playing pads", needsBackup, async () => {
  const { pad, device } = await connected();
  const before = pad.presets.slice();
  const flashing = device.flash(0, 2, 4, [250, 250, 250], 60);
  device.setLights(new Map([[7, [250, 250, 250]]]));
  await new Promise((done) => { setTimeout(done, 25); });
  assert.deepEqual([...P.readPad(pad.presets, 0, 2, 7).rgb], [250, 250, 250]);
  assert.deepEqual([...P.readPad(pad.presets, 0, 2, 4).rgb], [250, 250, 250]);
  device.setLights(new Map());
  await flashing;
  assert.deepEqual(pad.presets, before);
});

test("lights stand out from the pad's own colour", () => {
  assert.deepEqual(P.contrastColor([250, 0, 0]), [250, 250, 250]);
  assert.deepEqual(P.contrastColor([250, 250, 0]), [0, 0, 250]);
  assert.deepEqual(P.contrastColor([0, 250, 250]), [250, 0, 0]);
  assert.notDeepEqual(P.contrastColor([250, 250, 250]), [250, 250, 250]);
});
