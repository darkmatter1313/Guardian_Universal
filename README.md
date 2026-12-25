# Guardian Universal v1.0 — Allen & Heath + Behringer Monitor & AI Engineer

A **standalone, separate project** that works across **17 Allen & Heath and Behringer digital mixers** from a single Welcome Screen picker, keeping your existing `SQ-Guardian-AI` and `Guardian-XR18-AI` projects completely untouched.

## Supported Soundboards (`console_profiles.json`)

- **Allen & Heath (MIDI-over-TCP `51325` + USB-B MIDI NRPN):**
  - `SQ-5` (48 ch, 8 RackExtra FX), `SQ-6` (48 ch, 8 RackExtra FX), `SQ-7` (48 ch, 8 RackExtra FX)
  - `Qu-16` (16 ch, 4 FX), `Qu-24` (24 ch, 4 FX), `Qu-32` (32 ch, 4 FX), `Qu-Pac / Qu-SB` (32 ch, 4 FX)
  - `Avantis` (64 ch, 12 RackExtra FX), `dLive` (64 active strips, 16 RackExtra FX)
  - `CQ-12T` (12 ch, 2 FX), `CQ-18T` (18 ch, 4 FX), `CQ-20B` (20 ch, 4 FX)
- **Behringer (OSC over UDP):**
  - `X-Air XR12` (12 ch, 4 FX, UDP `10024`), `X-Air XR16` (16 ch, 4 FX, UDP `10024`), `X-Air X18 / XR18` (18 ch, 4 FX, UDP `10024`)
  - `X32` (`Full / Compact / Producer / Rack / Core`, 32 ch, 8 FX, UDP `10023`)
  - `WING` (`Full / Compact / Rack`, 48 ch, 16 FX, UDP `2223`)

## Quick Start on Windows

1. Unzip `Guardian-Universal-v1.1.zip` and double-click **`Launch Guardian Universal.bat`**.
2. On the **Welcome / Soundboard Picker**, pick your mixer (and click **Select & Configure** or **Start in Simulator**).
3. The app automatically configures:
   - Channel count, FX slot count, protocol (`OSC UDP` vs `MIDI-over-TCP`), port, and default IP hint.
   - USB audio auto-detect regex.
   - Scene/config importer (`.scn` for X-Air/X32, `.snap`/`.json` for WING, show folder for Allen & Heath, plus universal **Reaper `.rpp`** track import).
   - Smart **`inferChannelRole()`** mapping for all 11 MMCSB roles (`vocal`, `speech`, `kick`, `snare`, `tom`, `overhead`, `bass`, `acoustic`, `electric`, `keys`, `track`).
4. Click **`Change Console`** in the top bar anytime to switch mixers.

## Built-In AI Engineer & MMCSB Knowledge Base

Includes the full 78-page local-first **`knowledge_base.json`** (from *Mastering.com's Mixing & Mastering Cheat Sheet Binder*):
- **Monitor / Coach** | **AI Assist** | **AI Auto-Mix** + instant red **`STOP AI`** button.
- Per-channel **Lock**, slew limits, plain-English **AI Action Log** citing exact `MMCSB` page numbers, persistent **Snapshots**, and searchable **`MMCSB Mix Guide / Ask AI`**.

## Zero-Dependency Dual Backends

- **Electron `.exe`:** `universal-backend.cjs` (pure Node.js `net`, `dgram`, `fs`, `path` — zero `"json missing"` errors, snapshots saved in `userData`).
- **Python launcher:** `universal_backend.py` + `serve.py` (pure Python 3 stdlib — zero `pip install` required).

## Offline Console Logos (`assets/logos/`)

All brand and series logos are bundled locally as offline SVGs inside `assets/logos/` (zero internet required; included inside the Electron `.exe` via `assets/**/*`). You can drop official manufacturer press-kit SVGs/PNGs into `assets/logos/` using the same filenames anytime with no code edits.
