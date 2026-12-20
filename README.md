# yt-mpc-local

A local fork of [YPC](https://ypc2000.fun/) — an MPC-style pad sampler for YouTube videos by [@halfpast.life](https://www.instagram.com/halfpast.life/).

This project started from the public YPC client and has grown into a self-contained offline app with playlist workflows, per-pad locking for cross-track kits, and an extra hardware skin. Not affiliated with YouTube or the original author.

## What’s different from the original

- **Playlists** — paste a playlist URL (`list=…`), open the left-edge drawer, and switch tracks while keeping per-track pad banks.
- **Pad Lock** — lock a pad to the current track so it survives playlist changes, Load, Randomize, and Reset. Locked pads play their bound video and work in the sequencer for cross-track kits.
- **Pad setup** — configure an M-VAVE SMC-PAD Pocket from the app: matching notes and LED colours, backup, and restore.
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

## SMC-PAD Pocket

Connect the pad by USB, close MidiSuite, then click **Pad** next to **MIDI** (Chrome or Edge). The browser asks for permission to control MIDI devices.

- **Set up this bank for yt-mpc** assigns the 16 notes and colours. *Match the screen* puts Pad 1 at the top left, like the on-screen grid.
- Changes are temporary until **Save to pad**, which stores all four presets.
- **Back up** downloads all four presets. **Restore** accepts that file, or a single `.spp` preset.
- Only firmware 004 can be changed. Other versions are read-only.

Run the tests with `node --test tests/`. Most need a local pad backup at `smc-pad-backup-2026-12-18/presets-all.bin`, which is not in the repo; they are skipped without it.

## Credit

Inspired by and originally based on [ypc2000.fun](https://ypc2000.fun/). Thank you to [@halfpast.life](https://www.instagram.com/halfpast.life/) for the idea and the original instrument.

The SMC-PAD Pocket protocol was documented by [DiscoFloor](https://github.com/krisvandecruys/DiscoFloor) (MIT).
