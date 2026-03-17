from __future__ import annotations

import json
import os
import re
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any

from langchain.agents import create_agent
from langchain.tools import ToolRuntime
from langchain_core.messages import HumanMessage
from langchain_core.tools import BaseTool, StructuredTool
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field, ValidationError

from backend.agent_core import load_file_content
from backend.subagent_runtime_registry import (
    list_active_runs,
    register_active_run,
    unregister_active_run,
    update_active_run,
)
from backend.subagent_runtime_store import (
    append_subagent_event,
    append_subagent_message,
    initialize_subagent_session,
    load_subagent_messages,
    read_runtime_snapshot,
    tail_subagent_events,
    update_runtime_snapshot,
)
from backend.tools.core_tools import get_core_tool_specs, get_core_tools_by_name

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SUBAGENTS_DIR = PROJECT_ROOT / "backend" / "subagents"
SUBAGENT_TASKS_DIR = PROJECT_ROOT / "backend" / "storage" / "subagent_tasks"
DEFAULT_SUBAGENT_TOOLS = ["read_file", "write_file", "list_directory", "fetch_url"]
DEFAULT_PRIMARY_OUTPUT = "outputs/summary.md"


class SubagentConfig(BaseModel):
    id: str
    name: str | None = None
    label: str = ""
    description: str
    system_prompt: str
    model: str | None = None
    tools: list[str] = Field(default_factory=list)
    skills: list[str] = Field(default_factory=list)
    enabled: bool = True
    output_contract: str = ""
    notes: str = ""
    interrupt_on: dict[str, bool] = Field(default_factory=dict)


class TaskOutput(BaseModel):
    path: str
    kind: str = "artifact"
    description: str = ""
    size_bytes: int | None = None


class SubagentTaskRecord(BaseModel):
    task_id: str
    session_id: str = ""
    parent_session_id: str = "main_session"
    parent_message_id: str | None = None
    run_id: str | None = None
    subagent_id: str
    subagent_label: str
    status: str
    goal: str
    requested_by: str = "main_agent"
    executor_type: str = "in_process"
    current_step: str = ""
    current_tool: str | None = None
    created_at: str
    started_at: str | None = None
    last_heartbeat_at: str | None = None
    ended_at: str | None = None
    completed_at: str | None = None
    workspace_dir: str
    primary_output: str | None = None
    outputs: list[TaskOutput] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    final_message: str = ""
    next_action_hint: str = ""
    event_count: int = 0
    message_count: int = 0
    pid: int | None = None
    worker_id: str | None = None


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _sanitize_identifier(value: str) -> str:
    value = re.sub(r"[^a-zA-Z0-9_-]+", "-", value.strip())
    return value.strip("-_") or "item"


def _config_path(subagent_id: str) -> Path:
    return SUBAGENTS_DIR / f"{subagent_id}.json"


def _task_dir(task_id: str) -> Path:
    return SUBAGENT_TASKS_DIR / task_id


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def _message_to_text(message: Any) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, dict):
                text = item.get("text")
                if text:
                    chunks.append(str(text))
            else:
                chunks.append(str(item))
        return "\n".join(chunks)
    return str(content)


def _message_role(message: Any) -> str:
    message_type = getattr(message, "type", "") or ""
    if message_type == "human":
        return "user"
    if message_type == "ai":
        return "assistant"
    return message_type or "assistant"


def _extract_runtime_context(runtime: ToolRuntime) -> dict[str, Any]:
    parent_session_id = "main_session"
    parent_message_id = getattr(runtime, "tool_call_id", None)
    requested_by = "main_agent"

    for candidate in (getattr(runtime, "context", None), getattr(runtime, "config", None)):
        if isinstance(candidate, dict):
            parent_session_id = candidate.get("session_id", parent_session_id)
            requested_by = candidate.get("requested_by", requested_by)
            parent_message_id = candidate.get("parent_message_id", parent_message_id)
            configurable = candidate.get("configurable")
            if isinstance(configurable, dict):
                parent_session_id = configurable.get("session_id", parent_session_id)
                parent_message_id = configurable.get("parent_message_id", parent_message_id)

    return {
        "parent_session_id": parent_session_id,
        "parent_message_id": parent_message_id,
        "requested_by": requested_by,
    }


def _ensure_default_subagents() -> None:
    SUBAGENTS_DIR.mkdir(parents=True, exist_ok=True)
    existing = list(SUBAGENTS_DIR.glob("*.json"))
    if existing:
        return

    defaults = [
        SubagentConfig(
            id="repo-researcher",
            label="Repo Researcher",
            description="用于大范围搜索代码、阅读多个文件并归纳发现，适合复杂代码和技能分析。",
            system_prompt=(
                "你是代码库研究助手。优先搜索、阅读、归纳和形成证据链。"
                "除非任务明确要求，不要大规模修改代码。"
            ),
            tools=["list_directory", "read_file", "fetch_url", "search_knowledge_base", "write_file"],
            output_contract="返回简短回执，并将完整成果写入工作目录中的 outputs 文件夹。",
        ),
        SubagentConfig(
            id="report-writer",
            label="Report Writer",
            description="用于把研究结果、中间笔记和上下文材料整理成清晰的 Markdown 报告。",
            system_prompt=(
                "你是报告撰写助手。请将已有材料整理成层次清晰、可直接交付的 Markdown 文档。"
            ),
            tools=["read_file", "write_file", "list_directory"],
            output_contract="将主报告写入 outputs/report.md，并在 outputs/summary.md 中写精简摘要。",
        ),
    ]

    for config in defaults:
        save_subagent_config(config)


def get_subagent_tool_options(root_dir: str = ".") -> list[dict[str, str]]:
    return get_core_tool_specs(root_dir)


def list_subagent_configs() -> list[SubagentConfig]:
    _ensure_default_subagents()
    configs: list[SubagentConfig] = []
    for path in sorted(SUBAGENTS_DIR.glob("*.json")):
        try:
            configs.append(SubagentConfig.model_validate(_read_json(path)))
        except ValidationError:
            continue
    return configs


def get_subagent_config(subagent_id: str) -> SubagentConfig:
    path = _config_path(subagent_id)
    if not path.exists():
        raise FileNotFoundError(f"Subagent '{subagent_id}' not found")
    return SubagentConfig.model_validate(_read_json(path))


def save_subagent_config(config: SubagentConfig, *, previous_id: str | None = None) -> SubagentConfig:
    normalized_id = _sanitize_identifier(config.id)
    payload = config.model_copy(
        update={
            "id": normalized_id,
            "name": config.name or normalized_id,
            "label": config.label or normalized_id.replace("-", " ").title(),
            "tools": config.tools or DEFAULT_SUBAGENT_TOOLS,
        }
    )

    SUBAGENTS_DIR.mkdir(parents=True, exist_ok=True)
    old_path = _config_path(previous_id) if previous_id else None
    new_path = _config_path(normalized_id)

    if old_path and old_path.exists() and old_path != new_path:
        old_path.unlink()

    _write_json(new_path, payload.model_dump())
    return payload


def delete_subagent_config(subagent_id: str) -> None:
    path = _config_path(subagent_id)
    if not path.exists():
        raise FileNotFoundError(f"Subagent '{subagent_id}' not found")
    path.unlink()


def _discover_workspace_files(workspace_dir: Path) -> list[TaskOutput]:
    outputs: list[TaskOutput] = []
    for path in sorted(workspace_dir.rglob("*")):
        if not path.is_file():
            continue
        rel_path = path.relative_to(workspace_dir).as_posix()
        kind = "artifact"
        if rel_path == "task.json":
            kind = "task"
        elif rel_path == "manifest.json":
            kind = "manifest"
        elif rel_path == "runtime.json":
            kind = "runtime"
        elif rel_path == "messages.json":
            kind = "messages"
        elif rel_path == "events.jsonl":
            kind = "events"
        elif rel_path.startswith("outputs/"):
            kind = "output"
        elif rel_path.startswith("scratch/"):
            kind = "scratch"
        elif rel_path.startswith("logs/"):
            kind = "log"
        outputs.append(
            TaskOutput(
                path=rel_path,
                kind=kind,
                description=rel_path.replace("_", " "),
                size_bytes=path.stat().st_size,
            )
        )
    return outputs


def _pick_primary_output(outputs: list[TaskOutput]) -> str | None:
    output_paths = [item.path for item in outputs]
    if DEFAULT_PRIMARY_OUTPUT in output_paths:
        return DEFAULT_PRIMARY_OUTPUT
    for preferred in ("outputs/report.md", "outputs/findings.md"):
        if preferred in output_paths:
            return preferred
    for item in outputs:
        if item.kind == "output":
            return item.path
    return None


def _runtime_summary(record: SubagentTaskRecord) -> dict[str, Any]:
    return {
        "task_id": record.task_id,
        "run_id": record.run_id,
        "session_id": record.session_id,
        "parent_session_id": record.parent_session_id,
        "parent_message_id": record.parent_message_id,
        "subagent_id": record.subagent_id,
        "subagent_label": record.subagent_label,
        "status": record.status,
        "goal": record.goal,
        "requested_by": record.requested_by,
        "executor_type": record.executor_type,
        "current_step": record.current_step,
        "current_tool": record.current_tool,
        "created_at": record.created_at,
        "started_at": record.started_at,
        "last_heartbeat_at": record.last_heartbeat_at,
        "ended_at": record.ended_at,
        "completed_at": record.completed_at,
        "workspace_dir": record.workspace_dir,
        "primary_output": record.primary_output,
        "outputs": [output.model_dump() for output in record.outputs],
        "errors": record.errors,
        "final_message": record.final_message,
        "next_action_hint": record.next_action_hint,
        "event_count": record.event_count,
        "message_count": record.message_count,
        "pid": record.pid,
        "worker_id": record.worker_id,
    }


def create_task_workspace(
    subagent: SubagentConfig,
    goal: str,
    *,
    parent_session_id: str = "main_session",
    parent_message_id: str | None = None,
    requested_by: str = "main_agent",
) -> SubagentTaskRecord:
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    task_id = f"task_{timestamp}_{_sanitize_identifier(subagent.id)}_{uuid.uuid4().hex[:8]}"
    workspace_dir = _task_dir(task_id)
    created_at = _now_iso()
    record = SubagentTaskRecord(
        task_id=task_id,
        session_id=f"subagent_{task_id}",
        parent_session_id=parent_session_id,
        parent_message_id=parent_message_id,
        run_id=f"run_{uuid.uuid4().hex[:12]}",
        subagent_id=subagent.id,
        subagent_label=subagent.label or subagent.id,
        status="queued",
        goal=goal,
        requested_by=requested_by,
        executor_type="in_process",
        current_step="queued",
        created_at=created_at,
        last_heartbeat_at=created_at,
        workspace_dir=workspace_dir.relative_to(PROJECT_ROOT).as_posix(),
        primary_output=DEFAULT_PRIMARY_OUTPUT,
        next_action_hint=f"先读取 {DEFAULT_PRIMARY_OUTPUT}",
        pid=os.getpid(),
        worker_id="backend-main-process",
    )

    initialize_subagent_session(record.model_dump())
    return record


def _artifact_paths(outputs: list[TaskOutput]) -> set[str]:
    return {
        output.path
        for output in outputs
        if output.kind in {"output", "scratch", "log"}
    }


def _emit_new_artifact_events(task_id: str, seen_artifacts: set[str]) -> set[str]:
    outputs = _discover_workspace_files(_task_dir(task_id))
    current_paths = _artifact_paths(outputs)
    for path in sorted(current_paths - seen_artifacts):
        append_subagent_event(task_id, "file_written", ts=_now_iso(), path=path)
    return current_paths


def finalize_task_workspace(task_id: str, *, status: str, final_message: str = "", errors: list[str] | None = None) -> SubagentTaskRecord:
    workspace_dir = _task_dir(task_id)
    manifest_path = workspace_dir / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"Manifest for task '{task_id}' not found")

    current = SubagentTaskRecord.model_validate(_read_json(manifest_path))
    runtime_snapshot = read_runtime_snapshot(task_id)

    summary_path = workspace_dir / DEFAULT_PRIMARY_OUTPUT
    if final_message and not summary_path.exists():
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        summary_path.write_text(final_message, encoding="utf-8")

    outputs = _discover_workspace_files(workspace_dir)
    primary_output = _pick_primary_output(outputs)
    ended_at = _now_iso()
    updated = current.model_copy(
        update={
            "status": status,
            "current_step": "completed" if status == "completed" else "failed",
            "current_tool": None,
            "completed_at": ended_at,
            "ended_at": ended_at,
            "last_heartbeat_at": ended_at,
            "outputs": outputs,
            "primary_output": primary_output,
            "final_message": final_message,
            "errors": errors or [],
            "event_count": int(runtime_snapshot.get("event_count", current.event_count)),
            "message_count": int(runtime_snapshot.get("message_count", current.message_count)),
            "next_action_hint": (
                f"先读取 {primary_output}" if primary_output else "查看 manifest.json 了解详细产出"
            ),
        }
    )

    update_runtime_snapshot(task_id, **_runtime_summary(updated))
    _write_json(manifest_path, updated.model_dump())
    return updated


def list_subagent_tasks(*, subagent_id: str | None = None, limit: int = 50) -> list[SubagentTaskRecord]:
    SUBAGENT_TASKS_DIR.mkdir(parents=True, exist_ok=True)
    records: list[SubagentTaskRecord] = []
    for manifest in SUBAGENT_TASKS_DIR.glob("*/manifest.json"):
        try:
            record = SubagentTaskRecord.model_validate(_read_json(manifest))
        except ValidationError:
            continue
        if subagent_id and record.subagent_id != subagent_id:
            continue
        records.append(record)

    records.sort(key=lambda item: item.started_at or item.created_at, reverse=True)
    return records[:limit]


def get_subagent_task(task_id: str) -> SubagentTaskRecord:
    path = _task_dir(task_id) / "manifest.json"
    if not path.exists():
        raise FileNotFoundError(f"Task '{task_id}' not found")
    return SubagentTaskRecord.model_validate(_read_json(path))


def get_subagent_messages(task_id: str) -> list[dict[str, Any]]:
    task_dir = _task_dir(task_id)
    if not task_dir.exists():
        raise FileNotFoundError(f"Task '{task_id}' not found")
    return load_subagent_messages(task_id)


def get_subagent_events(task_id: str, *, after_seq: int = 0, limit: int = 200) -> list[dict[str, Any]]:
    task_dir = _task_dir(task_id)
    if not task_dir.exists():
        raise FileNotFoundError(f"Task '{task_id}' not found")
    return tail_subagent_events(task_id, after_seq=after_seq, limit=limit)


def list_active_subagent_runs() -> list[dict[str, Any]]:
    return list_active_runs()


def _load_skill_context(skill_paths: list[str]) -> str:
    sections: list[str] = []
    for relative_path in skill_paths:
        skill_path = PROJECT_ROOT / relative_path
        if not skill_path.exists():
            continue
        sections.append(f"## Skill Reference: {relative_path}\n\n{load_file_content(str(skill_path))}")
    return "\n\n".join(sections)


def build_task_receipt(record: SubagentTaskRecord) -> str:
    lines = [
        f"status: {record.status}",
        f"task_id: {record.task_id}",
        f"run_id: {record.run_id or '(none)'}",
        f"session_id: {record.session_id}",
        f"subagent_id: {record.subagent_id}",
        f"workspace_dir: {record.workspace_dir}",
        f"message_count: {record.message_count}",
        f"event_count: {record.event_count}",
        f"primary_output: {record.primary_output or '(none)'}",
        "saved_files:",
    ]
    for output in record.outputs:
        if output.kind in {"task", "manifest", "runtime", "messages", "events"}:
            continue
        lines.append(f"- {output.path}")
    if record.next_action_hint:
        lines.append(f"next_action_hint: {record.next_action_hint}")
    if record.errors:
        lines.append(f"errors: {'; '.join(record.errors)}")
    return "\n".join(lines)


def build_subagent_prompt(config: SubagentConfig, task_record: SubagentTaskRecord, user_description: str) -> str:
    workspace_dir = task_record.workspace_dir
    skill_context = _load_skill_context(config.skills)
    output_contract = config.output_contract or (
        "把精简摘要写入 outputs/summary.md，必要时把详细报告写入 outputs/report.md。"
    )

    sections = [
        f"你是子智能体 `{config.id}`。",
        f"任务目标：{user_description}",
        f"工作目录：{workspace_dir}",
        "你必须遵守以下工作区协议：",
        "1. 所有重要产出都写入工作目录内，优先放入 outputs/ 目录。",
        "2. 如果成果较长，不要只在最终回复中输出全文，而要写入文件。",
        "3. 你可以在 scratch/ 里保存过程笔记或中间产物。",
        f"4. {output_contract}",
        "5. 最终回复只返回简短回执，说明是否完成、生成了哪些文件、建议主智能体先读取哪个文件。",
        "6. 不要修改工作目录之外的无关文件，除非任务明确要求。",
    ]

    if skill_context:
        sections.append("以下是与你绑定的技能参考：")
        sections.append(skill_context)

    return "\n\n".join(sections)


def _create_message_entry(message: Any) -> dict[str, Any]:
    tool_calls = getattr(message, "tool_calls", None)
    return {
        "id": getattr(message, "id", None),
        "role": _message_role(message),
        "content": _message_to_text(message),
        "created_at": _now_iso(),
        "tool_calls": tool_calls,
        "tool_call_id": getattr(message, "tool_call_id", None),
        "name": getattr(message, "name", None),
        "raw_type": type(message).__name__,
    }


def _update_active_runtime(task_record: SubagentTaskRecord, **updates: Any) -> SubagentTaskRecord:
    update_payload = task_record.model_copy(update=updates)
    runtime_payload = _runtime_summary(update_payload)
    stored_snapshot = update_runtime_snapshot(task_record.task_id, **runtime_payload)
    runtime_payload["message_count"] = int(stored_snapshot.get("message_count", update_payload.message_count))
    runtime_payload["event_count"] = int(stored_snapshot.get("event_count", update_payload.event_count))
    update_active_run(task_record.run_id or "", **runtime_payload)
    return update_payload.model_copy(
        update={
            "message_count": runtime_payload["message_count"],
            "event_count": runtime_payload["event_count"],
        }
    )


class SubagentRuntime:
    def __init__(
        self,
        *,
        default_model_name: str,
        api_key: str | None,
        base_url: str,
        temperature: float,
        root_dir: str = ".",
    ) -> None:
        self.default_model_name = default_model_name
        self.api_key = api_key
        self.base_url = base_url
        self.temperature = temperature
        self.root_dir = root_dir
        self.configs = [config for config in list_subagent_configs() if config.enabled]

    def _make_model(self, model_name: str | None = None) -> ChatOpenAI:
        normalized_model = model_name or self.default_model_name
        if ":" in normalized_model:
            normalized_model = normalized_model.split(":", 1)[1]
        return ChatOpenAI(
            model=normalized_model,
            temperature=self.temperature,
            api_key=self.api_key,
            base_url=self.base_url,
        )

    def _build_subagent_agent(self, config: SubagentConfig, root_dir: str | None = None):
        task_root = root_dir or self.root_dir
        tool_names = config.tools or DEFAULT_SUBAGENT_TOOLS
        tools = get_core_tools_by_name(tool_names, root_dir=task_root)
        system_prompt = config.system_prompt
        if config.skills:
            system_prompt += "\n\n你还可以参考绑定技能中的流程和说明，但请优先完成当前委派任务。"
        return create_agent(
            model=self._make_model(config.model),
            tools=tools,
            system_prompt=system_prompt,
            name=config.id,
        )

    def build_system_prompt_section(self) -> str:
        if not self.configs:
            return ""

        lines = [
            "## Subagent Protocol",
            "你可以使用 `task` 工具把复杂、独立、适合文件化产出的工作委托给子智能体。",
            "每次调用 task 都会自动创建工作目录，并持久化 runtime.json、messages.json、events.jsonl 以便追踪执行过程。",
            "可用子智能体：",
        ]
        for config in self.configs:
            lines.append(f"- `{config.id}`: {config.description}")
        return "\n".join(lines)

    def build_task_tool(self) -> BaseTool | None:
        if not self.configs:
            return None

        config_lookup = {config.id: config for config in self.configs}
        available_agents = "\n".join(f"- {config.id}: {config.description}" for config in self.configs)
        description = (
            "把复杂、独立、适合文件化产出的任务委托给子智能体。"
            "调用后系统会自动创建工作目录，并持久化 task.json、manifest.json、runtime.json、messages.json、events.jsonl。"
            "子智能体应把较长成果写入 outputs/ 文件夹，最终只回传任务状态和文件索引。\n\n"
            f"可用子智能体：\n{available_agents}"
        )

        def task(
            description: Annotated[str, "对子智能体的详细任务描述。请写清上下文、目标、输出要求。"],
            subagent_type: Annotated[str, "要使用的子智能体 ID。"],
            runtime: ToolRuntime,
        ) -> str:
            config = config_lookup.get(subagent_type)
            if config is None:
                allowed = ", ".join(sorted(config_lookup))
                return f"Subagent '{subagent_type}' 不存在。可用类型：{allowed}"

            context = _extract_runtime_context(runtime)
            task_record = create_task_workspace(config, description, **context)
            # Build agent per-task with workspace as root_dir so file tools are sandboxed
            workspace_abs = str((PROJECT_ROOT / task_record.workspace_dir).resolve())
            agent = self._build_subagent_agent(config, root_dir=workspace_abs)
            prompt = build_subagent_prompt(config, task_record, description)

            append_subagent_event(
                task_record.task_id,
                "task_created",
                ts=task_record.created_at,
                task_id=task_record.task_id,
                run_id=task_record.run_id,
            )
            append_subagent_message(
                task_record.task_id,
                {
                    "id": "system_prompt",
                    "role": "system",
                    "content": config.system_prompt,
                    "created_at": task_record.created_at,
                },
            )
            append_subagent_message(
                task_record.task_id,
                {
                    "id": "delegated_prompt",
                    "role": "user",
                    "content": prompt,
                    "created_at": task_record.created_at,
                },
            )
            append_subagent_event(
                task_record.task_id,
                "session_initialized",
                ts=_now_iso(),
                session_id=task_record.session_id,
            )

            started_at = _now_iso()
            task_record = task_record.model_copy(
                update={
                    "status": "running",
                    "started_at": started_at,
                    "last_heartbeat_at": started_at,
                    "current_step": "running delegated task",
                }
            )
            runtime_payload = _runtime_summary(task_record)
            update_runtime_snapshot(task_record.task_id, **runtime_payload)
            append_subagent_event(
                task_record.task_id,
                "run_started",
                ts=started_at,
                run_id=task_record.run_id,
                status="running",
            )
            initial_runtime = read_runtime_snapshot(task_record.task_id)
            task_record = task_record.model_copy(
                update={
                    "message_count": int(initial_runtime.get("message_count", task_record.message_count)),
                    "event_count": int(initial_runtime.get("event_count", task_record.event_count)),
                }
            )
            register_active_run(_runtime_summary(task_record))

            final_message = ""
            seen_artifacts = _artifact_paths(_discover_workspace_files(_task_dir(task_record.task_id)))
            tool_call_started_at: dict[str, tuple[str, float]] = {}

            try:
                subagent_config = {"recursion_limit": 200}
                for chunk in agent.stream({"messages": [HumanMessage(content=prompt)]}, subagent_config, stream_mode="updates"):
                    for node_name, node_output in chunk.items():
                        if not isinstance(node_output, dict) or "messages" not in node_output:
                            continue

                        current_step = f"node:{node_name}"
                        task_record = _update_active_runtime(
                            task_record,
                            current_step=current_step,
                            last_heartbeat_at=_now_iso(),
                        )

                        new_messages = node_output["messages"]
                        if not isinstance(new_messages, list):
                            new_messages = [new_messages]

                        for message in new_messages:
                            entry = append_subagent_message(task_record.task_id, _create_message_entry(message))
                            message_role = entry["role"]
                            task_record = _update_active_runtime(
                                task_record,
                                last_heartbeat_at=entry["created_at"],
                                message_count=len(load_subagent_messages(task_record.task_id)),
                            )

                            if message_role == "assistant":
                                append_subagent_event(
                                    task_record.task_id,
                                    "assistant_message",
                                    ts=entry["created_at"],
                                    message_id=entry["id"],
                                )
                                final_message = entry["content"] or final_message

                                for tool_call in entry.get("tool_calls") or []:
                                    call_id = tool_call.get("id") or f"call_{uuid.uuid4().hex[:8]}"
                                    tool_name = tool_call.get("name") or "unknown"
                                    tool_call_started_at[call_id] = (tool_name, time.perf_counter())
                                    append_subagent_event(
                                        task_record.task_id,
                                        "tool_call_started",
                                        ts=_now_iso(),
                                        call_id=call_id,
                                        tool_name=tool_name,
                                    )
                                    task_record = _update_active_runtime(
                                        task_record,
                                        current_step=f"calling {tool_name}",
                                        current_tool=tool_name,
                                    )
                            elif message_role == "tool":
                                call_id = entry.get("tool_call_id")
                                tool_name = entry.get("name") or "unknown"
                                duration_ms = None
                                if call_id and call_id in tool_call_started_at:
                                    tool_name, started_perf = tool_call_started_at.pop(call_id)
                                    duration_ms = int((time.perf_counter() - started_perf) * 1000)
                                append_subagent_event(
                                    task_record.task_id,
                                    "tool_call_completed",
                                    ts=entry["created_at"],
                                    call_id=call_id,
                                    tool_name=tool_name,
                                    duration_ms=duration_ms,
                                )
                                task_record = _update_active_runtime(
                                    task_record,
                                    current_step=f"completed {tool_name}",
                                    current_tool=None,
                                )

                        seen_artifacts = _emit_new_artifact_events(task_record.task_id, seen_artifacts)
                        runtime_snapshot = read_runtime_snapshot(task_record.task_id)
                        task_record = task_record.model_copy(
                            update={
                                "event_count": int(runtime_snapshot.get("event_count", task_record.event_count)),
                                "message_count": int(runtime_snapshot.get("message_count", task_record.message_count)),
                            }
                        )

                append_subagent_event(
                    task_record.task_id,
                    "task_completed",
                    ts=_now_iso(),
                    status="completed",
                )
                finalized = finalize_task_workspace(
                    task_record.task_id,
                    status="completed",
                    final_message=final_message,
                )
                unregister_active_run(task_record.run_id or "")
                return build_task_receipt(finalized)
            except Exception as exc:
                append_subagent_event(
                    task_record.task_id,
                    "task_failed",
                    ts=_now_iso(),
                    status="failed",
                    error=str(exc),
                )
                finalized = finalize_task_workspace(
                    task_record.task_id,
                    status="failed",
                    final_message=str(exc),
                    errors=[str(exc)],
                )
                unregister_active_run(task_record.run_id or "")
                return build_task_receipt(finalized)

        return StructuredTool.from_function(name="task", func=task, description=description)
