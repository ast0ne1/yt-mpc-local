# yt-mpc-local

A local fork of [YPC](https://ypc2000.fun/) — an MPC-style pad sampler for YouTube videos by [@halfpast.life](https://www.instagram.com/halfpast.life/).

This project started from the public YPC client and has grown into a self-contained offline app with playlist workflows, per-pad locking for cross-track kits, and an extra hardware skin. Not affiliated with YouTube or the original author.

## What’s different from the original

- **Playlists** — paste a playlist URL (`list=…`), open the left-edge drawer, and switch tracks while keeping per-track pad banks.
- **Pad Lock** — lock a pad to the current track so it survives playlist changes, Load, Randomize, and Reset. Locked pads play their bound video and work in the sequencer for cross-track kits.
- **Pad setup** — configure an M-VAVE SMC-PAD Pocket from the app: matching notes and LED colours, backup, and restore.
- **Record an input** — record an M-VAVE FM-1 (or any audio input) and chop it onto the pads, mixed with YouTube pads if you like.
- **Chop** — mark your own cuts while you watch, trim them with start and end handles, and put them on pads.
- **Loop** — a pad can repeat until you hit it again.
- **Sample skin** — third theme alongside Live and 2000XL.
- **Background title enricher** — playlist track titles fill in without visiting every song (cue-only scout player; no API key).
- **Local-only** — analytics disabled; state stays in the browser’s `localStorage`.

Core YPC behaviour is still here: 4×4 pads, slices, rates, keyboard/MIDI, step sequencer, share links, and export/import.

# Developer Notes:
Built for fun in Cursor over a few hours after stumbling across the original.
Yes, i know..JAVCM (just another vibe coded monstrosity)

## Run

Needs network access for the YouTube IFrame API. Serve from **localhost** (not a raw IP), or many music videos will refuse to embed.

```bash
npm install
npm start
```

Or on Windows: double-click `start-ypc.bat`.

Open [http://localhost:4173](http://localhost:4173).

## Usage notes

- Themes: **Live** / **2000XL** / **Sample** (top-right). Default is **2000XL**.
- **Lock / Unlock** sits in the pad editor. Unlock keeps the pad as-is until you press **Load** to refill from the current track’s saved bank.
- Share links carry locked pads; export/import do too. Share/import replaces the kit wholesale.
- Pad banks are stored per video ID; locked pads use a global overlay so they survive reload.
- Hard-refresh (`Ctrl+Shift+R`) after updates so fonts and CSS reload.

## Chopping by hand

Click **Chop** next to **Loop**. The controls under the video change to the chop panel.

1. Press **Space** to play the video. Press **M** to start a cut and **N** to end it. If you press M again first, that ends the cut before it. Slow the video down if it's hard to hit.
2. Drag the two handles to trim. Letting go plays the part you moved. The arrow keys move the last handle you used by 10 ms, or 100 ms with Shift. **B** plays the whole cut.
3. Press **Put on a pad**, then hit the pad you want, by mouse, keyboard or MIDI. **Fill pads** puts all your cuts on the free pads in order.

- Hit any pad to trim that one, including the auto-filled ones and recordings. Recordings show their waveform; YouTube's sound can't be read, so its cuts don't have one.
- **Random** leaves your own cuts alone. **Reset** clears them. **Undo** goes one step back, but doesn't cover trims to recordings.
- Cuts that aren't on a pad yet are saved in this browser, but share links and exports only include the pads.

## Looping a pad

Select a pad and press **Loop**. Hit the pad to start it, and again to stop it. Recordings loop without a gap. YouTube pads can have a short gap, because the player has to jump back. The sequencer plays looping pads once per step.

## SMC-PAD Pocket

Connect the pad by USB, close MidiSuite, then click **Pad** next to **MIDI** (Chrome or Edge). The browser asks for permission to control MIDI devices.

- **Flip the rows** if hitting the bottom row plays the top row on screen. The pad counts from the bottom left, yt-mpc from the top left. This is saved in the browser, changes nothing on the pad, and leaves other MIDI gear alone.
- **Light up pads while they play or loop** lights a pad while it sounds: white, or red or blue if the pad is already bright. These lights are never saved to the pad. MIDI has to be on.
- **Colour** a pad by clicking it in the dialog and then changing the colour. Only that pad changes, unless you press **Use on all pads**.
- **Set up this bank for yt-mpc** assigns the 16 notes and colours. *Match the screen* puts Pad 1 at the top left, like the on-screen grid.
- Changes are temporary until **Save to pad**, which stores all four presets.
- **Back up** downloads all four presets. **Restore** accepts that file, or a single `.spp` preset. Restoring is temporary too, until you press **Save to pad**.
- Only firmware 004 can be changed. Other versions are read-only.

Run the tests with `node --test`. Most need a local pad backup at `smc-pad-backup-2026-12-18/presets-all.bin`, which is not in the repo; they are skipped without it.

## Recording an FM-1

Connect the FM-1 by USB, then click **Input** next to **Pad** (Chrome or Edge). The browser asks for the microphone, because that's how it sees audio inputs. Windows may call the FM-1 "Line (Felucca)".

1. Stop the FM-1. Set **Length** and **BPM** to match its loop.
2. Press **Record**, then press play on the FM-1. Recording starts on the first sound and stops by itself after the chosen bars.
3. Press **Chop onto pads**: all 16, the top 8 or the bottom 8. The other pads keep playing YouTube.
4. Click a chop on the waveform to play it, and drag its edges to adjust it. The left and right arrow keys move the start of the selected chop.

- **Pad rate** changes the pitch of a recording, as on a hardware sampler. **Pad slice** shortens it; *Global* plays the whole chop.
- Recordings stay in this browser and come back after a reload. Clearing the site's data deletes them, and share links and exports don't include them, so use **Download WAV** to keep one.
- Recorded pads lie on top of the YouTube bank. **Give this pad back to YouTube** brings the old pad back.

## Credit

Inspired by and originally based on [ypc2000.fun](https://ypc2000.fun/). Thank you to [@halfpast.life](https://www.instagram.com/halfpast.life/) for the idea and the original instrument.

The SMC-PAD Pocket protocol was documented by [DiscoFloor](https://github.com/krisvandecruys/DiscoFloor) (MIT).
