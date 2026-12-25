# Guardian Universal — Build Log

Brand-new standalone universal live-sound monitor, AI audio engineer, setlist/scene tracker, recall-filter safeguard engine, and wiring guide covering **17 Allen & Heath and Behringer consoles** (`SQ-5/6/7`, `Qu-16/24/32/Pac/SB`, `Avantis`, `dLive`, `CQ-12T/18T/20B`, `XR12/XR16/X18/XR18`, `X32/M32`, and `WING`).

## v1.8 — `Guardian-Universal-v1.8.zip` (`package.json`: `1.8.0`, 29 files, 429,232 B)
*Diff vs `v1.7`: +0 added, ~2 changed, -0 removed (GitHub Actions `.exe` / Linux build hardening)*

### Added
- None.

### Changed / Fixed
- `.github/workflows/build-installers.yml` (`+205 B`): Added `permissions: contents: read`, `env: CSC_IDENTITY_AUTO_DISCOVERY: 'false'` on both jobs for unsigned Windows builds, `if-no-files-found: error` on `actions/upload-artifact@v4`, moved `pnpm/action-setup@v4` before `actions/setup-node@v4`, pinned `node-version: 22` LTS, and deliberately omitted `cache: 'pnpm'` (which fails when no `pnpm-lock.yaml` exists).
- `package.json` (`+74 B`): Set `build.nsis.perMachine: false` (no UAC admin prompt required), added explicit `"!**/__pycache__/**"` and `"!**/*.pyc"` exclusions to `build.files`, and bumped version to `1.8.0`.

### Removed / Deleted
- None.

### Verified
- PyYAML workflow validation passed; binary header audit confirmed `assets/guardian.ico` is a true 6-size 32-bpp Windows ICO (`16`–`256×256`) and `assets/guardian-shield.png` is a valid `512×512` 8-bit RGBA PNG; read-only `chmod 0555` ASAR simulation test confirmed all writes go to `app.getPath('userData')`.

## v1.7 — `Guardian-Universal-v1.7.zip` (`package.json`: `1.7.0`, 29 files, 429,119 B)
*Diff vs `v1.6`: +0 added, ~6 changed, -0 removed (sandbox security & parity audit fixes)*

### Added
- None.

### Changed / Fixed
- `serve.py` (`+36 B`): Fixed **HIGH** URL-encoded path-traversal bypass (`GET /%2e%2e/package.json` previously returned HTTP `200`) by calling `urllib.parse.unquote()` and rejecting `\x00` null bytes before checking `..` / `\` / `resolve()`.
- `universal_backend.py` (`+468 B`): Fixed **HIGH** `ValueError` crash on non-numeric BPM input (`bpm='abc'`) in `calculate_fx_preset()` and `update_setlist()` with safe numeric/`NaN`/non-positive coercion to `120 BPM` matching Node.js.
- `electron-main.cjs` (`+527 B`): Fixed **MEDIUM** unwrapped `decodeURIComponent()` crash on malformed percent-encoding (now returns HTTP `400` JSON) and returned explicit HTTP `403` JSON for traversal attempts.
- `console_profiles.json`, `index.html`, `package.json`: Bumped version and cache-busting to `1.7.0` / `?v=1.7`.

### Removed / Deleted
- None.

### Verified
- 4/4 traversal vectors (`../`, `%2e%2e`, `..%2f`, nested) returned HTTP `403`; malformed JSON, invalid console ID, and empty `import-bundle` returned HTTP `400`; all BPM edge cases (`0`, `-50`, `999`, `'abc'`, `None`, `''`) clamped safely; **17/17 consoles** hard-blocked `/ch/01/aux/01`, `/ch/01/48v`, and `/ch/01/source`; bundle imports passed across all 8 families.

## v1.6 — `Guardian-Universal-v1.6.zip` (`package.json`: `1.6.0`, 29 files, 428,906 B)
*Diff vs `v1.5`: +0 added, ~5 changed, -0 removed (dynamic Connection Guide tab)*

### Added
- Dedicated scrollable **`Connection Guide`** tab (`index.html`, `universal-ui.js`, `universal-ui.css`) featuring a dynamic 100% offline inline SVG wiring diagram (`Console` → `Booth Router / Switch` → `Guardian Laptop`, plus automatic `2-Ch USB Audio Interface` fallback node when a console lacks multitrack USB-B), Quick IP/Port/Audio Card, 3-step hookup checklist, and `Preview Console` dropdown.

### Changed / Fixed
- `console_profiles.json` (`+17,206 B`): Added `connectionGuide` metadata to all 17 profiles (no Dante card required); corrected Allen & Heath **Qu** MIDI-over-TCP port to **`51326`**; honestly marked `Avantis`, `dLive`, `XR12`, and `XR16` as requiring a 2-ch USB interface fallback for live RTA without an option card.
- `index.html` (`+2,152 B`), `universal-ui.css` (`+1,878 B`), `universal-ui.js` (`+9,988 B`), `package.json`: Added Connection Guide UI/SVG renderer and bumped to `1.6.0` / `?v=1.6`.

### Removed / Deleted
- None.

### Verified
- All 17 `connectionGuide` entries, offline logo paths, HTTP `200` on 21 `?v=1.6` routes/assets/10 SVGs, pure ASCII CRLF `.bat`, zero external URLs, and exact 8-row `Live dashboard` grid passed.

## v1.5 — `Guardian-Universal-v1.5.zip` (`package.json`: `1.5.0`, 29 files, 423,612 B)
*Diff vs `v1.4`: +0 added, ~7 changed, -0 removed (Setlist & Scenes, Recall Filters, BPM/Room FX Calc)*

### Added
- Dedicated scrollable **`Setlist & Scenes`** tab (`index.html`, `universal-ui.js`, `universal-ui.css`) + compact live top-bar scene/song badge (`#uSceneBadge`).
- Persisted setlist CRUD (`guardian_universal_setlists.json`), **Real-Time Board Scene Tracking** (OSC polling for X-Air `/-snap/index`, X32 `/-show/prepos/current`, WING `/snap/index`; MIDI Program Change `0xC0` listener for A&H TCP `51325`), Saved/Unsaved indicator, and timestamped Scene Activity Feed.
- **Hard Recall Filter / IEM Safeguard Matrix** (10 categories with `Aux / IEM Sends & Mixes`, `48V Phantom Power`, and `Routing / Patch` checked **SAFE by default**, plus per-channel locks `1..N`), enforced strictly at the backend in `setParam` / `set_param`.
- **BPM + Room-Size FX Calculator** (`40–220 BPM`, Tap Tempo, 4 room profiles: `small_dead`, `medium_sanctuary`, `large_hall`, `reflective_wet`), MMCSB citations (`p.11–12`, `p.30`, `p.34–35`), `Save FX to Scene`, and `Apply FX to Board`.
- New REST endpoints in both `universal-backend.cjs` and `serve.py`: `GET/POST /api/setlist`, `GET /api/scenes/current`, `POST /api/scenes/recall`, `POST /api/scenes/save`, `GET/POST /api/recall-filters`, `POST /api/fx/calculate`, and `POST /api/fx/apply`.

### Changed / Fixed
- `universal-backend.cjs` (`+20,323 B`), `universal_backend.py` (`+19,874 B`), `serve.py` (`+1,473 B`), `universal-ui.js` (`+18,082 B`), `index.html` (`+5,987 B`), `universal-ui.css` (`+4,087 B`), `package.json`: Added full v1.5 backend/UI features and tuned fast-tempo room decay floors (`0.5 s` vocal / `0.3 s` drum) so `small_dead > large_hall > reflective_wet` cleanly at `140 BPM`.

### Removed / Deleted
- None.

### Verified
- Full Node.js & Python parity tests passed for setlist CRUD, dirty/save tracking, hard recall-filter blocking, and FX math (`72 BPM Medium`: `52 ms / 1.66 s` vocal, `25 ms / 0.91 s` drum; `140 BPM`: `1.03 s > 0.65 s > 0.52 s`); HTTP `200` on 21 `?v=1.5` routes/assets/10 SVGs.

## v1.4 — `Guardian-Universal-v1.4.zip` (`package.json`: `1.4.0`, 29 files, 407,860 B)
*Diff vs `v1.3`: +0 added, ~8 changed, -0 removed (multi-file & show-folder bundle importer)*

### Added
- `POST /api/console/import-bundle` across `universal-backend.cjs`, `universal_backend.py`, and `serve.py` supporting Behringer text/OSC (`.scn`, `.shw`, `.chn`, `.fxp`, `.fx`, `.snp`, `.cue`, `.rou`, `.sft`, `.lib`), WING JSON (`.snap`, `.json`, `.chan`, `.fx`), and honest Allen & Heath `.dat`/`.xml`/`.csv` binary cataloging.
- Diagnostics UI: accepted-formats badge strip, `Upload Console Files` (`multiple`), `Choose Show Folder` (`webkitdirectory`), `Apply recall-safes as AI Channel Locks` checkbox, 5-stat summary strip, Active Scene dropdown switcher, tabbed chip preview (`Channels`, `Scenes`, `Libraries`, `FX`, `Safeguards`), and 1-line binary honesty note.

### Changed / Fixed
- `console_profiles.json` (`+5,476 B`): Added `acceptedExtensions` and `importHint` to all 17 profiles.
- `universal-backend.cjs` (`+12,002 B`), `universal_backend.py` (`+10,848 B`), `universal-ui.js` (`+10,116 B`), `universal-ui.css` (`+3,458 B`), `index.html` (`+1,311 B`), `serve.py` (`+310 B`), `package.json`: Added bundle importer, fixed Python WING JSON DSP/FX parity, and upgraded `inferChannelRole()` for `HAT`, `RACK`, `FLOOR`, `CUES`/`CUE`, `ROOM`, `HH`, and `LAV`.

### Removed / Deleted
- None.

### Verified
- Node.js & Python parity tests passed on X32, WING, SQ-6 binary show folders, and all `NCC Main.rpp` role abbreviations; HTTP `200` on 18 `?v=1.4` assets and 10 offline SVGs.

## v1.3 — `Guardian-Universal-v1.3.zip` (`package.json`: `1.3.0`, 29 files, 399,678 B)
*Diff vs `v1.2`: +0 added, ~4 changed, -0 removed (sandbox audit & hardening)*

### Added
- None.

### Changed / Fixed
- `serve.py` (`+439 B`): Added explicit `..` / `\` and `resolve().startswith(...)` path-traversal guard returning HTTP `403` JSON.
- `app.js` (`+265 B`): Added null guards for unmounted legacy DOM refs (`#setupProgress`, `#showFolderInput`, `#rppFileInput`, MIDI elements).
- `index.html` (`+90 B`), `package.json`: Bumped cache-busting to `?v=1.3` / `1.3.0`.

### Removed / Deleted
- None.

### Verified
- Sandbox audit confirmed zero stray files, zero broken relative paths, HTTP `403` traversal protection, and clean startup.

## v1.2 — `Guardian-Universal-v1.2.zip` (`package.json`: `1.2.0`, 29 files, 399,471 B)
*Diff vs `v1.1`: +0 added, ~3 changed, -0 removed*

### Added
- None.

### Changed / Fixed
- `universal-ui.js` (`+307 B`), `index.html`, `package.json`: Verified and fixed console brand/series logo switching across all 17 profiles and all 3 Welcome/Header selection paths (`Select & Configure`, `Start in Simulator`, and `init()`).

### Removed / Deleted
- None.

### Verified
- Confirmed all 17 profiles map 1-to-1 to their exact brand and series SVGs in `assets/logos/`.

## v1.1 — `Guardian-Universal-v1.1.zip` (`package.json`: `1.1.0`, 29 files, 399,392 B)
*Diff vs `v1.0`: +11 added, ~6 changed, -0 removed (offline official console logos)*

### Added
- `assets/logos/allen-heath.svg`, `behringer.svg` (brand wordmarks)
- `assets/logos/series-sq.svg`, `series-qu.svg`, `series-avantis.svg`, `series-dlive.svg`, `series-cq.svg`, `series-xair.svg`, `series-x32.svg`, `series-wing.svg` (series badges)
- `assets/logos/README.txt`

### Changed / Fixed
- `console_profiles.json` (`+3,334 B`), `universal-ui.css` (`+1,149 B`), `index.html` (`+975 B`), `universal-ui.js` (`+611 B`), `README.md` (`+341 B`), `package.json` (`+92 B`): Wired 100% offline local logos into Welcome picker, header, Diagnostics, and Console & AI panel.

### Removed / Deleted
- None.

### Verified
- All 10 SVGs served locally with HTTP `200` and zero external URLs.

## v1.0 — `Guardian-Universal-v1.0.zip` (`package.json`: `1.0.0`, 18 files, 393,471 B)
*Initial standalone universal project supporting 17 Allen & Heath + Behringer consoles.*

### Added
- `console_profiles.json` (`9,052 B`), `universal-backend.cjs` (`26,410 B`), `universal_backend.py` (`22,107 B`), `universal-ui.js` (`29,939 B`), `universal-ui.css` (`13,110 B`), `serve.py` (`5,392 B`), `electron-main.cjs` (`3,093 B`), `index.html` (`19,239 B`), `app.js` (`59,739 B`), `styles.css` (`37,553 B`), `knowledge_base.json` (`15,548 B`), `package.json` (`1,914 B`), `Launch Guardian Universal.bat` (`1,282 B`), `README.md` (`2,664 B`), `.gitignore`, `.github/workflows/build-installers.yml`, `assets/guardian-shield.png`, `assets/guardian.ico`.

### Changed / Fixed
- Initial release with Welcome soundboard picker, adaptive channel/FX/protocol configuration, dual Node/Python backends, 78-page MMCSB knowledge base, dark-mode native dropdowns, and exact 8-row zero-clipping `Live dashboard` grid.

### Removed / Deleted
- None.

### Verified
- Clean 18-file baseline built independently without modifying `SQ-Guardian-AI-v2.2.zip` or `Guardian-XR18-AI-v2.3.zip`.
