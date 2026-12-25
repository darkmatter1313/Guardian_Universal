/**
 * Pure Node.js universal backend for Guardian Universal (Electron .exe edition).
 * Supports Allen & Heath (MIDI-over-TCP 51325) and Behringer (OSC-over-UDP 10024/10023/2223).
 * Uses ONLY Node built-ins (net, dgram, fs, path) — zero extra npm dependencies.
 */
'use strict';

const dgram = require('node:dgram');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const VALID_ROLES = new Set(['vocal', 'speech', 'kick', 'snare', 'tom', 'overhead', 'bass', 'acoustic', 'electric', 'keys', 'track']);

const FX_CATALOG = [
  { id: 0, name: 'Hall Reverb', category: 'Reverb' },
  { id: 1, name: 'Plate Reverb', category: 'Reverb' },
  { id: 2, name: 'Chamber Reverb', category: 'Reverb' },
  { id: 3, name: 'Room Reverb', category: 'Reverb' },
  { id: 4, name: 'Stereo Delay', category: 'Delay' },
  { id: 5, name: 'Slapback Delay', category: 'Delay' },
  { id: 6, name: 'Chorus', category: 'Modulation' },
  { id: 7, name: 'Doubler / Mod', category: 'Modulation' },
  { id: 8, name: 'De-Esser', category: 'Vocal' },
  { id: 9, name: 'GEQ (31-Band)', category: 'EQ' },
  { id: 10, name: 'Multiband Comp', category: 'Dynamics' },
  { id: 11, name: 'Opto Compressor', category: 'Dynamics' },
];

const DEFAULT_NAMES = [
  ['Lead Vocal', 'vocal'], ['BGV 1', 'vocal'], ['BGV 2', 'vocal'], ['Pastor Lav', 'speech'],
  ['Acoustic Gtr', 'acoustic'], ['Elec Gtr L', 'electric'], ['Elec Gtr R', 'electric'], ['Keys L', 'keys'],
  ['Keys R', 'keys'], ['Bass DI', 'bass'], ['Kick In', 'kick'], ['Snare Top', 'snare'],
  ['Hi-Hat', 'overhead'], ['Rack Tom', 'tom'], ['Floor Tom', 'tom'], ['Overhead L', 'overhead'],
  ['Overhead R', 'overhead'], ['Tracks', 'track'],
];

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
const clone = (v) => JSON.parse(JSON.stringify(v));
const timeNowStr = () => new Date().toTimeString().slice(0, 8);

function inferChannelRole(name) {
  const n = String(name || '').trim().toUpperCase();
  if (!n) return 'track';
  if (/\b(HI[-\s]?HAT|HIHAT|HAT)\b/.test(n)) return 'overhead';
  if (/\b(HH\s*\d+|HANDHELD|LAV\b|LAVALIER|PASTOR|PREACH|PULPIT|PODIUM|SPEECH|MC\b|MIC\b)\b/.test(n)) return 'speech';
  if (/\b(OH\b|OVERHEAD|CYMBAL|RIDE|CRASH|ROOM\b)/.test(n)) return 'overhead';
  if (/\b(KICK|BD\b|BASS\s*DRUM)\b/.test(n)) return 'kick';
  if (/\b(SNARE|SNR\b)\b/.test(n)) return 'snare';
  if (/\b(TOM\b|RACK\s*TOM|FLOOR\s*TOM|RACK|FLOOR|RT\s*\d*|FT\s*\d*)\b/.test(n)) return 'tom';
  if (/\b(BASS)\b/.test(n)) return 'bass';
  if (/\b(AG\b|A\s*GTR|ACOUSTIC)\b/.test(n)) return 'acoustic';
  if (/\b(EG\b|E\s*GTR|ELEC|ELECTRIC|GTR|GUITAR)\b/.test(n)) return 'electric';
  if (/\b(KEY|KEYS|PIANO|PNO|SYNTH|PAD|ORGAN|B3)\b/.test(n)) return 'keys';
  if (/\b(VOX|VOCAL|BGV|CHOIR|LEAD|SINGER|TENOR|ALTO|SOPRANO)\b/.test(n)) return 'vocal';
  if (/\b(TRACK|TRACKS|CLICK|GUIDE|CUES|CUE|LOOP|PLAYBACK|STEM)\b/.test(n)) return 'track';
  return 'track';
}

// --- OSC 1.0 minimal codec (Node Buffer) ---
function pad4Buf(buf) {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}
function oscStr(s) {
  return pad4Buf(Buffer.from(`${s}\0`, 'utf8'));
}
function oscEncode(address, ...args) {
  let tags = ',';
  const parts = [];
  for (const arg of args) {
    if (typeof arg === 'boolean') { tags += 'i'; const b = Buffer.alloc(4); b.writeInt32BE(arg ? 1 : 0, 0); parts.push(b); }
    else if (typeof arg === 'number' && Number.isInteger(arg)) { tags += 'i'; const b = Buffer.alloc(4); b.writeInt32BE(arg, 0); parts.push(b); }
    else if (typeof arg === 'number') { tags += 'f'; const b = Buffer.alloc(4); b.writeFloatBE(arg, 0); parts.push(b); }
    else { tags += 's'; parts.push(oscStr(String(arg))); }
  }
  return Buffer.concat([oscStr(address), oscStr(tags), ...parts]);
}
function oscDecode(buf) {
  if (!buf || !buf.length) return [];
  const readStr = (off) => {
    const end = buf.indexOf(0, off);
    const val = buf.toString('utf8', off, end === -1 ? buf.length : end);
    let next = (end === -1 ? buf.length : end) + 1;
    if (next % 4) next += 4 - (next % 4);
    return [val, next];
  };
  const [address, off1] = readStr(0);
  if (off1 >= buf.length) return [[address, []]];
  const [tags, off2] = readStr(off1);
  let off = off2;
  const args = [];
  if (tags.startsWith(',')) {
    for (const ch of tags.slice(1)) {
      if (ch === 'i' && off + 4 <= buf.length) { args.push(buf.readInt32BE(off)); off += 4; }
      else if (ch === 'f' && off + 4 <= buf.length) { args.push(buf.readFloatBE(off)); off += 4; }
      else if (ch === 's') { const [s, noff] = readStr(off); args.push(s); off = noff; }
    }
  }
  return [[address, args]];
}

// --- A&H MIDI NRPN helpers ---
function buildAhNrpnFader(midiCh, chIndex0, level01) {
  const status = 0xB0 + Math.max(0, Math.min(15, midiCh - 1));
  const v = Math.max(0, Math.min(16383, Math.round(clamp01(level01) * 16383)));
  return Buffer.from([status, 99, 0x40, status, 98, chIndex0 & 0x7F, status, 6, (v >> 7) & 0x7F, status, 38, v & 0x7F]);
}
function buildAhNrpnMute(midiCh, chIndex0, mute) {
  const status = 0xB0 + Math.max(0, Math.min(15, midiCh - 1));
  return Buffer.from([status, 99, 0x00, status, 98, chIndex0 & 0x7F, status, 6, 0x00, status, 38, mute ? 0x01 : 0x00]);
}

function buildStateForProfile(profile) {
  const channels = {};
  for (let i = 1; i <= profile.channels; i += 1) {
    const [name, role] = i <= DEFAULT_NAMES.length ? DEFAULT_NAMES[i - 1] : [`Input ${i}`, 'track'];
    const isVox = role === 'vocal' || role === 'speech';
    const isDrum = role === 'kick' || role === 'snare' || role === 'tom' || role === 'overhead';
    channels[String(i)] = {
      index: i, name, role,
      fader: i <= 4 ? 0.75 : isDrum ? 0.66 : 0.68,
      mute: 0, pan: 0.5,
      hpf: isVox ? 0.35 : (role === 'acoustic' || role === 'electric' || role === 'overhead') ? 0.25 : 0.0,
      hpfon: isVox ? 1 : 0,
      eq: { on: 1, 1: { f: 0.18, g: 0.5, q: 0.5 }, 2: { f: 0.38, g: 0.5, q: 0.5 }, 3: { f: 0.62, g: 0.5, q: 0.5 }, 4: { f: 0.82, g: 0.5, q: 0.5 } },
      gate: { on: (isDrum || role === 'speech') ? 1 : 0, thr: 0.28 },
      comp: { on: (isVox || role === 'bass' || role === 'kick' || role === 'snare') ? 1 : 0, thr: 0.62, ratio: 0.42, mgain: 0.08 },
      fx: Object.fromEntries(Array.from({ length: Math.min(8, profile.fxSlots) }, (_, k) => [String(k + 1), (role === 'vocal' && k < 2) ? (k === 0 ? 0.32 : 0.16) : 0.0])),
    };
  }
  const fx = {};
  for (let s = 1; s <= profile.fxSlots; s += 1) {
    const f = FX_CATALOG[(s - 1) % FX_CATALOG.length];
    fx[String(s)] = { type: f.id, name: f.name, par: { '01': 0.45, '02': 0.50, '03': 0.50, '04': 0.40 } };
  }
  return {
    info: { console: `${profile.brand} ${profile.name}`, ip: '', port: profile.port, protocol: profile.protocol, transport: 'Standby' },
    channels,
    lr: { fader: 0.75, mute: 0, eq: { on: 1 }, comp: { on: 1, thr: 0.84 } },
    fx,
  };
}

function parseScnLines(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.startsWith('/')) continue;
    const tokens = line.match(/"[^"]*"|\S+/g) || [];
    if (tokens.length < 2) continue;
    const addr = tokens[0];
    const rawVal = tokens[1].replace(/^"|"$/g, '');
    let val = rawVal;
    if (rawVal.toUpperCase() === 'ON') val = 1;
    else if (rawVal.toUpperCase() === 'OFF') val = 0;
    else if (/^-?\d+(\.\d+)?$/.test(rawVal)) val = Number(rawVal);
    out.push([addr, val]);
  }
  return out;
}


// === v1.5 Recall Filters, Setlist & BPM/Room-Size FX Engine ===
const RECALL_FILTER_DEFS = [
  { key: 'aux_iem', label: 'Aux / IEM Sends & Mixes', defaultSafe: true, desc: 'Protects musician in-ear monitor mixes & aux sends.' },
  { key: 'phantom_48v', label: '48V Phantom Power', defaultSafe: true, desc: 'Prevents accidental +48V toggles on condensers/DIs.' },
  { key: 'routing_patch', label: 'Routing / Patch', defaultSafe: true, desc: 'Protects input/output patching and stagebox sources.' },
  { key: 'preamp_trim', label: 'Preamp / Input Trim', defaultSafe: false, desc: 'Locks analog preamp gain & digital trim.' },
  { key: 'eq_hpf', label: 'EQ / HPF', defaultSafe: false, desc: 'Locks high-pass filters and 4-band EQ.' },
  { key: 'gate_comp', label: 'Gate / Dynamics / Comp', defaultSafe: false, desc: 'Locks noise gates and compressors.' },
  { key: 'fx_sends', label: 'FX Sends & Returns', defaultSafe: false, desc: 'Locks FX rack parameters and channel FX sends.' },
  { key: 'faders_mutes', label: 'Faders / Mutes', defaultSafe: false, desc: 'Locks channel faders, pans, and mute buttons.' },
  { key: 'main_lr', label: 'Main LR', defaultSafe: false, desc: 'Locks Main LR fader, EQ, and comp/limiter.' },
  { key: 'dca_mutegroups', label: 'DCAs / Mute Groups', defaultSafe: false, desc: 'Locks DCA assignments and mute groups.' },
];

const DEFAULT_RECALL_CATEGORIES = Object.fromEntries(RECALL_FILTER_DEFS.map((d) => [d.key, d.defaultSafe]));

const ROOM_PROFILES = {
  small_dead: { label: 'Small / Dead Room', decayScale: 1.15, voxSendDb: -8, voxDelaySendDb: -12, drumSendDb: -10, drumReturnDb: -6, hpfHz: 320, lpfHz: 7500 },
  medium_sanctuary: { label: 'Medium Sanctuary', decayScale: 0.95, voxSendDb: -11, voxDelaySendDb: -14, drumSendDb: -13, drumReturnDb: -9, hpfHz: 380, lpfHz: 6800 },
  large_hall: { label: 'Large Hall / Arena', decayScale: 0.72, voxSendDb: -15, voxDelaySendDb: -16, drumSendDb: -17, drumReturnDb: -13, hpfHz: 460, lpfHz: 6000 },
  reflective_wet: { label: 'Reflective / Hard-Surface Room', decayScale: 0.58, voxSendDb: -18, voxDelaySendDb: -17, drumSendDb: -20, drumReturnDb: -16, hpfHz: 520, lpfHz: 5400 },
};

function classifyParamFilter(paramPath) {
  const s = String(paramPath || '').toLowerCase();
  if (/^\/(?:aux|bus|iem)\//.test(s) || /\/(?:aux|iem|send)\//.test(s) || /^\/ch\/\d{2}\/mix\/\d{2}\//.test(s)) return 'aux_iem';
  if (/48v|phantom/.test(s)) return 'phantom_48v';
  if (/routing|patch|\/source$/.test(s)) return 'routing_patch';
  if (/trim|preamp\/gain|headamp\/.*\/gain|\/gain$/.test(s)) return 'preamp_trim';
  if (/\/(?:hpf|hpfon)$|\/eq\//.test(s)) return 'eq_hpf';
  if (/\/(?:gate|comp|dyn)\//.test(s)) return 'gate_comp';
  if (/^\/fx\/|\/fx\//.test(s)) return 'fx_sends';
  if (/^\/lr\//.test(s)) return 'main_lr';
  if (/^\/(?:dca|mgrp|mutegroup)\//.test(s)) return 'dca_mutegroups';
  if (/\/(?:fader|mute|pan)$|\/mix\/(?:fader|on)$/.test(s)) return 'faders_mutes';
  return '';
}

function calculateFxPreset(bpm = 120, roomSize = 'medium_sanctuary') {
  const safeBpm = Math.max(40, Math.min(220, Math.round(Number(bpm) || 120)));
  const roomKey = ROOM_PROFILES[roomSize] ? roomSize : 'medium_sanctuary';
  const room = ROOM_PROFILES[roomKey];
  const beatSec = 60 / safeBpm;
  const beatMs = 60000 / safeBpm;

  const quarterMs = Math.round(beatMs);
  const dottedEighthMs = Math.round(beatMs * 0.75);
  const eighthMs = Math.round(beatMs * 0.5);
  const sixteenthMs = Math.round(beatMs * 0.25);
  const slapbackMs = Math.round(Math.max(60, Math.min(120, beatMs * 0.25)));

  const vocalPreDelayMs = Math.round(Math.max(15, Math.min(65, beatMs / 16)));
  const vocalDecaySec = Math.round(Math.max(0.5, Math.min(3.2, beatSec * 2.1 * room.decayScale)) * 100) / 100;
  const drumPreDelayMs = Math.round(Math.max(5, Math.min(25, beatMs / 32)));
  const drumDecaySec = Math.round(Math.max(0.3, Math.min(1.8, beatSec * 1.15 * room.decayScale)) * 100) / 100;

  return {
    bpm: safeBpm,
    roomSize: roomKey,
    roomLabel: room.label,
    delays: { quarterMs, dottedEighthMs, eighthMs, sixteenthMs, slapbackMs },
    vocal: {
      preDelayMs: vocalPreDelayMs,
      decaySec: vocalDecaySec,
      reverbSendDb: room.voxSendDb,
      delaySendDb: room.voxDelaySendDb,
      delayTimeMs: dottedEighthMs,
      hpfHz: room.hpfHz,
      lpfHz: room.lpfHz,
    },
    drums: {
      preDelayMs: drumPreDelayMs,
      decaySec: drumDecaySec,
      snareTomSendDb: room.drumSendDb,
      returnLevelDb: room.drumReturnDb,
      hpfHz: Math.max(250, room.hpfHz - 60),
      lpfHz: room.lpfHz,
    },
    citations: ['MMCSB p.11', 'MMCSB p.12', 'MMCSB p.30', 'MMCSB p.34', 'MMCSB p.35'],
  };
}

class UniversalNodeBridge {
  constructor(appRoot, dataDir) {
    this.appRoot = appRoot;
    this.dataDir = dataDir || appRoot;
    this.profiles = JSON.parse(fs.readFileSync(path.join(this.appRoot, 'console_profiles.json'), 'utf8')).consoles;
    this.profile = this.profiles.find((p) => p.id === 'ah-sq6') || this.profiles[0];
    this.snapshotFile = path.join(this.dataDir, 'universal_snapshots.json');
    this.setlistFile = path.join(this.dataDir, 'guardian_universal_setlists.json');

    this.mode = 'sim';
    this.connected = false;
    this.ip = '';
    this.port = this.profile.port;
    this.midiChannel = 1;
    this.tcpSock = null;
    this.udpSock = null;
    this.keepaliveTimer = null;
    this.state = buildStateForProfile(this.profile);
    this.lastSyncAt = null;
    this.labelSource = '';
    this.importedCount = 0;
    this.snapshots = this._loadSnapshots();
    this.setlistStore = this._loadSetlistStore();
    this.currentScene = { index: 1, name: 'Scene 01', source: 'init', dirty: false, savedAt: null, updatedAt: Date.now() / 1000 };
    this.sceneActivity = [];
    this.aiConfig = { mixMode: 'monitor', profile: 'hybrid', maxStepDb: 1.5, lockedChannels: [...(this._getProfileFilterObj().lockedChannels || [])], actionLog: [] };
  }

  _loadSnapshots() {
    try {
      if (fs.existsSync(this.snapshotFile)) {
        const d = JSON.parse(fs.readFileSync(this.snapshotFile, 'utf8'));
        if (Array.isArray(d)) return d.slice(-20);
      }
    } catch (_) {}
    return [];
  }
  _saveSnapshots() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.snapshotFile, JSON.stringify(this.snapshots.slice(-20), null, 2), 'utf8');
    } catch (_) {}
  }

  _defaultSetlistStore() {
    return {
      title: 'Today\'s Service / Show',
      activeSongId: '',
      songs: [],
      recallFiltersByProfile: {},
    };
  }
  _loadSetlistStore() {
    try {
      if (fs.existsSync(this.setlistFile)) {
        const d = JSON.parse(fs.readFileSync(this.setlistFile, 'utf8'));
        if (d && typeof d === 'object') {
          return {
            title: String(d.title || 'Today\'s Service / Show'),
            activeSongId: String(d.activeSongId || ''),
            songs: Array.isArray(d.songs) ? d.songs : [],
            recallFiltersByProfile: (d.recallFiltersByProfile && typeof d.recallFiltersByProfile === 'object') ? d.recallFiltersByProfile : {},
          };
        }
      }
    } catch (_) {}
    return this._defaultSetlistStore();
  }
  _saveSetlistStore() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.setlistFile, JSON.stringify(this.setlistStore, null, 2), 'utf8');
    } catch (_) {}
  }
  _getProfileFilterObj(profileId = this.profile.id) {
    const map = this.setlistStore.recallFiltersByProfile;
    if (!map[profileId] || typeof map[profileId] !== 'object') {
      map[profileId] = { categories: { ...DEFAULT_RECALL_CATEGORIES }, lockedChannels: [] };
    }
    const obj = map[profileId];
    obj.categories = { ...DEFAULT_RECALL_CATEGORIES, ...(obj.categories || {}) };
    obj.lockedChannels = Array.isArray(obj.lockedChannels) ? [...new Set(obj.lockedChannels.map(Number).filter((x) => x >= 1 && x <= this.profile.channels))].sort((a, b) => a - b) : [];
    return obj;
  }
  _logSceneActivity(event, detail, extra = {}) {
    const entry = { time: timeNowStr(), event, detail, ...extra };
    this.sceneActivity.unshift(entry);
    this.sceneActivity = this.sceneActivity.slice(0, 60);
    return entry;
  }
  _matchedSong(sceneIndex = this.currentScene.index) {
    const active = this.setlistStore.songs.find((s) => s.id === this.setlistStore.activeSongId);
    if (active && Number(active.sceneIndex) === Number(sceneIndex)) return active;
    return this.setlistStore.songs.find((s) => Number(s.sceneIndex) === Number(sceneIndex)) || null;
  }
  getRecallFilters() {
    const obj = this._getProfileFilterObj();
    return {
      ok: true,
      profileId: this.profile.id,
      defs: RECALL_FILTER_DEFS,
      categories: { ...obj.categories },
      lockedChannels: [...obj.lockedChannels],
    };
  }
  updateRecallFilters(patch = {}) {
    const obj = this._getProfileFilterObj();
    if (patch.categories && typeof patch.categories === 'object') {
      for (const d of RECALL_FILTER_DEFS) {
        if (d.key in patch.categories) obj.categories[d.key] = Boolean(patch.categories[d.key]);
      }
    }
    if (Array.isArray(patch.lockedChannels)) {
      obj.lockedChannels = [...new Set(patch.lockedChannels.map(Number).filter((x) => x >= 1 && x <= this.profile.channels))].sort((a, b) => a - b);
      this.aiConfig.lockedChannels = [...obj.lockedChannels];
    }
    this._saveSetlistStore();
    this._logSceneActivity('filter', 'Updated recall filters / IEM locks');
    return this.getRecallFilters();
  }
  getSetlist() {
    return {
      ok: true,
      title: this.setlistStore.title,
      activeSongId: this.setlistStore.activeSongId,
      songs: this.setlistStore.songs,
      currentScene: this.getCurrentScene(),
      roomProfiles: ROOM_PROFILES,
    };
  }
  updateSetlist(payload = {}) {
    if (typeof payload.title === 'string') this.setlistStore.title = payload.title.trim() || 'Today\'s Service / Show';
    if (typeof payload.activeSongId === 'string') this.setlistStore.activeSongId = payload.activeSongId;
    if (Array.isArray(payload.songs)) {
      this.setlistStore.songs = payload.songs.map((s, idx) => ({
        id: String(s.id || `song-${Date.now()}-${idx}`),
        title: String(s.title || `Song ${idx + 1}`).slice(0, 64),
        sceneIndex: Math.max(1, Math.min(200, Number(s.sceneIndex) || idx + 1)),
        sceneName: String(s.sceneName || `Scene ${String(idx + 1).padStart(2, '0')}`).slice(0, 48),
        bpm: Math.max(40, Math.min(220, Math.round(Number(s.bpm) || 120))),
        roomSize: ROOM_PROFILES[s.roomSize] ? s.roomSize : 'medium_sanctuary',
        notes: String(s.notes || '').slice(0, 240),
        fxPreset: s.fxPreset || calculateFxPreset(s.bpm || 120, s.roomSize || 'medium_sanctuary'),
        snapshotId: String(s.snapshotId || ''),
      }));
    }
    this._saveSetlistStore();
    return this.getSetlist();
  }
  getCurrentScene() {
    const matched = this._matchedSong(this.currentScene.index);
    return {
      ok: true,
      ...this.currentScene,
      matchedSong: matched ? { id: matched.id, title: matched.title, bpm: matched.bpm, roomSize: matched.roomSize, sceneName: matched.sceneName } : null,
      activity: this.sceneActivity.slice(0, 25),
    };
  }
  _onBoardSceneChanged(index, name = '', source = 'board') {
    const idx = Math.max(1, Number(index) || 1);
    const changed = idx !== this.currentScene.index || (name && name !== this.currentScene.name);
    this.currentScene.index = idx;
    this.currentScene.name = String(name || this._matchedSong(idx)?.sceneName || `Scene ${String(idx).padStart(2, '0')}`);
    this.currentScene.source = source;
    this.currentScene.dirty = false;
    this.currentScene.updatedAt = Date.now() / 1000;
    const matched = this._matchedSong(idx);
    if (matched) this.setlistStore.activeSongId = matched.id;
    if (changed) {
      this._logSceneActivity('board_scene', `Board loaded Scene ${String(idx).padStart(2, '0')} (${this.currentScene.name})${matched ? ` — ${matched.title}` : ''}`, { sceneIndex: idx, source });
    }
  }
  recallScene({ sceneIndex = 1, sceneName = '', songId = '', source = 'app', snapshotId = '' } = {}) {
    const idx = Math.max(1, Number(sceneIndex) || 1);
    const song = songId ? this.setlistStore.songs.find((s) => s.id === songId) : this._matchedSong(idx);
    const nextName = String(sceneName || song?.sceneName || `Scene ${String(idx).padStart(2, '0')}`);
    const filterObj = this._getProfileFilterObj();
    const skipped = [];
    const targetSnapId = snapshotId || song?.snapshotId || '';
    if (targetSnapId) {
      const snap = this.snapshots.find((s) => s.id === targetSnapId);
      if (snap && snap.state) {
        // Restore snapshot selectively while honoring Recall Filters!
        for (const [k, srcCh] of Object.entries(snap.state.channels || {})) {
          const chNum = Number(k);
          const dstCh = this.state.channels[k];
          if (!dstCh) continue;
          if (filterObj.lockedChannels.includes(chNum)) { skipped.push(`CH ${chNum}`); continue; }
          if (!filterObj.categories.faders_mutes) { dstCh.fader = srcCh.fader; dstCh.mute = srcCh.mute; dstCh.pan = srcCh.pan; }
          else skipped.push('Faders / Mutes');
          if (!filterObj.categories.eq_hpf) { dstCh.hpf = srcCh.hpf; dstCh.hpfon = srcCh.hpfon; dstCh.eq = clone(srcCh.eq); }
          if (!filterObj.categories.gate_comp) { dstCh.gate = clone(srcCh.gate); dstCh.comp = clone(srcCh.comp); }
          if (!filterObj.categories.fx_sends) { dstCh.fx = clone(srcCh.fx); }
        }
        if (!filterObj.categories.main_lr && snap.state.lr) this.state.lr = clone(snap.state.lr);
        if (!filterObj.categories.fx_sends && snap.state.fx) this.state.fx = clone(snap.state.fx);
      }
    }
    let liveSent = false;
    if (this.mode === 'osc-udp' && this.udpSock) {
      try {
        const addr = this.profile.family === 'X32' ? '/-action/goscene' : this.profile.family === 'WING' ? '/snap/load' : '/-snap/load';
        this.udpSock.send(oscEncode(addr, idx - 1), this.port, this.ip);
        liveSent = true;
      } catch (_) {}
    } else if (this.mode === 'ah-midi-tcp' && this.tcpSock) {
      try {
        const ch = (this.midiChannel - 1) & 0x0f;
        this.tcpSock.write(Buffer.from([0xc0 | ch, Math.max(0, Math.min(127, idx - 1))]));
        liveSent = true;
      } catch (_) {}
    }
    if (song) this.setlistStore.activeSongId = song.id;
    this.currentScene = { index: idx, name: nextName, source, dirty: false, savedAt: this.currentScene.savedAt, updatedAt: Date.now() / 1000 };
    this._saveSetlistStore();
    const uniqueSkipped = [...new Set(skipped)].slice(0, 6);
    this._logSceneActivity('recall', `Recalled Scene ${String(idx).padStart(2, '0')} (${nextName})${uniqueSkipped.length ? ` — protected: ${uniqueSkipped.join(', ')}` : ''}`, { sceneIndex: idx, liveSent });
    return { ok: true, liveSent, skipped: uniqueSkipped, currentScene: this.getCurrentScene(), state: this.getState() };
  }
  saveCurrentScene({ label = '', songId = '' } = {}) {
    const idx = this.currentScene.index;
    const name = String(label || this.currentScene.name || `Scene ${String(idx).padStart(2, '0')}`);
    const snap = this.saveSnapshot(`Scene ${String(idx).padStart(2, '0')} · ${name}`);
    const targetSong = songId ? this.setlistStore.songs.find((s) => s.id === songId) : this._matchedSong(idx);
    if (targetSong) {
      targetSong.snapshotId = snap.id;
      targetSong.sceneName = name;
    }
    let liveSent = false;
    if (this.mode === 'osc-udp' && this.udpSock) {
      try {
        const addr = this.profile.family === 'X32' ? '/-action/savescene' : '/-snap/save';
        this.udpSock.send(oscEncode(addr, idx - 1), this.port, this.ip);
        liveSent = true;
      } catch (_) {}
    }
    this.currentScene.name = name;
    this.currentScene.dirty = false;
    this.currentScene.savedAt = Date.now() / 1000;
    this.currentScene.updatedAt = this.currentScene.savedAt;
    this._saveSetlistStore();
    this._logSceneActivity('save', `Saved Scene ${String(idx).padStart(2, '0')} (${name})`, { sceneIndex: idx, snapshotId: snap.id, liveSent });
    return { ok: true, liveSent, snapshot: snap, currentScene: this.getCurrentScene() };
  }
  applyFxPreset({ bpm = 120, roomSize = 'medium_sanctuary' } = {}) {
    const preset = calculateFxPreset(bpm, roomSize);
    const fxCheck = this.setParam('/fx/1/par/01', clamp01(preset.vocal.preDelayMs / 100), `FX Calc Vocal Pre-Delay ${preset.vocal.preDelayMs} ms (${preset.bpm} BPM, ${preset.roomLabel})`);
    if (fxCheck && fxCheck.blocked) return fxCheck;
    this.setParam('/fx/1/par/02', clamp01(preset.vocal.decaySec / 4.0), `FX Calc Vocal Decay ${preset.vocal.decaySec} s`);
    this.setParam('/fx/2/par/01', clamp01(preset.drums.preDelayMs / 50), `FX Calc Drum Pre-Delay ${preset.drums.preDelayMs} ms`);
    this.setParam('/fx/2/par/02', clamp01(preset.drums.decaySec / 2.5), `FX Calc Drum Decay ${preset.drums.decaySec} s`);
    this._logSceneActivity('fx_apply', `Applied ${preset.bpm} BPM / ${preset.roomLabel} FX to slots 1–2`);
    return { ok: true, preset, state: this.getState(), currentScene: this.getCurrentScene() };
  }

  getProfiles() { return this.profiles; }
  getKnowledge() {
    const p = path.join(this.appRoot, 'knowledge_base.json');
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
  }

  selectProfile(profileId) {
    const next = this.profiles.find((p) => p.id === profileId);
    if (!next) {
      const e = new Error(`Unknown console profile: ${profileId}`);
      e.statusCode = 400;
      throw e;
    }
    this.disconnect();
    this.profile = next;
    this.port = next.port;
    this.ip = '';
    this.state = buildStateForProfile(next);
    this.labelSource = '';
    this.importedCount = 0;
    this.aiConfig.lockedChannels = [...this._getProfileFilterObj(next.id).lockedChannels];
    return this.getStatus();
  }

  disconnect() {
    if (this.keepaliveTimer) { clearInterval(this.keepaliveTimer); this.keepaliveTimer = null; }
    if (this.tcpSock) { try { this.tcpSock.destroy(); } catch (_) {} this.tcpSock = null; }
    if (this.udpSock) { try { this.udpSock.close(); } catch (_) {} this.udpSock = null; }
    this.connected = false;
    return this.getStatus();
  }

  discover(timeoutMs = 1200) {
    if (this.profile.protocol !== 'osc-udp') return Promise.resolve([]);
    return new Promise((resolve) => {
      const found = [];
      const seen = new Set();
      const s = dgram.createSocket('udp4');
      s.on('message', (msg, rinfo) => {
        for (const [addr, args] of oscDecode(msg)) {
          if (addr === '/xinfo' && !seen.has(rinfo.address)) {
            seen.add(rinfo.address);
            found.push({ ip: String(args[0] || rinfo.address), name: String(args[1] || this.profile.name), model: String(args[2] || this.profile.name), firmware: String(args[3] || '') });
          }
        }
      });
      s.bind(0, () => {
        try {
          s.setBroadcast(true);
          const pkt = oscEncode('/xinfo');
          for (const target of ['255.255.255.255', '192.168.1.255', '192.168.0.255']) {
            s.send(pkt, this.profile.port, target);
          }
        } catch (_) {}
      });
      setTimeout(() => { try { s.close(); } catch (_) {} resolve(found); }, timeoutMs);
    });
  }

  connect({ ip = '', port = null, midiChannel = 1, simulator = false, mode = '' } = {}) {
    this.disconnect();
    this.midiChannel = Math.max(1, Math.min(16, Number(midiChannel) || 1));
    const useSim = Boolean(simulator) || mode === 'sim' || /^sim/i.test(String(ip || ''));
    if (useSim) {
      this.mode = 'sim';
      this.ip = '127.0.0.1 (Simulated)';
      this.port = this.profile.port;
      this.connected = true;
      this.lastSyncAt = Date.now() / 1000;
      this.state.info = { console: `${this.profile.brand} ${this.profile.name}`, ip: this.ip, port: this.port, protocol: this.profile.protocol, transport: 'Simulator' };
      return Promise.resolve(this.getStatus());
    }

    const cleanIp = String(ip || '').trim();
    if (!cleanIp) return Promise.reject(new Error('Console IP address is required (or use Simulator mode).'));
    const targetPort = Number(port) || this.profile.port;

    if (this.profile.protocol === 'osc-udp') {
      const sock = dgram.createSocket('udp4');
      this.udpSock = sock;
      this.mode = 'osc-udp';
      this.ip = cleanIp;
      this.port = targetPort;
      this.connected = true;
      this.lastSyncAt = Date.now() / 1000;
      this.state.info = { console: `${this.profile.brand} ${this.profile.name}`, ip: cleanIp, port: targetPort, protocol: 'osc-udp', transport: 'OSC UDP' };
      sock.on('message', (msg) => {
        for (const [addr, args] of oscDecode(msg)) {
          if (addr === '/-snap/index' || addr === '/-show/prepos/current' || addr === '/snap/index') {
            const rawIdx = Number(args[0]);
            if (Number.isFinite(rawIdx)) this._onBoardSceneChanged(rawIdx + 1, '', 'osc');
          } else if (addr === '/-snap/name' || addr === '/snap/name') {
            if (args[0]) this._onBoardSceneChanged(this.currentScene.index, String(args[0]), 'osc');
          }
        }
      });
      const pollScenes = () => {
        if (!this.udpSock) return;
        try {
          if (this.profile.family === 'X32') this.udpSock.send(oscEncode('/-show/prepos/current'), this.port, this.ip);
          else if (this.profile.family === 'WING') { this.udpSock.send(oscEncode('/snap/index'), this.port, this.ip); this.udpSock.send(oscEncode('/snap/name'), this.port, this.ip); }
          else { this.udpSock.send(oscEncode('/-snap/index'), this.port, this.ip); this.udpSock.send(oscEncode('/-snap/name'), this.port, this.ip); }
        } catch (_) {}
      };
      try { sock.send(oscEncode('/xinfo'), targetPort, cleanIp); } catch (_) {}
      pollScenes();
      this.keepaliveTimer = setInterval(() => {
        try { if (this.udpSock) this.udpSock.send(oscEncode('/xremote'), this.port, this.ip); } catch (_) {}
        pollScenes();
      }, 4000);
      return Promise.resolve(this.getStatus());
    }

    return new Promise((resolve, reject) => {
      const sock = new net.Socket();
      let settled = false;
      sock.setTimeout(2500);
      sock.once('connect', () => {
        settled = true; sock.setTimeout(0);
        this.tcpSock = sock; this.mode = 'ah-midi-tcp'; this.ip = cleanIp; this.port = targetPort;
        this.connected = true; this.lastSyncAt = Date.now() / 1000;
        sock.on('data', (buf) => {
          for (let i = 0; i < buf.length - 1; i += 1) {
            if ((buf[i] & 0xf0) === 0xc0) {
              const pc = buf[i + 1] & 0x7f;
              this._onBoardSceneChanged(pc + 1, '', 'midi');
              i += 1;
            }
          }
        });
        this.state.info = { console: `${this.profile.brand} ${this.profile.name}`, ip: cleanIp, port: targetPort, protocol: 'ah-midi-tcp', transport: 'MIDI-over-TCP' };
        resolve(this.getStatus());
      });
      const fail = (err) => {
        if (settled) return; settled = true;
        try { sock.destroy(); } catch (_) {}
        reject(new Error(`Could not connect to ${this.profile.name} at ${cleanIp}:${targetPort} (${err.message}).`));
      };
      sock.once('timeout', () => fail(new Error('timeout')));
      sock.once('error', fail);
      sock.connect(targetPort, cleanIp);
    });
  }

  setParam(paramPath, value, reason = '') {
    // HARD Recall Filter / IEM Safeguard enforcement
    const filterObj = this._getProfileFilterObj();
    const isMeta = paramPath.endsWith('/name') || paramPath.endsWith('/role');
    if (!isMeta) {
      const chMatchLock = String(paramPath || '').match(/^\/ch\/(\d{2})\//);
      if (chMatchLock) {
        const chNum = Number(chMatchLock[1]);
        if (filterObj.lockedChannels.includes(chNum)) {
          const msg = `Blocked by Recall Filter: CH ${chNum} locked (IEM / Recall Safe)`;
          this.aiConfig.actionLog.unshift({ time: timeNowStr(), path: paramPath, value, liveSent: false, blocked: true, reason: msg });
          this.aiConfig.actionLog = this.aiConfig.actionLog.slice(0, 80);
          this._logSceneActivity('blocked', msg, { path: paramPath });
          return { ok: false, blocked: true, path: paramPath, reason: msg };
        }
      }
      const catKey = classifyParamFilter(paramPath);
      if (catKey && filterObj.categories[catKey]) {
        const def = RECALL_FILTER_DEFS.find((d) => d.key === catKey);
        const msg = `Blocked by Recall Filter: ${def ? def.label : catKey}`;
        this.aiConfig.actionLog.unshift({ time: timeNowStr(), path: paramPath, value, liveSent: false, blocked: true, reason: msg });
        this.aiConfig.actionLog = this.aiConfig.actionLog.slice(0, 80);
        this._logSceneActivity('blocked', msg, { path: paramPath });
        return { ok: false, blocked: true, path: paramPath, reason: msg };
      }
    }

    let typed = value;
    if (paramPath.endsWith('/name')) typed = String(value ?? '').slice(0, 24);
    else if (paramPath.endsWith('/role')) typed = VALID_ROLES.has(String(value)) ? String(value) : 'track';
    else if (/\/(?:mute|on|hpfon)$/.test(paramPath)) typed = Number(value) ? 1 : 0;
    else if (paramPath.endsWith('/type')) typed = Number(value) || 0;
    else typed = Math.round(clamp01(value) * 10000) / 10000;

    let liveSent = false;
    const chM = paramPath.match(/^\/ch\/(\d{2})\/(.+)$/);
    if (chM) {
      const chNum = Number(chM[1]);
      const rest = chM[2];
      const ch = this.state.channels[String(chNum)];
      if (!ch) { const e = new Error(`Channel ${chNum} out of range for ${this.profile.name}`); e.statusCode = 400; throw e; }
      if (rest === 'name' || rest === 'role' || rest === 'fader' || rest === 'mute' || rest === 'pan' || rest === 'hpf' || rest === 'hpfon') {
        ch[rest] = typed;
        if (this.mode === 'ah-midi-tcp' && this.tcpSock && rest === 'fader') {
          try { this.tcpSock.write(buildAhNrpnFader(this.midiChannel, chNum - 1, typed)); liveSent = true; } catch (_) {}
        } else if (this.mode === 'ah-midi-tcp' && this.tcpSock && rest === 'mute') {
          try { this.tcpSock.write(buildAhNrpnMute(this.midiChannel, chNum - 1, typed)); liveSent = true; } catch (_) {}
        } else if (this.mode === 'osc-udp' && this.udpSock && rest === 'fader') {
          try { this.udpSock.send(oscEncode(`/ch/${chM[1]}/mix/fader`, typed), this.port, this.ip); liveSent = true; } catch (_) {}
        } else if (this.mode === 'osc-udp' && this.udpSock && rest === 'mute') {
          try { this.udpSock.send(oscEncode(`/ch/${chM[1]}/mix/on`, typed ? 0 : 1), this.port, this.ip); liveSent = true; } catch (_) {}
        }
      } else if (rest === 'eq/on') ch.eq.on = typed;
      else if (rest.startsWith('eq/')) { const [, b, k] = rest.split('/'); if (ch.eq[b]) ch.eq[b][k] = typed; }
      else if (rest.startsWith('gate/')) ch.gate[rest.split('/')[1]] = typed;
      else if (rest.startsWith('comp/')) ch.comp[rest.split('/')[1]] = typed;
      else if (rest.startsWith('fx/')) ch.fx[rest.split('/')[1]] = typed;
    } else if (paramPath.startsWith('/lr/')) {
      const rest = paramPath.slice(4);
      if (rest === 'fader' || rest === 'mute') this.state.lr[rest] = typed;
      else if (rest === 'eq/on') this.state.lr.eq.on = typed;
      else if (rest.startsWith('comp/')) this.state.lr.comp[rest.split('/')[1]] = typed;
    } else if (paramPath.startsWith('/fx/')) {
      const parts = paramPath.split('/');
      const slot = this.state.fx[parts[2]];
      if (slot) {
        if (parts[3] === 'type') {
          slot.type = typed;
          slot.name = (FX_CATALOG.find((f) => f.id === typed) || { name: `FX #${typed}` }).name;
        } else if (parts[3] === 'par') slot.par[parts[4]] = typed;
      }
    }

    if (!isMeta) {
      this.currentScene.dirty = true;
      this.currentScene.updatedAt = Date.now() / 1000;
    }
    if (reason) {
      this.aiConfig.actionLog.unshift({ time: timeNowStr(), path: paramPath, value: typed, liveSent, reason: String(reason) });
      this.aiConfig.actionLog = this.aiConfig.actionLog.slice(0, 80);
    }
    return { ok: true, path: paramPath, value: typed, liveSent };
  }

  importScene(text, filename = 'scene.scn', pushLive = false) {
    let applied = 0;
    const isJson = filename.toLowerCase().endsWith('.json') || String(text).trim().startsWith('{');
    if (isJson) {
      const obj = JSON.parse(text);
      const ae = obj.ae_data || obj;
      const chObj = ae.ch || obj.channels || {};
      for (const [k, v] of Object.entries(chObj)) {
        const chNum = Number(k);
        if (!chNum || chNum > this.profile.channels) continue;
        const ch = this.state.channels[String(chNum)];
        if (ch && typeof v === 'object') {
          if (v.name) { ch.name = String(v.name).slice(0, 24); ch.role = inferChannelRole(ch.name); applied += 1; }
          if (typeof v.fdr === 'number') { ch.fader = clamp01((v.fdr + 30) / 40); applied += 1; }
        }
      }
    } else {
      for (const [addr, val] of parseScnLines(text)) {
        const m = addr.match(/^\/ch\/(\d{2})\/(.+)$/);
        if (m && Number(m[1]) <= this.profile.channels) {
          const ch = this.state.channels[String(Number(m[1]))];
          const rest = m[2];
          if (rest === 'config/name') { ch.name = String(val).slice(0, 24); ch.role = inferChannelRole(ch.name); applied += 1; }
          else if (rest === 'mix/fader') { const n = Number(val); ch.fader = (n < 0 || n > 1) ? clamp01((n + 30) / 40) : clamp01(n); applied += 1; }
          else if (rest === 'mix/on') { ch.mute = Number(val) ? 0 : 1; applied += 1; }
          else if (rest === 'preamp/hpfon') { ch.hpfon = Number(val) ? 1 : 0; applied += 1; }
          else if (rest.startsWith('eq/') && rest.endsWith('/g')) {
            const b = rest.split('/')[1];
            const n = Number(val);
            if (ch.eq[b]) { ch.eq[b].g = (n < 0 || n > 1) ? clamp01((n + 15) / 30) : clamp01(n); applied += 1; }
          }
          if (pushLive && this.mode === 'osc-udp' && this.udpSock) {
            try { this.udpSock.send(oscEncode(addr, val), this.port, this.ip); } catch (_) {}
          }
        }
      }
    }
    this.labelSource = filename;
    this.importedCount = this.profile.channels;
    this.lastSyncAt = Date.now() / 1000;
    return { ok: true, filename, paramsApplied: applied, labelSource: filename, state: this.getState() };
  }

  _applyOscLine(addr, args, targetState, fxList, libList, safeSet, rawCounts) {
    // Safeguards / recall safes / channel links
    if (/safe|chlink/i.test(addr)) {
      const mCh = addr.match(/\/ch\/(\d{1,2})\b/i) || addr.match(/safe\s*0*(\d{1,2})/i);
      if (mCh) {
        const num = Number(mCh[1]);
        if (num >= 1 && num <= this.profile.channels) safeSet.add(num);
      }
      rawCounts.safeguards += 1;
      return;
    }

    const chM = addr.match(/^\/ch\/(\d{2})\/(.+)$/);
    if (chM) {
      const chNum = Number(chM[1]);
      if (chNum >= 1 && chNum <= this.profile.channels) {
        const ch = targetState.channels[String(chNum)];
        const rest = chM[2];
        const v0 = args[0];
        if (rest === 'config/name') {
          ch.name = String(v0).slice(0, 24);
          ch.role = inferChannelRole(ch.name);
          rawCounts.dsp += 1;
        } else if (rest === 'mix/fader') {
          const n = Number(v0);
          ch.fader = (n < 0 || n > 1) ? clamp01((n + 30) / 40) : clamp01(n);
          rawCounts.dsp += 1;
        } else if (rest === 'mix/on') {
          ch.mute = Number(v0) ? 0 : 1;
          rawCounts.dsp += 1;
        } else if (rest === 'mix/pan') {
          const n = Number(v0);
          ch.pan = (n < 0 || n > 1) ? clamp01((n + 100) / 200) : clamp01(n);
          rawCounts.dsp += 1;
        } else if (rest === 'preamp/hpfon') {
          ch.hpfon = Number(v0) ? 1 : 0; rawCounts.dsp += 1;
        } else if (rest === 'preamp/hpf') {
          const n = Number(v0);
          ch.hpf = n > 1 ? clamp01(Math.log(Math.max(20, Math.min(400, n)) / 20) / Math.log(20)) : clamp01(n);
          rawCounts.dsp += 1;
        } else if (rest === 'eq/on') {
          ch.eq.on = Number(v0) ? 1 : 0; rawCounts.dsp += 1;
        } else if (/^eq\/[1-4]\/(f|g|q|type)$/.test(rest)) {
          const [, b, k] = rest.split('/');
          const n = Number(v0);
          if (k === 'g') ch.eq[b].g = (n < 0 || n > 1) ? clamp01((n + 15) / 30) : clamp01(n);
          else if (k === 'f') ch.eq[b].f = n > 1 ? clamp01(Math.log(Math.max(20, Math.min(20000, n)) / 20) / Math.log(1000)) : clamp01(n);
          else if (k === 'q') ch.eq[b].q = clamp01(n > 1 ? Math.min(1, n / 10) : n);
          rawCounts.dsp += 1;
        } else if (rest.startsWith('gate/')) {
          const key = rest.split('/')[1];
          const n = Number(v0);
          if (key === 'on') ch.gate.on = n ? 1 : 0;
          else if (key === 'thr') ch.gate.thr = (n < 0 || n > 1) ? clamp01((n + 80) / 80) : clamp01(n);
          rawCounts.dsp += 1;
          rawCounts.gates += 1;
        } else if (rest.startsWith('dyn/')) {
          const key = rest.split('/')[1];
          const n = Number(v0);
          if (key === 'on') ch.comp.on = n ? 1 : 0;
          else if (key === 'thr') ch.comp.thr = (n < 0 || n > 1) ? clamp01((n + 60) / 60) : clamp01(n);
          else if (key === 'ratio') ch.comp.ratio = clamp01(n > 1 ? (n - 1) / 9 : n);
          else if (key === 'mgain') ch.comp.mgain = clamp01(n > 1 ? n / 24 : n);
          rawCounts.dsp += 1;
          rawCounts.comps += 1;
        } else if (/^mix\/(0[7-9]|1[0-4])\/level$/.test(rest)) {
          const fxIdx = String(Number(rest.split('/')[1]) - 6);
          if (ch.fx[fxIdx] !== undefined) {
            const n = Number(v0);
            ch.fx[fxIdx] = (n < 0 || n > 1) ? clamp01((n + 30) / 40) : clamp01(n);
            rawCounts.fx += 1;
          }
        }
      }
      return;
    }

    const fxM = addr.match(/^\/fx\/(\d{1,2})\/(.+)$/);
    if (fxM) {
      const slotKey = String(Number(fxM[1]));
      const slot = targetState.fx[slotKey];
      if (slot) {
        const rest = fxM[2];
        if (rest === 'type') {
          const id = Number(args[0]);
          if (Number.isFinite(id)) {
            slot.type = id;
            slot.name = (FX_CATALOG.find((f) => f.id === id) || { name: `FX #${id}` }).name;
          } else {
            slot.name = String(args[0]);
          }
          fxList.push({ slot: slotKey, name: slot.name });
          rawCounts.fx += 1;
        } else if (rest.startsWith('par/')) {
          slot.par[rest.split('/')[1]] = clamp01(Number(args[0]));
          rawCounts.fx += 1;
        }
      }
      return;
    }

    if (addr.startsWith('/lr/')) {
      const rest = addr.slice(4);
      if (rest === 'mix/fader') { const n = Number(args[0]); targetState.lr.fader = (n < 0 || n > 1) ? clamp01((n + 30) / 40) : clamp01(n); rawCounts.dsp += 1; }
      else if (rest === 'mix/on') { targetState.lr.mute = Number(args[0]) ? 0 : 1; rawCounts.dsp += 1; }
      else if (rest === 'dyn/on') { targetState.lr.comp.on = Number(args[0]) ? 1 : 0; rawCounts.dsp += 1; }
      else if (rest === 'eq/on') { targetState.lr.eq.on = Number(args[0]) ? 1 : 0; rawCounts.dsp += 1; }
    }
  }

  _extractAsciiStrings(text) {
    return (String(text || '').match(/[A-Za-z][A-Za-z0-9 _.-]{3,32}/g) || []).slice(0, 12);
  }

  importBundle({ files = [], applySafesAsLocks = true, pushLive = false, activeSceneIndex = 0 } = {}) {
    if (!Array.isArray(files) || !files.length) {
      const e = new Error('No files were included in the console bundle upload.');
      e.statusCode = 400;
      throw e;
    }

    const working = clone(this.state);
    const scenes = [];
    const libraries = [];
    const fxEntries = [];
    const safeChannels = new Set();
    const binaryFiles = [];
    const counts = { files: files.length, dsp: 0, gates: 0, comps: 0, fx: 0, safeguards: 0 };

    for (const f of files) {
      const name = String(f.name || 'file');
      const rel = String(f.path || name);
      const ext = path.extname(name).toLowerCase();
      const content = String(f.content || '');
      const isBinaryAh = ext === '.dat' || f.binary === true;
      const lowerRel = rel.toLowerCase();

      if (ext === '.sft' || /safe/i.test(lowerRel)) {
        // Parse safe channel numbers from text lines or filenames
        for (const m of content.matchAll(/(?:ch(?:annel)?|in(?:put)?|safe)[\s/_-]*0*(\d{1,2})/gi)) {
          const num = Number(m[1]);
          if (num >= 1 && num <= this.profile.channels) safeChannels.add(num);
        }
        if (/safe/i.test(name) && content.trim().startsWith('/')) {
          for (const [addr, val] of parseScnLines(content)) this._applyOscLine(addr, [val], working, fxEntries, libraries, safeChannels, counts);
        }
        counts.safeguards += 1;
        if (isBinaryAh) {
          binaryFiles.push({ file: rel, category: 'safeguard', strings: this._extractAsciiStrings(content) });
        }
        continue;
      }

      if (ext === '.chn' || ext === '.chan' || ext === '.lib' || ext === '.fxp' || ext === '.fx' || /lib/i.test(lowerRel)) {
        libraries.push({ name: path.basename(name, ext), file: rel, category: (ext === '.fxp' || ext === '.fx' || /fx/i.test(lowerRel)) ? 'fx' : 'channel' });
        if (!isBinaryAh && content.trim().startsWith('/')) {
          for (const [addr, val] of parseScnLines(content)) this._applyOscLine(addr, [val], working, fxEntries, libraries, safeChannels, counts);
        } else if (!isBinaryAh && content.trim().startsWith('{')) {
          try {
            const obj = JSON.parse(content);
            if (obj.name && (ext === '.fxp' || ext === '.fx')) fxEntries.push({ slot: obj.slot || 'FX', name: String(obj.name) });
          } catch (_) {}
        } else if (isBinaryAh) {
          binaryFiles.push({ file: rel, category: 'library', strings: this._extractAsciiStrings(content) });
        }
        continue;
      }

      if (ext === '.scn' || ext === '.shw' || ext === '.snp' || ext === '.cue' || ext === '.rou' || ext === '.snap' || ext === '.json') {
        const sceneState = clone(working);
        let appliedHere = 0;
        if (ext === '.json' || content.trim().startsWith('{')) {
          try {
            const obj = JSON.parse(content);
            const ae = obj.ae_data || obj;
            const chObj = ae.ch || obj.channels || {};
            for (const [k, v] of Object.entries(chObj)) {
              const chNum = Number(k);
              if (!chNum || chNum > this.profile.channels || typeof v !== 'object') continue;
              const ch = sceneState.channels[String(chNum)];
              if (v.name) { ch.name = String(v.name).slice(0, 24); ch.role = inferChannelRole(ch.name); appliedHere += 1; }
              if (typeof v.fdr === 'number') { ch.fader = clamp01((v.fdr + 30) / 40); appliedHere += 1; }
              if (typeof v.mute === 'boolean' || typeof v.mute === 'number') { ch.mute = v.mute ? 1 : 0; appliedHere += 1; }
              if (v.eq && typeof v.eq.on !== 'undefined') { ch.eq.on = v.eq.on ? 1 : 0; appliedHere += 1; }
              if (v.gate && typeof v.gate.on !== 'undefined') { ch.gate.on = v.gate.on ? 1 : 0; counts.gates += 1; appliedHere += 1; }
              if (v.dyn && typeof v.dyn.on !== 'undefined') { ch.comp.on = v.dyn.on ? 1 : 0; counts.comps += 1; appliedHere += 1; }
              if (v.safe) safeChannels.add(chNum);
            }
            const fxObj = ae.fx || obj.fx || {};
            for (const [k, v] of Object.entries(fxObj)) {
              if (sceneState.fx[k] && typeof v === 'object' && (v.mdl || v.name)) {
                sceneState.fx[k].name = String(v.mdl || v.name);
                fxEntries.push({ slot: k, name: sceneState.fx[k].name });
                counts.fx += 1;
              }
            }
            counts.dsp += appliedHere;
          } catch (_) {}
        } else {
          for (const [addr, val] of parseScnLines(content)) {
            const before = counts.dsp + counts.fx + counts.gates + counts.comps;
            this._applyOscLine(addr, [val], sceneState, fxEntries, libraries, safeChannels, counts);
            if ((counts.dsp + counts.fx + counts.gates + counts.comps) > before) appliedHere += 1;
          }
        }
        scenes.push({ name: path.basename(name, ext), file: rel, paramsApplied: appliedHere, state: sceneState });
        continue;
      }

      if (ext === '.dat' || /scene/i.test(lowerRel)) {
        const cat = /safe/i.test(lowerRel) ? 'safeguard' : /lib/i.test(lowerRel) ? 'library' : /fx/i.test(lowerRel) ? 'fx' : 'scene';
        const strings = this._extractAsciiStrings(content);
        if (cat === 'scene') scenes.push({ name: path.basename(name, ext), file: rel, paramsApplied: 0, binaryCataloged: true, strings });
        binaryFiles.push({ file: rel, category: cat, strings });
      }
    }

    // Apply chosen active scene (if any decoded scene exists)
    const decodedScenes = scenes.filter((s) => s.state);
    if (decodedScenes.length) {
      const idx = Math.max(0, Math.min(decodedScenes.length - 1, Number(activeSceneIndex) || 0));
      this.state = clone(decodedScenes[idx].state);
    } else {
      this.state = working;
    }

    const lockedList = [...safeChannels].sort((a, b) => a - b);
    if (applySafesAsLocks && lockedList.length) {
      const merged = [...new Set([...this.aiConfig.lockedChannels, ...lockedList])].sort((a, b) => a - b);
      this.aiConfig.lockedChannels = merged;
      this._getProfileFilterObj().lockedChannels = [...merged];
      this._saveSetlistStore();
    }

    this.labelSource = files.length === 1 ? files[0].name : `${files.length}-file bundle`;
    this.importedCount = this.profile.channels;
    this.lastSyncAt = Date.now() / 1000;

    return {
      ok: true,
      labelSource: this.labelSource,
      counts,
      scenes: scenes.map((s, i) => ({ index: i, name: s.name, file: s.file, paramsApplied: s.paramsApplied, binaryCataloged: Boolean(s.binaryCataloged) })),
      libraries,
      fx: fxEntries.slice(0, 16),
      safeguards: lockedList,
      lockedChannels: this.aiConfig.lockedChannels,
      binaryCataloged: binaryFiles.length,
      binaryNotice: binaryFiles.length ? `${binaryFiles.length} proprietary binary file(s) cataloged — use live TCP/MIDI sync for exact DSP values.` : '',
      state: this.getState(),
    };
  }

  importLabels({ source = '', channels = [], reset = false } = {}) {
    if (reset || (!source && (!Array.isArray(channels) || !channels.length))) return this.clearLabels();
    const list = Array.isArray(channels) ? channels.slice(0, this.profile.channels) : [];
    const applied = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const chNum = typeof item === 'object' && item !== null ? Number(item.ch || i + 1) : i + 1;
      if (chNum < 1 || chNum > this.profile.channels) continue;
      const name = String(typeof item === 'object' ? item.name : item).trim().slice(0, 24);
      const role = (typeof item === 'object' && VALID_ROLES.has(item.role)) ? item.role : inferChannelRole(name);
      if (name && this.state.channels[String(chNum)]) {
        this.state.channels[String(chNum)].name = name;
        this.state.channels[String(chNum)].role = role;
        applied.push({ ch: chNum, name, role });
      }
    }
    this.labelSource = String(source || 'Imported file');
    this.importedCount = applied.length;
    return { ok: true, labelSource: this.labelSource, importedCount: this.importedCount, applied, state: this.getState() };
  }

  clearLabels() {
    this.state = buildStateForProfile(this.profile);
    this.labelSource = '';
    this.importedCount = 0;
    return { ok: true, labelSource: '', importedCount: 0, state: this.getState() };
  }

  saveSnapshot(label = '') {
    const snap = { id: `u-snap-${Date.now()}`, label: String(label || '').trim() || `Snapshot ${timeNowStr()}`, createdAt: new Date().toISOString().replace('T', ' ').slice(0, 19), profileId: this.profile.id, state: clone(this.state) };
    this.snapshots.push(snap); this.snapshots = this.snapshots.slice(-20); this._saveSnapshots();
    return { id: snap.id, label: snap.label, createdAt: snap.createdAt };
  }
  listSnapshots() { return this.snapshots.slice().reverse().map((s) => ({ id: s.id, label: s.label, createdAt: s.createdAt })); }
  restoreSnapshot(id) {
    const target = this.snapshots.find((s) => s.id === id);
    if (!target) { const e = new Error(`Snapshot not found: ${id}`); e.statusCode = 400; throw e; }
    this.state = clone(target.state);
    return { ok: true, restored: target.label };
  }

  getStatus() {
    return {
      ok: true, profile: this.profile, mode: this.mode, connected: this.connected,
      ip: this.ip, port: this.port, midiChannel: this.midiChannel,
      lastSyncAt: this.lastSyncAt, labelSource: this.labelSource, importedCount: this.importedCount,
      fxTypes: FX_CATALOG, snapshotCount: this.snapshots.length,
    };
  }
  getState() { return clone(this.state); }
  getAiStatus() { return clone(this.aiConfig); }
  updateAiConfig(patch = {}) {
    if (['monitor', 'assist', 'auto'].includes(patch.mixMode)) this.aiConfig.mixMode = patch.mixMode;
    if (['speech', 'music', 'hybrid'].includes(patch.profile)) this.aiConfig.profile = patch.profile;
    if (Array.isArray(patch.lockedChannels)) {
      const cleanLocks = [...new Set(patch.lockedChannels.map(Number).filter((x) => x >= 1 && x <= this.profile.channels))].sort((a, b) => a - b);
      this.aiConfig.lockedChannels = cleanLocks;
      this._getProfileFilterObj().lockedChannels = [...cleanLocks];
      this._saveSetlistStore();
    }
    if (patch.clearLog) this.aiConfig.actionLog = [];
    return this.getAiStatus();
  }
}

function sendJson(res, code, payload) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': raw.length });
  res.end(raw);
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4_000_000) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { if (!body.trim()) return resolve({}); try { resolve(JSON.parse(body)); } catch (_) { const e = new Error('Invalid JSON'); e.statusCode = 400; reject(e); } });
    req.on('error', reject);
  });
}

function createApiHandler(bridge) {
  return async function handleApi(req, res, pathname) {
    try {
      if (req.method === 'GET') {
        if (pathname === '/api/profiles') return sendJson(res, 200, { ok: true, profiles: bridge.getProfiles() }), true;
        if (pathname === '/api/console/status') return sendJson(res, 200, { ...bridge.getStatus(), state: bridge.getState() }), true;
        if (pathname === '/api/console/snapshots') return sendJson(res, 200, { ok: true, snapshots: bridge.listSnapshots() }), true;
        if (pathname === '/api/ai/status') return sendJson(res, 200, bridge.getAiStatus()), true;
        if (pathname === '/api/setlist') return sendJson(res, 200, bridge.getSetlist()), true;
        if (pathname === '/api/scenes/current') return sendJson(res, 200, bridge.getCurrentScene()), true;
        if (pathname === '/api/recall-filters') return sendJson(res, 200, bridge.getRecallFilters()), true;
        if (pathname === '/api/knowledge') {
          const kb = bridge.getKnowledge();
          return sendJson(res, kb ? 200 : 404, kb || { ok: false, error: 'knowledge_base.json missing' }), true;
        }
        return sendJson(res, 404, { ok: false, error: `Unknown API route: ${pathname}` }), true;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (pathname === '/api/console/select') return sendJson(res, 200, { ...bridge.selectProfile(body.profileId), state: bridge.getState() }), true;
        if (pathname === '/api/console/discover') return sendJson(res, 200, { ok: true, devices: await bridge.discover(body.timeoutMs || 1200) }), true;
        if (pathname === '/api/console/connect') return sendJson(res, 200, { ...(await bridge.connect(body)), state: bridge.getState() }), true;
        if (pathname === '/api/console/disconnect') return sendJson(res, 200, bridge.disconnect()), true;
        if (pathname === '/api/console/sync') { bridge.lastSyncAt = Date.now() / 1000; return sendJson(res, 200, { ...bridge.getStatus(), state: bridge.getState() }), true; }
        if (pathname === '/api/console/set') return sendJson(res, 200, bridge.setParam(String(body.path || ''), body.value, String(body.reason || ''))), true;
        if (pathname === '/api/console/import-bundle') return sendJson(res, 200, bridge.importBundle(body)), true;
        if (pathname === '/api/console/import-scene') return sendJson(res, 200, bridge.importScene(String(body.content || ''), String(body.filename || 'scene.scn'), Boolean(body.pushLive))), true;
        if (pathname === '/api/console/import-labels') return sendJson(res, 200, bridge.importLabels(body)), true;
        if (pathname === '/api/console/clear-labels') return sendJson(res, 200, bridge.clearLabels()), true;
        if (pathname === '/api/console/snapshot') {
          if ((body.action || 'save') === 'save') return sendJson(res, 200, { ok: true, snapshot: bridge.saveSnapshot(body.label), snapshots: bridge.listSnapshots() }), true;
          if (body.action === 'restore') return sendJson(res, 200, { ...bridge.restoreSnapshot(String(body.id || '')), state: bridge.getState() }), true;
          return sendJson(res, 200, { ok: true, snapshots: bridge.listSnapshots() }), true;
        }
        if (pathname === '/api/setlist') return sendJson(res, 200, bridge.updateSetlist(body)), true;
        if (pathname === '/api/scenes/recall') return sendJson(res, 200, bridge.recallScene(body)), true;
        if (pathname === '/api/scenes/save') return sendJson(res, 200, bridge.saveCurrentScene(body)), true;
        if (pathname === '/api/recall-filters') return sendJson(res, 200, bridge.updateRecallFilters(body)), true;
        if (pathname === '/api/fx/calculate') return sendJson(res, 200, { ok: true, preset: calculateFxPreset(body.bpm, body.roomSize) }), true;
        if (pathname === '/api/fx/apply') return sendJson(res, 200, bridge.applyFxPreset(body)), true;
        if (pathname === '/api/ai/config') return sendJson(res, 200, bridge.updateAiConfig(body)), true;
        return sendJson(res, 404, { ok: false, error: `Unknown API route: ${pathname}` }), true;
      }
      return sendJson(res, 405, { ok: false, error: `Method not allowed: ${req.method}` }), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { ok: false, error: err.message || 'Backend error' }), true;
    }
  };
}

module.exports = { UniversalNodeBridge, createApiHandler, inferChannelRole, oscEncode, oscDecode, classifyParamFilter, calculateFxPreset, RECALL_FILTER_DEFS, ROOM_PROFILES };
