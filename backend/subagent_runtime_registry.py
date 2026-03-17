from __future__ import annotations

from threading import Lock
from typing import Any


class SubagentRuntimeRegistry:
    def __init__(self) -> None:
        self._lock = Lock()
        self._runs: dict[str, dict[str, Any]] = {}

    def register(self, run_payload: dict[str, Any]) -> dict[str, Any]:
        run_id = str(run_payload["run_id"])
        with self._lock:
            self._runs[run_id] = dict(run_payload)
            return dict(self._runs[run_id])

    def update(self, run_key: str, **updates: Any) -> dict[str, Any] | None:
        with self._lock:
            current = self._runs.get(run_key)
            if current is None:
                return None
            current.update(updates)
            return dict(current)

    def unregister(self, run_id: str) -> dict[str, Any] | None:
        with self._lock:
            current = self._runs.pop(run_id, None)
            return dict(current) if current is not None else None

    def list_active(self) -> list[dict[str, Any]]:
        with self._lock:
            runs = [dict(payload) for payload in self._runs.values()]
        runs.sort(key=lambda item: item.get("last_heartbeat_at") or item.get("started_at") or "", reverse=True)
        return runs


_RUNTIME_REGISTRY = SubagentRuntimeRegistry()


def register_active_run(run_payload: dict[str, Any]) -> dict[str, Any]:
    return _RUNTIME_REGISTRY.register(run_payload)


def update_active_run(run_key: str, **updates: Any) -> dict[str, Any] | None:
    return _RUNTIME_REGISTRY.update(run_key, **updates)


def unregister_active_run(run_id: str) -> dict[str, Any] | None:
    return _RUNTIME_REGISTRY.unregister(run_id)


def list_active_runs() -> list[dict[str, Any]]:
    return _RUNTIME_REGISTRY.list_active()
