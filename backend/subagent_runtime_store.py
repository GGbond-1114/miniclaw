from __future__ import annotations

import json
from pathlib import Path
from threading import Lock, RLock
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SUBAGENT_TASKS_DIR = PROJECT_ROOT / "backend" / "storage" / "subagent_tasks"

_TASK_LOCKS: dict[str, RLock] = {}
_TASK_LOCKS_GUARD = Lock()


def _task_dir(task_id: str) -> Path:
    return SUBAGENT_TASKS_DIR / task_id


def _task_file(task_id: str) -> Path:
    return _task_dir(task_id) / "task.json"


def _manifest_file(task_id: str) -> Path:
    return _task_dir(task_id) / "manifest.json"


def _runtime_file(task_id: str) -> Path:
    return _task_dir(task_id) / "runtime.json"


def _messages_file(task_id: str) -> Path:
    return _task_dir(task_id) / "messages.json"


def _events_file(task_id: str) -> Path:
    return _task_dir(task_id) / "events.jsonl"


def _task_lock(task_id: str) -> RLock:
    with _TASK_LOCKS_GUARD:
        lock = _TASK_LOCKS.get(task_id)
        if lock is None:
            lock = RLock()
            _TASK_LOCKS[task_id] = lock
        return lock


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def _append_jsonl(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(payload, ensure_ascii=False) + "\n")


def ensure_task_layout(task_id: str) -> None:
    task_dir = _task_dir(task_id)
    (task_dir / "outputs").mkdir(parents=True, exist_ok=True)
    (task_dir / "scratch").mkdir(parents=True, exist_ok=True)
    (task_dir / "logs").mkdir(parents=True, exist_ok=True)

    messages_path = _messages_file(task_id)
    if not messages_path.exists():
        _write_json(messages_path, [])

    events_path = _events_file(task_id)
    if not events_path.exists():
        events_path.touch()


def initialize_subagent_session(task_payload: dict[str, Any]) -> None:
    task_id = str(task_payload["task_id"])
    with _task_lock(task_id):
        ensure_task_layout(task_id)
        if not _task_file(task_id).exists():
            _write_json(_task_file(task_id), task_payload)
        if not _manifest_file(task_id).exists():
            _write_json(_manifest_file(task_id), task_payload)
        runtime_payload = dict(task_payload)
        runtime_payload.setdefault("message_count", 0)
        runtime_payload.setdefault("event_count", 0)
        _write_json(_runtime_file(task_id), runtime_payload)


def read_runtime_snapshot(task_key: str) -> dict[str, Any]:
    path = _runtime_file(task_key)
    if not path.exists():
        raise FileNotFoundError(f"Runtime for task '{task_key}' not found")
    return _read_json(path, {})


def _sync_manifest(task_key: str, updates: dict[str, Any]) -> dict[str, Any]:
    manifest = _read_json(_manifest_file(task_key), {})
    manifest.update(updates)
    _write_json(_manifest_file(task_key), manifest)
    return manifest


def update_runtime_snapshot(task_key: str, **updates: Any) -> dict[str, Any]:
    with _task_lock(task_key):
        runtime_payload = _read_json(_runtime_file(task_key), {})
        runtime_payload.update(updates)
        _write_json(_runtime_file(task_key), runtime_payload)
        _sync_manifest(task_key, runtime_payload)
        return runtime_payload


def append_subagent_message(task_id: str, message: dict[str, Any]) -> dict[str, Any]:
    with _task_lock(task_id):
        messages = _read_json(_messages_file(task_id), [])
        entry = dict(message)
        entry.setdefault("id", f"msg_{len(messages) + 1}")
        messages.append(entry)
        _write_json(_messages_file(task_id), messages)
        update_runtime_snapshot(task_id, message_count=len(messages))
        return entry


def load_subagent_messages(task_id: str) -> list[dict[str, Any]]:
    path = _messages_file(task_id)
    if not path.exists():
        return []
    return _read_json(path, [])


def append_subagent_event(task_key: str, event_type: str, **payload: Any) -> dict[str, Any]:
    with _task_lock(task_key):
        runtime_payload = _read_json(_runtime_file(task_key), {})
        event_count = int(runtime_payload.get("event_count", 0)) + 1
        event = {"seq": event_count, "type": event_type, **payload}
        _append_jsonl(_events_file(task_key), event)
        update_runtime_snapshot(task_key, event_count=event_count)
        return event


def tail_subagent_events(task_id: str, after_seq: int = 0, limit: int = 200) -> list[dict[str, Any]]:
    path = _events_file(task_id)
    if not path.exists():
        return []

    events: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            event = json.loads(line)
            if int(event.get("seq", 0)) <= after_seq:
                continue
            events.append(event)
            if len(events) >= limit:
                break
    return events
