"""Pure Python 3 stdlib backend for Guardian Universal (17 Allen & Heath + Behringer consoles)."""
from __future__ import annotations

import copy
import json
import re
import shlex
import socket
import struct
import threading
import time
from pathlib import Path
from typing import Any

VALID_ROLES = {"vocal", "speech", "kick", "snare", "tom", "overhead", "bass", "acoustic", "electric", "keys", "track"}

FX_CATALOG = [
    {"id": 0, "name": "Hall Reverb", "category": "Reverb"},
    {"id": 1, "name": "Plate Reverb", "category": "Reverb"},
    {"id": 2, "name": "Chamber Reverb", "category": "Reverb"},
    {"id": 3, "name": "Room Reverb", "category": "Reverb"},
    {"id": 4, "name": "Stereo Delay", "category": "Delay"},
    {"id": 5, "name": "Slapback Delay", "category": "Delay"},
    {"id": 6, "name": "Chorus", "category": "Modulation"},
    {"id": 7, "name": "Doubler / Mod", "category": "Modulation"},
    {"id": 8, "name": "De-Esser", "category": "Vocal"},
    {"id": 9, "name": "GEQ (31-Band)", "category": "EQ"},
    {"id": 10, "name": "Multiband Comp", "category": "Dynamics"},
    {"id": 11, "name": "Opto Compressor", "category": "Dynamics"},
]

DEFAULT_NAMES = [
    ("Lead Vocal", "vocal"), ("BGV 1", "vocal"), ("BGV 2", "vocal"), ("Pastor Lav", "speech"),
    ("Acoustic Gtr", "acoustic"), ("Elec Gtr L", "electric"), ("Elec Gtr R", "electric"), ("Keys L", "keys"),
    ("Keys R", "keys"), ("Bass DI", "bass"), ("Kick In", "kick"), ("Snare Top", "snare"),
    ("Hi-Hat", "overhead"), ("Rack Tom", "tom"), ("Floor Tom", "tom"), ("Overhead L", "overhead"),
    ("Overhead R", "overhead"), ("Tracks", "track"),
]


def _clamp01(v: Any) -> float:
    try:
        return max(0.0, min(1.0, float(v)))
    except (TypeError, ValueError):
        return 0.0


def infer_channel_role(name: str) -> str:
    n = str(name or "").strip().upper()
    if not n:
        return "track"
    if re.search(r"\b(HI[-\s]?HAT|HIHAT|HAT)\b", n):
        return "overhead"
    if re.search(r"\b(HH\s*\d+|HANDHELD|LAV\b|LAVALIER|PASTOR|PREACH|PULPIT|PODIUM|SPEECH|MC\b|MIC\b)\b", n):
        return "speech"
    if re.search(r"\b(OH\b|OVERHEAD|CYMBAL|RIDE|CRASH|ROOM\b)", n):
        return "overhead"
    if re.search(r"\b(KICK|BD\b|BASS\s*DRUM)\b", n):
        return "kick"
    if re.search(r"\b(SNARE|SNR\b)\b", n):
        return "snare"
    if re.search(r"\b(TOM\b|RACK\s*TOM|FLOOR\s*TOM|RACK|FLOOR|RT\s*\d*|FT\s*\d*)\b", n):
        return "tom"
    if re.search(r"\b(BASS)\b", n):
        return "bass"
    if re.search(r"\b(AG\b|A\s*GTR|ACOUSTIC)\b", n):
        return "acoustic"
    if re.search(r"\b(EG\b|E\s*GTR|ELEC|ELECTRIC|GTR|GUITAR)\b", n):
        return "electric"
    if re.search(r"\b(KEY|KEYS|PIANO|PNO|SYNTH|PAD|ORGAN|B3)\b", n):
        return "keys"
    if re.search(r"\b(VOX|VOCAL|BGV|CHOIR|LEAD|SINGER|TENOR|ALTO|SOPRANO)\b", n):
        return "vocal"
    if re.search(r"\b(TRACK|TRACKS|CLICK|GUIDE|CUES|CUE|LOOP|PLAYBACK|STEM)\b", n):
        return "track"
    return "track"


def _pad4(b: bytes) -> bytes:
    rem = len(b) % 4
    return b if rem == 0 else b + b"\x00" * (4 - rem)


def osc_encode(address: str, *args: Any) -> bytes:
    tags = [","]
    payload = bytearray()
    for arg in args:
        if isinstance(arg, bool):
            tags.append("i")
            payload.extend(struct.pack(">i", 1 if arg else 0))
        elif isinstance(arg, int):
            tags.append("i")
            payload.extend(struct.pack(">i", arg))
        elif isinstance(arg, float):
            tags.append("f")
            payload.extend(struct.pack(">f", arg))
        else:
            tags.append("s")
            payload.extend(_pad4(str(arg).encode("utf-8") + b"\x00"))
    return _pad4(address.encode("utf-8") + b"\x00") + _pad4("".join(tags).encode("utf-8") + b"\x00") + bytes(payload)


def osc_decode(data: bytes) -> list[tuple[str, list[Any]]]:
    if not data:
        return []
    def read_str(off: int) -> tuple[str, int]:
        end = data.index(b"\x00", off)
        val = data[off:end].decode("utf-8", errors="replace")
        nxt = end + 1
        if nxt % 4:
            nxt += 4 - (nxt % 4)
        return val, nxt
    addr, off = read_str(0)
    if off >= len(data):
        return [(addr, [])]
    tags, off = read_str(off)
    args: list[Any] = []
    if tags.startswith(","):
        for t in tags[1:]:
            if t == "i" and off + 4 <= len(data):
                args.append(struct.unpack(">i", data[off:off + 4])[0])
                off += 4
            elif t == "f" and off + 4 <= len(data):
                args.append(struct.unpack(">f", data[off:off + 4])[0])
                off += 4
            elif t == "s":
                s, off = read_str(off)
                args.append(s)
    return [(addr, args)]


def build_state_for_profile(profile: dict[str, Any]) -> dict[str, Any]:
    channels: dict[str, Any] = {}
    for i in range(1, profile["channels"] + 1):
        name, role = DEFAULT_NAMES[i - 1] if i <= len(DEFAULT_NAMES) else (f"Input {i}", "track")
        is_vox = role in ("vocal", "speech")
        is_drum = role in ("kick", "snare", "tom", "overhead")
        channels[str(i)] = {
            "index": i, "name": name, "role": role,
            "fader": 0.75 if i <= 4 else 0.66 if is_drum else 0.68,
            "mute": 0, "pan": 0.5,
            "hpf": 0.35 if is_vox else 0.25 if role in ("acoustic", "electric", "overhead") else 0.0,
            "hpfon": 1 if is_vox else 0,
            "eq": {"on": 1, "1": {"f": 0.18, "g": 0.5, "q": 0.5}, "2": {"f": 0.38, "g": 0.5, "q": 0.5}, "3": {"f": 0.62, "g": 0.5, "q": 0.5}, "4": {"f": 0.82, "g": 0.5, "q": 0.5}},
            "gate": {"on": 1 if is_drum or role == "speech" else 0, "thr": 0.28},
            "comp": {"on": 1 if is_vox or role in ("bass", "kick", "snare") else 0, "thr": 0.62, "ratio": 0.42, "mgain": 0.08},
            "fx": {str(k + 1): (0.32 if k == 0 else 0.16) if (role == "vocal" and k < 2) else 0.0 for k in range(min(8, profile["fxSlots"]))},
        }
    fx = {
        str(s): {"type": FX_CATALOG[(s - 1) % len(FX_CATALOG)]["id"], "name": FX_CATALOG[(s - 1) % len(FX_CATALOG)]["name"], "par": {"01": 0.45, "02": 0.50, "03": 0.50, "04": 0.40}}
        for s in range(1, profile["fxSlots"] + 1)
    }
    return {
        "info": {"console": f"{profile['brand']} {profile['name']}", "ip": "", "port": profile["port"], "protocol": profile["protocol"], "transport": "Standby"},
        "channels": channels,
        "lr": {"fader": 0.75, "mute": 0, "eq": {"on": 1}, "comp": {"on": 1, "thr": 0.84}},
        "fx": fx,
    }



# === v1.5 Recall Filters, Setlist & BPM/Room-Size FX Engine ===
RECALL_FILTER_DEFS: list[dict[str, Any]] = [
    {"key": "aux_iem", "label": "Aux / IEM Sends & Mixes", "defaultSafe": True, "desc": "Protects musician in-ear monitor mixes & aux sends."},
    {"key": "phantom_48v", "label": "48V Phantom Power", "defaultSafe": True, "desc": "Prevents accidental +48V toggles on condensers/DIs."},
    {"key": "routing_patch", "label": "Routing / Patch", "defaultSafe": True, "desc": "Protects input/output patching and stagebox sources."},
    {"key": "preamp_trim", "label": "Preamp / Input Trim", "defaultSafe": False, "desc": "Locks analog preamp gain & digital trim."},
    {"key": "eq_hpf", "label": "EQ / HPF", "defaultSafe": False, "desc": "Locks high-pass filters and 4-band EQ."},
    {"key": "gate_comp", "label": "Gate / Dynamics / Comp", "defaultSafe": False, "desc": "Locks noise gates and compressors."},
    {"key": "fx_sends", "label": "FX Sends & Returns", "defaultSafe": False, "desc": "Locks FX rack parameters and channel FX sends."},
    {"key": "faders_mutes", "label": "Faders / Mutes", "defaultSafe": False, "desc": "Locks channel faders, pans, and mute buttons."},
    {"key": "main_lr", "label": "Main LR", "defaultSafe": False, "desc": "Locks Main LR fader, EQ, and comp/limiter."},
    {"key": "dca_mutegroups", "label": "DCAs / Mute Groups", "defaultSafe": False, "desc": "Locks DCA assignments and mute groups."},
]

DEFAULT_RECALL_CATEGORIES: dict[str, bool] = {d["key"]: bool(d["defaultSafe"]) for d in RECALL_FILTER_DEFS}

ROOM_PROFILES: dict[str, dict[str, Any]] = {
    "small_dead": {"label": "Small / Dead Room", "decayScale": 1.15, "voxSendDb": -8, "voxDelaySendDb": -12, "drumSendDb": -10, "drumReturnDb": -6, "hpfHz": 320, "lpfHz": 7500},
    "medium_sanctuary": {"label": "Medium Sanctuary", "decayScale": 0.95, "voxSendDb": -11, "voxDelaySendDb": -14, "drumSendDb": -13, "drumReturnDb": -9, "hpfHz": 380, "lpfHz": 6800},
    "large_hall": {"label": "Large Hall / Arena", "decayScale": 0.72, "voxSendDb": -15, "voxDelaySendDb": -16, "drumSendDb": -17, "drumReturnDb": -13, "hpfHz": 460, "lpfHz": 6000},
    "reflective_wet": {"label": "Reflective / Hard-Surface Room", "decayScale": 0.58, "voxSendDb": -18, "voxDelaySendDb": -17, "drumSendDb": -20, "drumReturnDb": -16, "hpfHz": 520, "lpfHz": 5400},
}


def classify_param_filter(param_path: str) -> str:
    s = str(param_path or "").lower()
    if re.search(r"^/(?:aux|bus|iem)/", s) or re.search(r"/(?:aux|iem|send)/", s) or re.search(r"^/ch/\d{2}/mix/\d{2}/", s):
        return "aux_iem"
    if "48v" in s or "phantom" in s:
        return "phantom_48v"
    if "routing" in s or "patch" in s or s.endswith("/source"):
        return "routing_patch"
    if "trim" in s or "preamp/gain" in s or re.search(r"headamp/.*/gain", s) or s.endswith("/gain"):
        return "preamp_trim"
    if re.search(r"/(?:hpf|hpfon)$|/eq/", s):
        return "eq_hpf"
    if re.search(r"/(?:gate|comp|dyn)/", s):
        return "gate_comp"
    if re.search(r"^/fx/|/fx/", s):
        return "fx_sends"
    if s.startswith("/lr/"):
        return "main_lr"
    if re.search(r"^/(?:dca|mgrp|mutegroup)/", s):
        return "dca_mutegroups"
    if re.search(r"/(?:fader|mute|pan)$|/mix/(?:fader|on)$", s):
        return "faders_mutes"
    return ""


def calculate_fx_preset(bpm: float = 120, room_size: str = "medium_sanctuary") -> dict[str, Any]:
    try:
        raw_bpm = float(bpm) if bpm not in (None, "") else 120.0
        if raw_bpm != raw_bpm or raw_bpm <= 0:
            raw_bpm = 120.0
    except (TypeError, ValueError):
        raw_bpm = 120.0
    safe_bpm = max(40, min(220, int(round(raw_bpm))))
    room_key = room_size if room_size in ROOM_PROFILES else "medium_sanctuary"
    room = ROOM_PROFILES[room_key]
    beat_sec = 60.0 / safe_bpm
    beat_ms = 60000.0 / safe_bpm

    quarter_ms = int(round(beat_ms))
    dotted_eighth_ms = int(round(beat_ms * 0.75))
    eighth_ms = int(round(beat_ms * 0.5))
    sixteenth_ms = int(round(beat_ms * 0.25))
    slapback_ms = int(round(max(60.0, min(120.0, beat_ms * 0.25))))

    vox_pre_ms = int(round(max(15.0, min(65.0, beat_ms / 16.0))))
    vox_decay = round(max(0.5, min(3.2, beat_sec * 2.1 * room["decayScale"])), 2)
    drum_pre_ms = int(round(max(5.0, min(25.0, beat_ms / 32.0))))
    drum_decay = round(max(0.3, min(1.8, beat_sec * 1.15 * room["decayScale"])), 2)

    return {
        "bpm": safe_bpm,
        "roomSize": room_key,
        "roomLabel": room["label"],
        "delays": {
            "quarterMs": quarter_ms,
            "dottedEighthMs": dotted_eighth_ms,
            "eighthMs": eighth_ms,
            "sixteenthMs": sixteenth_ms,
            "slapbackMs": slapback_ms,
        },
        "vocal": {
            "preDelayMs": vox_pre_ms,
            "decaySec": vox_decay,
            "reverbSendDb": room["voxSendDb"],
            "delaySendDb": room["voxDelaySendDb"],
            "delayTimeMs": dotted_eighth_ms,
            "hpfHz": room["hpfHz"],
            "lpfHz": room["lpfHz"],
        },
        "drums": {
            "preDelayMs": drum_pre_ms,
            "decaySec": drum_decay,
            "snareTomSendDb": room["drumSendDb"],
            "returnLevelDb": room["drumReturnDb"],
            "hpfHz": max(250, room["hpfHz"] - 60),
            "lpfHz": room["lpfHz"],
        },
        "citations": ["MMCSB p.11", "MMCSB p.12", "MMCSB p.30", "MMCSB p.34", "MMCSB p.35"],
    }


class UniversalBridge:
    def __init__(self, root_dir: Path) -> None:
        self.root_dir = root_dir
        self.profiles: list[dict[str, Any]] = json.loads((root_dir / "console_profiles.json").read_text(encoding="utf-8"))["consoles"]
        self.profile: dict[str, Any] = next((p for p in self.profiles if p["id"] == "ah-sq6"), self.profiles[0])
        self.snapshot_file = root_dir / "universal_snapshots.json"
        self.setlist_file = root_dir / "guardian_universal_setlists.json"
        self.lock = threading.RLock()

        self.mode = "sim"
        self.connected = False
        self.ip = ""
        self.port = self.profile["port"]
        self.midi_channel = 1
        self.tcp_sock: socket.socket | None = None
        self.udp_sock: socket.socket | None = None
        self.state = build_state_for_profile(self.profile)
        self.last_sync_at: float | None = None
        self.label_source = ""
        self.imported_count = 0
        self.snapshots: list[dict[str, Any]] = self._load_snapshots()
        self.setlist_store: dict[str, Any] = self._load_setlist_store()
        self.current_scene: dict[str, Any] = {"index": 1, "name": "Scene 01", "source": "init", "dirty": False, "savedAt": None, "updatedAt": time.time()}
        self.scene_activity: list[dict[str, Any]] = []
        self.ai_config: dict[str, Any] = {
            "mixMode": "monitor",
            "profile": "hybrid",
            "maxStepDb": 1.5,
            "lockedChannels": list(self._get_profile_filter_obj().get("lockedChannels", [])),
            "actionLog": [],
        }

    def _load_snapshots(self) -> list[dict[str, Any]]:
        try:
            if self.snapshot_file.exists():
                d = json.loads(self.snapshot_file.read_text(encoding="utf-8"))
                if isinstance(d, list):
                    return d[-20:]
        except Exception:
            pass
        return []

    def _save_snapshots(self) -> None:
        try:
            self.snapshot_file.write_text(json.dumps(self.snapshots[-20:], indent=2), encoding="utf-8")
        except Exception:
            pass

    def _default_setlist_store(self) -> dict[str, Any]:
        return {"title": "Today's Service / Show", "activeSongId": "", "songs": [], "recallFiltersByProfile": {}}

    def _load_setlist_store(self) -> dict[str, Any]:
        try:
            if self.setlist_file.exists():
                d = json.loads(self.setlist_file.read_text(encoding="utf-8"))
                if isinstance(d, dict):
                    return {
                        "title": str(d.get("title") or "Today's Service / Show"),
                        "activeSongId": str(d.get("activeSongId") or ""),
                        "songs": d.get("songs") if isinstance(d.get("songs"), list) else [],
                        "recallFiltersByProfile": d.get("recallFiltersByProfile") if isinstance(d.get("recallFiltersByProfile"), dict) else {},
                    }
        except Exception:
            pass
        return self._default_setlist_store()

    def _save_setlist_store(self) -> None:
        try:
            self.setlist_file.write_text(json.dumps(self.setlist_store, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _get_profile_filter_obj(self, profile_id: str | None = None) -> dict[str, Any]:
        pid = profile_id or self.profile["id"]
        rf_map = self.setlist_store.setdefault("recallFiltersByProfile", {})
        if pid not in rf_map or not isinstance(rf_map[pid], dict):
            rf_map[pid] = {"categories": dict(DEFAULT_RECALL_CATEGORIES), "lockedChannels": []}
        obj = rf_map[pid]
        merged = dict(DEFAULT_RECALL_CATEGORIES)
        if isinstance(obj.get("categories"), dict):
            merged.update({k: bool(v) for k, v in obj["categories"].items() if k in DEFAULT_RECALL_CATEGORIES})
        obj["categories"] = merged
        locks = obj.get("lockedChannels") if isinstance(obj.get("lockedChannels"), list) else []
        obj["lockedChannels"] = sorted({int(x) for x in locks if str(x).isdigit() and 1 <= int(x) <= self.profile["channels"]})
        return obj

    def _log_scene_activity(self, event: str, detail: str, extra: dict[str, Any] | None = None) -> dict[str, Any]:
        entry: dict[str, Any] = {"time": time.strftime("%H:%M:%S"), "event": event, "detail": detail}
        if extra:
            entry.update(extra)
        self.scene_activity.insert(0, entry)
        self.scene_activity = self.scene_activity[:60]
        return entry

    def _matched_song(self, scene_index: int | None = None) -> dict[str, Any] | None:
        idx = int(self.current_scene["index"] if scene_index is None else scene_index)
        active_id = self.setlist_store.get("activeSongId", "")
        songs = self.setlist_store.get("songs", [])
        active = next((s for s in songs if s.get("id") == active_id), None)
        if active and int(active.get("sceneIndex", -1)) == idx:
            return active
        return next((s for s in songs if int(s.get("sceneIndex", -1)) == idx), None)

    def get_recall_filters(self) -> dict[str, Any]:
        with self.lock:
            obj = self._get_profile_filter_obj()
            return {"ok": True, "profileId": self.profile["id"], "defs": RECALL_FILTER_DEFS, "categories": dict(obj["categories"]), "lockedChannels": list(obj["lockedChannels"])}

    def update_recall_filters(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            obj = self._get_profile_filter_obj()
            cats = patch.get("categories")
            if isinstance(cats, dict):
                for d in RECALL_FILTER_DEFS:
                    if d["key"] in cats:
                        obj["categories"][d["key"]] = bool(cats[d["key"]])
            if isinstance(patch.get("lockedChannels"), list):
                locks = sorted({int(x) for x in patch["lockedChannels"] if str(x).isdigit() and 1 <= int(x) <= self.profile["channels"]})
                obj["lockedChannels"] = locks
                self.ai_config["lockedChannels"] = list(locks)
            self._save_setlist_store()
            self._log_scene_activity("filter", "Updated recall filters / IEM locks")
            return self.get_recall_filters()

    def get_setlist(self) -> dict[str, Any]:
        with self.lock:
            return {
                "ok": True,
                "title": self.setlist_store.get("title", "Today's Service / Show"),
                "activeSongId": self.setlist_store.get("activeSongId", ""),
                "songs": self.setlist_store.get("songs", []),
                "currentScene": self.get_current_scene(),
                "roomProfiles": ROOM_PROFILES,
            }

    def update_setlist(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            if isinstance(payload.get("title"), str):
                self.setlist_store["title"] = payload["title"].strip() or "Today's Service / Show"
            if isinstance(payload.get("activeSongId"), str):
                self.setlist_store["activeSongId"] = payload["activeSongId"]
            if isinstance(payload.get("songs"), list):
                out_songs = []
                for idx, s in enumerate(payload["songs"]):
                    try:
                        rb = float(s.get("bpm")) if s.get("bpm") not in (None, "") else 120.0
                        if rb != rb or rb <= 0:
                            rb = 120.0
                    except (TypeError, ValueError):
                        rb = 120.0
                    bpm = max(40, min(220, int(round(rb))))
                    room = s.get("roomSize") if s.get("roomSize") in ROOM_PROFILES else "medium_sanctuary"
                    out_songs.append({
                        "id": str(s.get("id") or f"song-{int(time.time()*1000)}-{idx}"),
                        "title": str(s.get("title") or f"Song {idx + 1}")[:64],
                        "sceneIndex": max(1, min(200, int(s.get("sceneIndex") or (idx + 1)))),
                        "sceneName": str(s.get("sceneName") or f"Scene {idx + 1:02d}")[:48],
                        "bpm": bpm,
                        "roomSize": room,
                        "notes": str(s.get("notes") or "")[:240],
                        "fxPreset": s.get("fxPreset") or calculate_fx_preset(bpm, room),
                        "snapshotId": str(s.get("snapshotId") or ""),
                    })
                self.setlist_store["songs"] = out_songs
            self._save_setlist_store()
            return self.get_setlist()

    def get_current_scene(self) -> dict[str, Any]:
        with self.lock:
            matched = self._matched_song(self.current_scene["index"])
            return {
                "ok": True,
                **self.current_scene,
                "matchedSong": {"id": matched["id"], "title": matched["title"], "bpm": matched["bpm"], "roomSize": matched["roomSize"], "sceneName": matched["sceneName"]} if matched else None,
                "activity": self.scene_activity[:25],
            }

    def recall_scene(self, scene_index: int = 1, scene_name: str = "", song_id: str = "", source: str = "app", snapshot_id: str = "") -> dict[str, Any]:
        with self.lock:
            idx = max(1, int(scene_index or 1))
            songs = self.setlist_store.get("songs", [])
            song = next((s for s in songs if s.get("id") == song_id), None) if song_id else self._matched_song(idx)
            next_name = str(scene_name or (song.get("sceneName") if song else "") or f"Scene {idx:02d}")
            filter_obj = self._get_profile_filter_obj()
            skipped: list[str] = []
            target_snap_id = snapshot_id or (song.get("snapshotId", "") if song else "")
            if target_snap_id:
                snap = next((s for s in self.snapshots if s.get("id") == target_snap_id), None)
                if snap and snap.get("state"):
                    src_state = snap["state"]
                    for k, src_ch in (src_state.get("channels") or {}).items():
                        ch_num = int(k)
                        dst_ch = self.state["channels"].get(k)
                        if not dst_ch:
                            continue
                        if ch_num in filter_obj["lockedChannels"]:
                            skipped.append(f"CH {ch_num}")
                            continue
                        if not filter_obj["categories"]["faders_mutes"]:
                            dst_ch["fader"] = src_ch["fader"]; dst_ch["mute"] = src_ch["mute"]; dst_ch["pan"] = src_ch["pan"]
                        else:
                            skipped.append("Faders / Mutes")
                        if not filter_obj["categories"]["eq_hpf"]:
                            dst_ch["hpf"] = src_ch["hpf"]; dst_ch["hpfon"] = src_ch["hpfon"]; dst_ch["eq"] = copy.deepcopy(src_ch["eq"])
                        if not filter_obj["categories"]["gate_comp"]:
                            dst_ch["gate"] = copy.deepcopy(src_ch["gate"]); dst_ch["comp"] = copy.deepcopy(src_ch["comp"])
                        if not filter_obj["categories"]["fx_sends"]:
                            dst_ch["fx"] = copy.deepcopy(src_ch["fx"])
                    if not filter_obj["categories"]["main_lr"] and src_state.get("lr"):
                        self.state["lr"] = copy.deepcopy(src_state["lr"])
                    if not filter_obj["categories"]["fx_sends"] and src_state.get("fx"):
                        self.state["fx"] = copy.deepcopy(src_state["fx"])
            if song:
                self.setlist_store["activeSongId"] = song["id"]
            self.current_scene = {"index": idx, "name": next_name, "source": source, "dirty": False, "savedAt": self.current_scene.get("savedAt"), "updatedAt": time.time()}
            self._save_setlist_store()
            unique_skipped = list(dict.fromkeys(skipped))[:6]
            note = f" — protected: {', '.join(unique_skipped)}" if unique_skipped else ""
            self._log_scene_activity("recall", f"Recalled Scene {idx:02d} ({next_name}){note}", {"sceneIndex": idx, "liveSent": False})
            return {"ok": True, "liveSent": False, "skipped": unique_skipped, "currentScene": self.get_current_scene(), "state": self.get_state()}

    def save_current_scene(self, label: str = "", song_id: str = "") -> dict[str, Any]:
        with self.lock:
            idx = int(self.current_scene["index"])
            name = str(label or self.current_scene.get("name") or f"Scene {idx:02d}")
            snap = self.save_snapshot(f"Scene {idx:02d} · {name}")
            songs = self.setlist_store.get("songs", [])
            song = next((s for s in songs if s.get("id") == song_id), None) if song_id else self._matched_song(idx)
            if song:
                song["snapshotId"] = snap["id"]
                song["sceneName"] = name
            now = time.time()
            self.current_scene["name"] = name
            self.current_scene["dirty"] = False
            self.current_scene["savedAt"] = now
            self.current_scene["updatedAt"] = now
            self._save_setlist_store()
            self._log_scene_activity("save", f"Saved Scene {idx:02d} ({name})", {"sceneIndex": idx, "snapshotId": snap["id"]})
            return {"ok": True, "liveSent": False, "snapshot": snap, "currentScene": self.get_current_scene()}

    def apply_fx_preset(self, bpm: float = 120, room_size: str = "medium_sanctuary") -> dict[str, Any]:
        preset = calculate_fx_preset(bpm, room_size)
        chk = self.set_param("/fx/1/par/01", _clamp01(preset["vocal"]["preDelayMs"] / 100.0), f"FX Calc Vocal Pre-Delay {preset['vocal']['preDelayMs']} ms ({preset['bpm']} BPM, {preset['roomLabel']})")
        if chk.get("blocked"):
            return chk
        self.set_param("/fx/1/par/02", _clamp01(preset["vocal"]["decaySec"] / 4.0), f"FX Calc Vocal Decay {preset['vocal']['decaySec']} s")
        self.set_param("/fx/2/par/01", _clamp01(preset["drums"]["preDelayMs"] / 50.0), f"FX Calc Drum Pre-Delay {preset['drums']['preDelayMs']} ms")
        self.set_param("/fx/2/par/02", _clamp01(preset["drums"]["decaySec"] / 2.5), f"FX Calc Drum Decay {preset['drums']['decaySec']} s")
        self._log_scene_activity("fx_apply", f"Applied {preset['bpm']} BPM / {preset['roomLabel']} FX to slots 1–2")
        return {"ok": True, "preset": preset, "state": self.get_state(), "currentScene": self.get_current_scene()}

    def select_profile(self, profile_id: str) -> dict[str, Any]:
        nxt = next((p for p in self.profiles if p["id"] == profile_id), None)
        if not nxt:
            raise ValueError(f"Unknown console profile: {profile_id}")
        self.disconnect()
        with self.lock:
            self.profile = nxt
            self.port = nxt["port"]
            self.ip = ""
            self.state = build_state_for_profile(nxt)
            self.label_source = ""
            self.imported_count = 0
            self.ai_config["lockedChannels"] = list(self._get_profile_filter_obj(nxt["id"])["lockedChannels"])
        return self.get_status()

    def disconnect(self) -> dict[str, Any]:
        with self.lock:
            if self.tcp_sock:
                try:
                    self.tcp_sock.close()
                except OSError:
                    pass
                self.tcp_sock = None
            if self.udp_sock:
                try:
                    self.udp_sock.close()
                except OSError:
                    pass
                self.udp_sock = None
            self.connected = False
        return self.get_status()

    def discover(self, timeout_ms: int = 1200) -> list[dict[str, str]]:
        if self.profile["protocol"] != "osc-udp":
            return []
        found: list[dict[str, str]] = []
        seen: set[str] = set()
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            s.settimeout(0.2)
            pkt = osc_encode("/xinfo")
            for t in ("255.255.255.255", "192.168.1.255", "192.168.0.255"):
                try:
                    s.sendto(pkt, (t, self.profile["port"]))
                except OSError:
                    pass
            end = time.monotonic() + timeout_ms / 1000.0
            while time.monotonic() < end:
                try:
                    data, addr = s.recvfrom(4096)
                except socket.timeout:
                    continue
                for a, args in osc_decode(data):
                    if a == "/xinfo" and addr[0] not in seen:
                        seen.add(addr[0])
                        found.append({"ip": str(args[0] if args else addr[0]), "name": str(args[1] if len(args) > 1 else self.profile["name"]), "model": str(args[2] if len(args) > 2 else self.profile["name"]), "firmware": str(args[3] if len(args) > 3 else "")})
            s.close()
        except OSError:
            pass
        return found

    def connect(self, ip: str = "", port: int | None = None, midi_channel: int = 1, simulator: bool = False, mode: str = "") -> dict[str, Any]:
        self.disconnect()
        with self.lock:
            self.midi_channel = max(1, min(16, int(midi_channel or 1)))
            if simulator or mode == "sim" or str(ip).lower().startswith("sim"):
                self.mode = "sim"
                self.ip = "127.0.0.1 (Simulated)"
                self.port = self.profile["port"]
                self.connected = True
                self.last_sync_at = time.time()
                self.state["info"] = {"console": f"{self.profile['brand']} {self.profile['name']}", "ip": self.ip, "port": self.port, "protocol": self.profile["protocol"], "transport": "Simulator"}
                return self.get_status()
            clean_ip = str(ip or "").strip()
            if not clean_ip:
                raise ValueError("Console IP address is required (or use Simulator mode).")
            t_port = int(port or self.profile["port"])
            if self.profile["protocol"] == "osc-udp":
                sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                self.udp_sock = sock
                self.mode = "osc-udp"
                self.ip = clean_ip
                self.port = t_port
                self.connected = True
                self.last_sync_at = time.time()
                self.state["info"] = {"console": f"{self.profile['brand']} {self.profile['name']}", "ip": clean_ip, "port": t_port, "protocol": "osc-udp", "transport": "OSC UDP"}
                return self.get_status()
            sock = socket.create_connection((clean_ip, t_port), timeout=2.5)
            self.tcp_sock = sock
            self.mode = "ah-midi-tcp"
            self.ip = clean_ip
            self.port = t_port
            self.connected = True
            self.last_sync_at = time.time()
            self.state["info"] = {"console": f"{self.profile['brand']} {self.profile['name']}", "ip": clean_ip, "port": t_port, "protocol": "ah-midi-tcp", "transport": "MIDI-over-TCP"}
            return self.get_status()

    def set_param(self, path: str, value: Any, reason: str = "") -> dict[str, Any]:
        with self.lock:
            filter_obj = self._get_profile_filter_obj()
            is_meta = path.endswith("/name") or path.endswith("/role")
            if not is_meta:
                mlock = re.match(r"^/ch/(\d{2})/", path)
                if mlock:
                    ch_num = int(mlock.group(1))
                    if ch_num in filter_obj["lockedChannels"]:
                        msg = f"Blocked by Recall Filter: CH {ch_num} locked (IEM / Recall Safe)"
                        self.ai_config["actionLog"].insert(0, {"time": time.strftime("%H:%M:%S"), "path": path, "value": value, "blocked": True, "reason": msg})
                        self.ai_config["actionLog"] = self.ai_config["actionLog"][:80]
                        self._log_scene_activity("blocked", msg, {"path": path})
                        return {"ok": False, "blocked": True, "path": path, "reason": msg}
                cat_key = classify_param_filter(path)
                if cat_key and filter_obj["categories"].get(cat_key):
                    label = next((d["label"] for d in RECALL_FILTER_DEFS if d["key"] == cat_key), cat_key)
                    msg = f"Blocked by Recall Filter: {label}"
                    self.ai_config["actionLog"].insert(0, {"time": time.strftime("%H:%M:%S"), "path": path, "value": value, "blocked": True, "reason": msg})
                    self.ai_config["actionLog"] = self.ai_config["actionLog"][:80]
                    self._log_scene_activity("blocked", msg, {"path": path})
                    return {"ok": False, "blocked": True, "path": path, "reason": msg}
            if path.endswith("/name"):
                typed: Any = str(value)[:24]
            elif path.endswith("/role"):
                typed = str(value) if str(value) in VALID_ROLES else "track"
            elif path.endswith(("/mute", "/on", "/hpfon")):
                typed = 1 if int(value) else 0
            elif path.endswith("/type"):
                typed = int(value)
            else:
                typed = round(_clamp01(value), 4)
            m = re.match(r"^/ch/(\d{2})/(.+)$", path)
            if m:
                ch = self.state["channels"].get(str(int(m.group(1))))
                if not ch:
                    raise ValueError(f"Channel {m.group(1)} out of range")
                rest = m.group(2)
                if rest in ("name", "role", "fader", "mute", "pan", "hpf", "hpfon"):
                    ch[rest] = typed
                elif rest == "eq/on":
                    ch["eq"]["on"] = typed
                elif rest.startswith("eq/"):
                    _, b, k = rest.split("/")
                    if b in ch["eq"]:
                        ch["eq"][b][k] = typed
                elif rest.startswith("gate/"):
                    ch["gate"][rest.split("/")[1]] = typed
                elif rest.startswith("comp/"):
                    ch["comp"][rest.split("/")[1]] = typed
                elif rest.startswith("fx/"):
                    ch["fx"][rest.split("/")[1]] = typed
            elif path.startswith("/lr/"):
                rest = path[4:]
                if rest in ("fader", "mute"):
                    self.state["lr"][rest] = typed
                elif rest == "eq/on":
                    self.state["lr"]["eq"]["on"] = typed
                elif rest.startswith("comp/"):
                    self.state["lr"]["comp"][rest.split("/")[1]] = typed
            elif path.startswith("/fx/"):
                parts = path.split("/")
                slot = self.state["fx"].get(parts[2])
                if slot:
                    if parts[3] == "type":
                        slot["type"] = typed
                        slot["name"] = next((f["name"] for f in FX_CATALOG if f["id"] == typed), f"FX #{typed}")
                    elif parts[3] == "par":
                        slot["par"][parts[4]] = typed
            if not is_meta:
                self.current_scene["dirty"] = True
                self.current_scene["updatedAt"] = time.time()
            if reason:
                self.ai_config["actionLog"].insert(0, {"time": time.strftime("%H:%M:%S"), "path": path, "value": typed, "reason": str(reason)})
                self.ai_config["actionLog"] = self.ai_config["actionLog"][:80]
            return {"ok": True, "path": path, "value": typed}

    def import_scene(self, text: str, filename: str = "scene.scn", push_live: bool = False) -> dict[str, Any]:
        applied = 0
        with self.lock:
            if filename.lower().endswith(".json") or text.strip().startswith("{"):
                obj = json.loads(text)
                ch_obj = (obj.get("ae_data") or obj).get("ch") or obj.get("channels") or {}
                for k, v in ch_obj.items():
                    ch = self.state["channels"].get(str(int(k))) if str(k).isdigit() else None
                    if ch and isinstance(v, dict):
                        if v.get("name"):
                            ch["name"] = str(v["name"])[:24]
                            ch["role"] = infer_channel_role(ch["name"])
                            applied += 1
            else:
                for raw in text.splitlines():
                    line = raw.strip()
                    if not line or line.startswith("#") or not line.startswith("/"):
                        continue
                    try:
                        toks = shlex.split(line)
                    except ValueError:
                        toks = line.split()
                    if len(toks) < 2:
                        continue
                    addr, rval = toks[0], toks[1]
                    m = re.match(r"^/ch/(\d{2})/(.+)$", addr)
                    if m and int(m.group(1)) <= self.profile["channels"]:
                        ch = self.state["channels"][str(int(m.group(1)))]
                        rest = m.group(2)
                        if rest == "config/name":
                            ch["name"] = rval[:24]
                            ch["role"] = infer_channel_role(ch["name"])
                            applied += 1
                        elif rest == "mix/fader":
                            fv = float(rval)
                            ch["fader"] = _clamp01((fv + 30.0) / 40.0) if (fv < 0 or fv > 1) else _clamp01(fv)
                            applied += 1
                        elif rest == "mix/on":
                            ch["mute"] = 0 if rval.upper() in ("ON", "1") else 1
                            applied += 1
                        elif rest == "preamp/hpfon":
                            ch["hpfon"] = 1 if rval.upper() in ("ON", "1") else 0
                            applied += 1
            self.label_source = filename
            self.imported_count = self.profile["channels"]
            self.last_sync_at = time.time()
            return {"ok": True, "filename": filename, "paramsApplied": applied, "labelSource": filename, "state": copy.deepcopy(self.state)}

    def import_bundle(self, files: list[dict[str, Any]] | None = None, apply_safes_as_locks: bool = True, push_live: bool = False, active_scene_index: int = 0) -> dict[str, Any]:
        if not files:
            raise ValueError("No files were included in the console bundle upload.")
        working = copy.deepcopy(self.state)
        scenes: list[dict[str, Any]] = []
        libraries: list[dict[str, Any]] = []
        fx_entries: list[dict[str, Any]] = []
        safe_channels: set[int] = set()
        binary_files: list[dict[str, Any]] = []
        counts = {"files": len(files), "dsp": 0, "gates": 0, "comps": 0, "fx": 0, "safeguards": 0}

        def apply_osc(addr: str, val: Any, tgt: dict[str, Any]) -> None:
            if re.search(r"safe|chlink", addr, re.I):
                m_ch = re.search(r"/ch/(\d{1,2})\b", addr, re.I) or re.search(r"safe\s*0*(\d{1,2})", addr, re.I)
                if m_ch and 1 <= int(m_ch.group(1)) <= self.profile["channels"]:
                    safe_channels.add(int(m_ch.group(1)))
                counts["safeguards"] += 1
                return
            m = re.match(r"^/ch/(\d{2})/(.+)$", addr)
            if m and int(m.group(1)) <= self.profile["channels"]:
                ch = tgt["channels"][str(int(m.group(1)))]
                rest = m.group(2)
                if rest == "config/name":
                    ch["name"] = str(val)[:24]; ch["role"] = infer_channel_role(ch["name"]); counts["dsp"] += 1
                elif rest == "mix/fader":
                    fv = float(val); ch["fader"] = _clamp01((fv + 30.0) / 40.0) if (fv < 0 or fv > 1) else _clamp01(fv); counts["dsp"] += 1
                elif rest == "mix/on":
                    ch["mute"] = 0 if str(val).upper() in ("ON", "1") else 1; counts["dsp"] += 1
                elif rest == "preamp/hpfon":
                    ch["hpfon"] = 1 if str(val).upper() in ("ON", "1") else 0; counts["dsp"] += 1
                elif rest.startswith("gate/"):
                    key = rest.split("/")[1]
                    if key == "on":
                        ch["gate"]["on"] = 1 if str(val).upper() in ("ON", "1") else 0
                    elif key == "thr":
                        fv = float(val); ch["gate"]["thr"] = _clamp01((fv + 80.0) / 80.0) if (fv < 0 or fv > 1) else _clamp01(fv)
                    counts["dsp"] += 1; counts["gates"] += 1
                elif rest.startswith("dyn/"):
                    key = rest.split("/")[1]
                    if key == "on":
                        ch["comp"]["on"] = 1 if str(val).upper() in ("ON", "1") else 0
                    elif key == "thr":
                        fv = float(val); ch["comp"]["thr"] = _clamp01((fv + 60.0) / 60.0) if (fv < 0 or fv > 1) else _clamp01(fv)
                    counts["dsp"] += 1; counts["comps"] += 1
                elif re.match(r"^eq/[1-4]/(f|g|q)$", rest):
                    _, b, k = rest.split("/")
                    fv = float(val)
                    if k == "g":
                        ch["eq"][b]["g"] = _clamp01((fv + 15.0) / 30.0) if (fv < 0 or fv > 1) else _clamp01(fv)
                    counts["dsp"] += 1
                return
            mf = re.match(r"^/fx/(\d{1,2})/(.+)$", addr)
            if mf and mf.group(1).lstrip("0") in tgt["fx"]:
                slot = tgt["fx"][str(int(mf.group(1)))]
                if mf.group(2) == "type":
                    try:
                        fid = int(val)
                        slot["type"] = fid
                        slot["name"] = next((x["name"] for x in FX_CATALOG if x["id"] == fid), f"FX #{fid}")
                    except ValueError:
                        slot["name"] = str(val)
                    fx_entries.append({"slot": str(int(mf.group(1))), "name": slot["name"]})
                    counts["fx"] += 1

        for f in files:
            name = str(f.get("name", "file"))
            rel = str(f.get("path") or name)
            ext = Path(name).suffix.lower()
            content = str(f.get("content", ""))
            is_bin = (ext == ".dat") or bool(f.get("binary", False))
            low_rel = rel.lower()

            if ext == ".sft" or "safe" in low_rel:
                for m_ch in re.finditer(r"(?:ch(?:annel)?|in(?:put)?|safe)[\s/_-]*0*(\d{1,2})", content, re.I):
                    num = int(m_ch.group(1))
                    if 1 <= num <= self.profile["channels"]:
                        safe_channels.add(num)
                counts["safeguards"] += 1
                if is_bin:
                    binary_files.append({"file": rel, "category": "safeguard"})
                continue

            if ext in (".chn", ".chan", ".lib", ".fxp", ".fx") or "lib" in low_rel:
                libraries.append({"name": Path(name).stem, "file": rel, "category": "fx" if (ext in (".fxp", ".fx") or "fx" in low_rel) else "channel"})
                if not is_bin and content.strip().startswith("/"):
                    for line in content.splitlines():
                        line = line.strip()
                        if line.startswith("/"):
                            toks = shlex.split(line) if line else []
                            if len(toks) >= 2:
                                apply_osc(toks[0], toks[1], working)
                elif not is_bin and content.strip().startswith("{"):
                    try:
                        obj = json.loads(content)
                        if obj.get("name") and ext in (".fxp", ".fx"):
                            fx_entries.append({"slot": str(obj.get("slot") or "FX"), "name": str(obj["name"])})
                    except Exception:
                        pass
                elif is_bin:
                    binary_files.append({"file": rel, "category": "library"})
                continue

            if ext in (".scn", ".shw", ".snp", ".cue", ".rou", ".snap", ".json"):
                sc_state = copy.deepcopy(working)
                before_all = counts["dsp"] + counts["fx"]
                if ext == ".json" or content.strip().startswith("{"):
                    try:
                        obj = json.loads(content)
                        ae = obj.get("ae_data") or obj
                        ch_obj = ae.get("ch") or obj.get("channels") or {}
                        for k, v in ch_obj.items():
                            if str(k).isdigit() and 1 <= int(k) <= self.profile["channels"] and isinstance(v, dict):
                                ch = sc_state["channels"][str(int(k))]
                                if v.get("name"):
                                    ch["name"] = str(v["name"])[:24]; ch["role"] = infer_channel_role(ch["name"]); counts["dsp"] += 1
                                if isinstance(v.get("fdr"), (int, float)):
                                    ch["fader"] = _clamp01((float(v["fdr"]) + 30.0) / 40.0); counts["dsp"] += 1
                                if "mute" in v and isinstance(v["mute"], (bool, int)):
                                    ch["mute"] = 1 if v["mute"] else 0; counts["dsp"] += 1
                                if isinstance(v.get("eq"), dict) and "on" in v["eq"]:
                                    ch["eq"]["on"] = 1 if v["eq"]["on"] else 0; counts["dsp"] += 1
                                if isinstance(v.get("gate"), dict) and "on" in v["gate"]:
                                    ch["gate"]["on"] = 1 if v["gate"]["on"] else 0; counts["gates"] += 1; counts["dsp"] += 1
                                if isinstance(v.get("dyn"), dict) and "on" in v["dyn"]:
                                    ch["comp"]["on"] = 1 if v["dyn"]["on"] else 0; counts["comps"] += 1; counts["dsp"] += 1
                                if v.get("safe"):
                                    safe_channels.add(int(k))
                        fx_obj = ae.get("fx") or obj.get("fx") or {}
                        for k, v in fx_obj.items():
                            if str(k) in sc_state["fx"] and isinstance(v, dict) and (v.get("mdl") or v.get("name")):
                                sc_state["fx"][str(k)]["name"] = str(v.get("mdl") or v.get("name"))
                                fx_entries.append({"slot": str(k), "name": sc_state["fx"][str(k)]["name"]})
                                counts["fx"] += 1
                    except Exception:
                        pass
                else:
                    for line in content.splitlines():
                        line = line.strip()
                        if line.startswith("/"):
                            try:
                                toks = shlex.split(line)
                            except ValueError:
                                toks = line.split()
                            if len(toks) >= 2:
                                apply_osc(toks[0], toks[1], sc_state)
                scenes.append({"name": Path(name).stem, "file": rel, "paramsApplied": (counts["dsp"] + counts["fx"]) - before_all, "state": sc_state})
                continue

            if ext == ".dat" or "scene" in low_rel:
                cat = "safeguard" if "safe" in low_rel else "library" if "lib" in low_rel else "fx" if "fx" in low_rel else "scene"
                if cat == "scene":
                    scenes.append({"name": Path(name).stem, "file": rel, "paramsApplied": 0, "binaryCataloged": True})
                binary_files.append({"file": rel, "category": cat})

        decoded = [s for s in scenes if "state" in s]
        with self.lock:
            if decoded:
                idx = max(0, min(len(decoded) - 1, int(active_scene_index or 0)))
                self.state = copy.deepcopy(decoded[idx]["state"])
            else:
                self.state = working
            locked = sorted(safe_channels)
            if apply_safes_as_locks and locked:
                merged = sorted(set(self.ai_config["lockedChannels"]) | set(locked))
                self.ai_config["lockedChannels"] = merged
                self._get_profile_filter_obj()["lockedChannels"] = list(merged)
                self._save_setlist_store()
            self.label_source = files[0].get("name", "bundle") if len(files) == 1 else f"{len(files)}-file bundle"
            self.imported_count = self.profile["channels"]
            self.last_sync_at = time.time()
            return {
                "ok": True, "labelSource": self.label_source, "counts": counts,
                "scenes": [{"index": i, "name": s["name"], "file": s["file"], "paramsApplied": s["paramsApplied"], "binaryCataloged": bool(s.get("binaryCataloged"))} for i, s in enumerate(scenes)],
                "libraries": libraries, "fx": fx_entries[:16], "safeguards": locked,
                "lockedChannels": self.ai_config["lockedChannels"], "binaryCataloged": len(binary_files),
                "binaryNotice": f"{len(binary_files)} proprietary binary file(s) cataloged — use live TCP/MIDI sync for exact DSP values." if binary_files else "",
                "state": copy.deepcopy(self.state),
            }

    def import_labels(self, source: str = "", channels: list[Any] | None = None, reset: bool = False) -> dict[str, Any]:
        if reset or (not source and not channels):
            return self.clear_labels()
        applied = []
        with self.lock:
            for i, item in enumerate((channels or [])[:self.profile["channels"]]):
                ch_num = int(item.get("ch") or i + 1) if isinstance(item, dict) else i + 1
                name = str(item.get("name", "") if isinstance(item, dict) else item).strip()[:24]
                role = item.get("role", "") if isinstance(item, dict) else ""
                if role not in VALID_ROLES:
                    role = infer_channel_role(name)
                if 1 <= ch_num <= self.profile["channels"] and name:
                    self.state["channels"][str(ch_num)]["name"] = name
                    self.state["channels"][str(ch_num)]["role"] = role
                    applied.append({"ch": ch_num, "name": name, "role": role})
            self.label_source = str(source or "Imported file")
            self.imported_count = len(applied)
            return {"ok": True, "labelSource": self.label_source, "importedCount": len(applied), "applied": applied, "state": copy.deepcopy(self.state)}

    def clear_labels(self) -> dict[str, Any]:
        with self.lock:
            self.state = build_state_for_profile(self.profile)
            self.label_source = ""
            self.imported_count = 0
            return {"ok": True, "labelSource": "", "importedCount": 0, "state": copy.deepcopy(self.state)}

    def save_snapshot(self, label: str = "") -> dict[str, Any]:
        with self.lock:
            snap = {"id": f"u-snap-{int(time.time()*1000)}", "label": str(label or "").strip() or f"Snapshot {time.strftime('%H:%M:%S')}", "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"), "profileId": self.profile["id"], "state": copy.deepcopy(self.state)}
            self.snapshots.append(snap)
            self.snapshots = self.snapshots[-20:]
            self._save_snapshots()
            return {"id": snap["id"], "label": snap["label"], "createdAt": snap["createdAt"]}

    def list_snapshots(self) -> list[dict[str, str]]:
        with self.lock:
            return [{"id": s["id"], "label": s["label"], "createdAt": s["createdAt"]} for s in reversed(self.snapshots)]

    def restore_snapshot(self, snap_id: str) -> dict[str, Any]:
        with self.lock:
            t = next((s for s in self.snapshots if s["id"] == snap_id), None)
            if not t:
                raise ValueError(f"Snapshot not found: {snap_id}")
            self.state = copy.deepcopy(t["state"])
            return {"ok": True, "restored": t["label"]}

    def get_status(self) -> dict[str, Any]:
        with self.lock:
            return {"ok": True, "profile": self.profile, "mode": self.mode, "connected": self.connected, "ip": self.ip, "port": self.port, "midiChannel": self.midi_channel, "lastSyncAt": self.last_sync_at, "labelSource": self.label_source, "importedCount": self.imported_count, "fxTypes": FX_CATALOG, "snapshotCount": len(self.snapshots)}

    def get_state(self) -> dict[str, Any]:
        with self.lock:
            return copy.deepcopy(self.state)

    def get_ai_status(self) -> dict[str, Any]:
        with self.lock:
            return copy.deepcopy(self.ai_config)

    def update_ai_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            if patch.get("mixMode") in ("monitor", "assist", "auto"):
                self.ai_config["mixMode"] = patch["mixMode"]
            if patch.get("profile") in ("speech", "music", "hybrid"):
                self.ai_config["profile"] = patch["profile"]
            if isinstance(patch.get("lockedChannels"), list):
                clean = sorted({int(x) for x in patch["lockedChannels"] if 1 <= int(x) <= self.profile["channels"]})
                self.ai_config["lockedChannels"] = clean
                self._get_profile_filter_obj()["lockedChannels"] = list(clean)
                self._save_setlist_store()
            if patch.get("clearLog"):
                self.ai_config["actionLog"] = []
            return copy.deepcopy(self.ai_config)
