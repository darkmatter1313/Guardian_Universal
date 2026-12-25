"""Local-only launcher server for Guardian Universal."""
from __future__ import annotations

import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from universal_backend import UniversalBridge, calculate_fx_preset

PORT = int(os.environ.get("PORT", "8765"))
ROOT = Path(__file__).resolve().parent
BRIDGE = UniversalBridge(ROOT)


class UniversalHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def _send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        return json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path == "/api/profiles":
            return self._send_json(200, {"ok": True, "profiles": BRIDGE.profiles})
        if path == "/api/console/status":
            return self._send_json(200, {**BRIDGE.get_status(), "state": BRIDGE.get_state()})
        if path == "/api/console/snapshots":
            return self._send_json(200, {"ok": True, "snapshots": BRIDGE.list_snapshots()})
        if path == "/api/ai/status":
            return self._send_json(200, BRIDGE.get_ai_status())
        if path == "/api/setlist":
            return self._send_json(200, BRIDGE.get_setlist())
        if path == "/api/scenes/current":
            return self._send_json(200, BRIDGE.get_current_scene())
        if path == "/api/recall-filters":
            return self._send_json(200, BRIDGE.get_recall_filters())
        if path == "/api/knowledge":
            kp = ROOT / "knowledge_base.json"
            if kp.exists():
                return self._send_json(200, json.loads(kp.read_text(encoding="utf-8")))
            return self._send_json(404, {"ok": False, "error": "knowledge_base.json missing"})
        if path.startswith("/api/"):
            return self._send_json(404, {"ok": False, "error": f"Unknown API route: {path}"})
        # Explicit path-traversal protection matching electron-main.cjs
        if ".." in path or "\\" in path or "\x00" in path:
            return self._send_json(403, {"ok": False, "error": "Forbidden path"})
        rel = path.lstrip("/")
        if rel:
            resolved = (ROOT / rel).resolve()
            if not str(resolved).startswith(str(ROOT) + os.sep):
                return self._send_json(403, {"ok": False, "error": "Forbidden path"})
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self._read_json()
            if path == "/api/console/select":
                return self._send_json(200, {**BRIDGE.select_profile(str(body.get("profileId", ""))), "state": BRIDGE.get_state()})
            if path == "/api/console/discover":
                return self._send_json(200, {"ok": True, "devices": BRIDGE.discover(int(body.get("timeoutMs", 1200)))})
            if path == "/api/console/connect":
                st = BRIDGE.connect(ip=str(body.get("ip", "")), port=body.get("port"), midi_channel=int(body.get("midiChannel", 1)), simulator=bool(body.get("simulator", False)), mode=str(body.get("mode", "")))
                return self._send_json(200, {**st, "state": BRIDGE.get_state()})
            if path == "/api/console/disconnect":
                return self._send_json(200, BRIDGE.disconnect())
            if path == "/api/console/sync":
                BRIDGE.last_sync_at = __import__("time").time()
                return self._send_json(200, {**BRIDGE.get_status(), "state": BRIDGE.get_state()})
            if path == "/api/console/set":
                return self._send_json(200, BRIDGE.set_param(str(body.get("path", "")), body.get("value"), reason=str(body.get("reason", ""))))
            if path == "/api/console/import-bundle":
                return self._send_json(200, BRIDGE.import_bundle(files=body.get("files"), apply_safes_as_locks=bool(body.get("applySafesAsLocks", True)), push_live=bool(body.get("pushLive", False)), active_scene_index=int(body.get("activeSceneIndex", 0))))
            if path == "/api/console/import-scene":
                return self._send_json(200, BRIDGE.import_scene(str(body.get("content", "")), str(body.get("filename", "scene.scn")), bool(body.get("pushLive", False))))
            if path == "/api/console/import-labels":
                return self._send_json(200, BRIDGE.import_labels(source=str(body.get("source", "")), channels=body.get("channels"), reset=bool(body.get("reset", False))))
            if path == "/api/console/clear-labels":
                return self._send_json(200, BRIDGE.clear_labels())
            if path == "/api/console/snapshot":
                action = body.get("action", "save")
                if action == "save":
                    return self._send_json(200, {"ok": True, "snapshot": BRIDGE.save_snapshot(str(body.get("label", ""))), "snapshots": BRIDGE.list_snapshots()})
                if action == "restore":
                    return self._send_json(200, {**BRIDGE.restore_snapshot(str(body.get("id", ""))), "state": BRIDGE.get_state()})
                return self._send_json(200, {"ok": True, "snapshots": BRIDGE.list_snapshots()})
            if path == "/api/setlist":
                return self._send_json(200, BRIDGE.update_setlist(body))
            if path == "/api/scenes/recall":
                return self._send_json(200, BRIDGE.recall_scene(scene_index=int(body.get("sceneIndex", 1)), scene_name=str(body.get("sceneName", "")), song_id=str(body.get("songId", "")), source=str(body.get("source", "app")), snapshot_id=str(body.get("snapshotId", ""))))
            if path == "/api/scenes/save":
                return self._send_json(200, BRIDGE.save_current_scene(label=str(body.get("label", "")), song_id=str(body.get("songId", ""))))
            if path == "/api/recall-filters":
                return self._send_json(200, BRIDGE.update_recall_filters(body))
            if path == "/api/fx/calculate":
                return self._send_json(200, {"ok": True, "preset": calculate_fx_preset(body.get("bpm", 120), str(body.get("roomSize", "medium_sanctuary")))})
            if path == "/api/fx/apply":
                return self._send_json(200, BRIDGE.apply_fx_preset(bpm=body.get("bpm", 120), room_size=str(body.get("roomSize", "medium_sanctuary"))))
            if path == "/api/ai/config":
                return self._send_json(200, BRIDGE.update_ai_config(body))
            return self._send_json(404, {"ok": False, "error": f"Unknown API route: {path}"})
        except ValueError as exc:
            return self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            return self._send_json(500, {"ok": False, "error": str(exc)})


if __name__ == "__main__":
    os.chdir(ROOT)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), UniversalHandler)
    print(f"Guardian Universal is running at http://localhost:{PORT}")
    print("Keep this window open while monitoring. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        BRIDGE.disconnect()
        server.server_close()
