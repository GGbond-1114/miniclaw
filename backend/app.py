import os
import json
import asyncio
import time
import base64
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import List, Optional, Dict, Any
from fastapi.middleware.cors import CORSMiddleware
import uvicorn
from dotenv import load_dotenv
import yaml
from deepagents.backends.utils import validate_path

# LangChain imports
from langchain_core.messages import BaseMessage, HumanMessage, messages_from_dict, messages_to_dict

from backend.graph.factory import create_miniclaw_agent
from backend.subagent_system import (
    SubagentConfig,
    get_subagent_config,
    get_subagent_events,
    get_subagent_messages,
    get_subagent_task,
    get_subagent_tool_options,
    list_active_subagent_runs,
    list_subagent_configs,
    list_subagent_tasks,
    save_subagent_config,
    delete_subagent_config,
)

# Load environment variables from backend/.env
ENV_FILE = Path(__file__).resolve().parent / ".env"
load_dotenv(ENV_FILE)
PROJECT_ROOT = Path(__file__).resolve().parent.parent
SKILLS_DIR = PROJECT_ROOT / "backend" / "skills"
SUBAGENTS_DIR = PROJECT_ROOT / "backend" / "subagents"
WORKSPACE_DIR = PROJECT_ROOT / "backend" / "workspace"
MEMORY_DIR = PROJECT_ROOT / "backend" / "memory"

# Allowed root prefixes for the /api/files endpoints (posix-style, absolute)
_FILES_ALLOWED_PREFIXES = [
    PROJECT_ROOT.resolve().as_posix(),
]


def _resolve_safe_file_path(raw_path: str) -> Path:
    """Resolve a user-supplied path and ensure it stays inside PROJECT_ROOT."""
    # Normalise to absolute, resolve symlinks
    resolved = Path(raw_path).resolve()
    resolved_posix = resolved.as_posix()

    # deepagents validate_path catches .., ~, and enforces allowed_prefixes
    try:
        validate_path(resolved_posix, allowed_prefixes=_FILES_ALLOWED_PREFIXES)
    except ValueError as exc:
        raise HTTPException(status_code=403, detail=f"Path rejected: {exc}") from exc

    return resolved

app = FastAPI(title="Mini-OpenClaw Backend", version="1.0.0")

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize Agent
agent = create_miniclaw_agent()
agent_signature: Optional[tuple[int, int]] = None

# Models
class ChatRequest(BaseModel):
    message: str
    session_id: str = "main_session"
    stream: bool = True

class FileRequest(BaseModel):
    path: str
    content: Optional[str] = None

class SessionCreateRequest(BaseModel):
    session_id: Optional[str] = None

class SkillImportFile(BaseModel):
    path: str
    content_base64: str

class SkillImportRequest(BaseModel):
    files: List[SkillImportFile]

# Helper Functions for Session Management
SESSION_DIR = "backend/sessions"

def compute_agent_signature() -> tuple[int, int]:
    directories = [SKILLS_DIR, SUBAGENTS_DIR, WORKSPACE_DIR, MEMORY_DIR]
    file_count = 0
    latest_mtime = 0

    for directory in directories:
        if not directory.exists():
            continue
        for path in directory.rglob("*"):
            if path.is_file():
                file_count += 1
                latest_mtime = max(latest_mtime, path.stat().st_mtime_ns)

    return (file_count, latest_mtime)

def get_agent():
    global agent, agent_signature
    current_signature = compute_agent_signature()
    if agent_signature != current_signature:
        agent = create_miniclaw_agent()
        agent_signature = current_signature
    return agent

def sanitize_session_id(session_id: str) -> str:
    safe_id = "".join([c for c in session_id if c.isalnum() or c in ("-", "_")])
    return safe_id or "default"

def get_session_path(session_id: str) -> str:
    safe_id = sanitize_session_id(session_id)
    return os.path.join(SESSION_DIR, f"{safe_id}.json")

def load_session_messages(session_id: str) -> List[BaseMessage]:
    path = get_session_path(session_id)
    if not os.path.exists(path):
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return messages_from_dict(data)
    except Exception as e:
        print(f"Error loading session {session_id}: {e}")
        return []

def save_session_messages(session_id: str, messages: List[BaseMessage]):
    path = get_session_path(session_id)
    try:
        os.makedirs(SESSION_DIR, exist_ok=True)
        data = messages_to_dict(messages)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
    except Exception as e:
        print(f"Error saving session {session_id}: {e}")

def serialize_session_message(message: BaseMessage) -> Dict[str, Any]:
    return {
        "role": message.type,
        "content": message.content,
        "tool_calls": getattr(message, "tool_calls", None),
        "id": getattr(message, "id", None),
    }

def build_session_summary(session_filename: str) -> Dict[str, Any]:
    session_id = os.path.splitext(session_filename)[0]
    path = get_session_path(session_id)
    messages = load_session_messages(session_id)
    latest_content = ""
    for message in reversed(messages):
        content = message.content
        if isinstance(content, str) and content.strip():
            latest_content = content.strip().replace("\n", " ")[:120]
            break

    return {
        "id": session_id,
        "message_count": len(messages),
        "updated_at": os.path.getmtime(path),
        "preview": latest_content,
    }

def read_skill_frontmatter(skill_file: Path) -> Dict[str, str]:
    content = skill_file.read_text(encoding="utf-8")
    if not content.startswith("---"):
        return {}

    parts = content.split("---", 2)
    if len(parts) < 3:
        return {}

    frontmatter = yaml.safe_load(parts[1]) or {}
    return {
        "name": frontmatter.get("name", skill_file.parent.name),
        "description": frontmatter.get("description", ""),
    }

def build_skill_summary(skill_dir: Path) -> Dict[str, Any]:
    skill_file = skill_dir / "SKILL.md"
    frontmatter = read_skill_frontmatter(skill_file) if skill_file.exists() else {}
    files = [
        str(path.relative_to(PROJECT_ROOT)).replace("\\", "/")
        for path in skill_dir.rglob("*")
        if path.is_file()
    ]
    files.sort()

    return {
        "id": skill_dir.name,
        "name": frontmatter.get("name", skill_dir.name),
        "description": frontmatter.get("description", ""),
        "entry_file": str(skill_file.relative_to(PROJECT_ROOT)).replace("\\", "/") if skill_file.exists() else "",
        "files": files,
    }

def list_skills() -> List[Dict[str, Any]]:
    if not SKILLS_DIR.exists():
        return []

    skills = [
        build_skill_summary(path)
        for path in SKILLS_DIR.iterdir()
        if path.is_dir()
    ]
    skills.sort(key=lambda item: item["id"])
    return skills


def build_subagent_summary(config: SubagentConfig) -> Dict[str, Any]:
    tasks = list_subagent_tasks(subagent_id=config.id, limit=5)
    latest_task = tasks[0].model_dump() if tasks else None
    return {
        "id": config.id,
        "name": config.name or config.id,
        "label": config.label or config.id,
        "description": config.description,
        "system_prompt": config.system_prompt,
        "model": config.model,
        "tools": config.tools,
        "skills": config.skills,
        "enabled": config.enabled,
        "output_contract": config.output_contract,
        "notes": config.notes,
        "interrupt_on": config.interrupt_on,
        "task_count": len(list_subagent_tasks(subagent_id=config.id, limit=200)),
        "latest_task": latest_task,
    }


def list_subagents() -> List[Dict[str, Any]]:
    configs = list_subagent_configs()
    subagents = [build_subagent_summary(config) for config in configs]
    subagents.sort(key=lambda item: item["id"])
    return subagents

def resolve_skill_upload_target(relative_path: str) -> Path:
    normalized = relative_path.replace("\\", "/").strip("/")
    parts = [part for part in normalized.split("/") if part not in ("", ".")]
    if len(parts) < 2 or any(part == ".." for part in parts):
        raise HTTPException(status_code=400, detail=f"Invalid skill path: {relative_path}")

    target = (SKILLS_DIR / Path(*parts)).resolve()
    if SKILLS_DIR.resolve() not in target.parents and target != SKILLS_DIR.resolve():
        raise HTTPException(status_code=400, detail=f"Invalid skill path: {relative_path}")

    return target

# Routes
@app.get("/")
async def root():
    return {"message": "Mini-OpenClaw Backend is running"}

@app.post("/api/chat")
async def chat(request: ChatRequest):
    current_agent = get_agent()
    session_id = request.session_id
    user_input = request.message
    
    # 1. Load history
    history = load_session_messages(session_id)
    
    # 2. Add user message
    history.append(HumanMessage(content=user_input))
    
    # 3. Prepare streaming response
    async def event_generator():
        final_messages = []
        try:
            # Using astream_events to get granular updates
            # We need to filter events to send relevant info to client
            # The agent returns a state with 'messages' key.
            # But astream_events yields events from nodes.
            
            # Since create_agent returns a CompiledGraph, we can use astream_events
            # But simpler for now might be to just iterate over the output chunks if stream_mode="updates"
            
            # Let's try to stream token-by-token for the final answer if possible
            # Or at least stream the intermediate steps (tool calls)
            
            # For simplicity in this implementation, we will use astream which yields state updates
            # and we try to extract the last message delta.
            
            # Actually, standard LangGraph streaming is a bit complex for simple SSE.
            # We will stream the raw events and let the frontend parse or just stream the final text.
            
            # Let's use a simplified approach:
            # We invoke the agent and get the full response, but that defeats the purpose of streaming.
            # We MUST stream.
            
            # We will use .stream(..., stream_mode="updates")
            # This yields dicts with node names and their outputs (which are state updates)
            
            inputs = {"messages": history}
            agent_config = {"recursion_limit": 300}

            # We need to accumulate the full history to save it later
            current_history = history.copy()

            async for chunk in current_agent.astream(inputs, agent_config, stream_mode="updates"):
                for node_name, node_output in chunk.items():
                    # node_output is a dict usually containing 'messages'
                    if 'messages' in node_output:
                        new_messages = node_output['messages']
                        if not isinstance(new_messages, list):
                            new_messages = [new_messages]
                        
                        for msg in new_messages:
                            # Append to our local history tracker
                            current_history.append(msg)
                            
                            # Send to client
                            # We format it as SSE data
                            event_data = {
                                "type": "message",
                                "role": msg.type,
                                "content": msg.content,
                                # Include tool calls if present
                                "tool_calls": getattr(msg, 'tool_calls', None),
                                "id": getattr(msg, 'id', None)
                            }
                            yield f"data: {json.dumps(event_data)}\n\n"
                            
            # Save the updated history
            save_session_messages(session_id, current_history)
            
            yield "data: [DONE]\n\n"
            
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")

@app.get("/api/skills")
async def get_skills():
    return list_skills()


@app.get("/api/subagents/meta")
async def get_subagent_meta():
    return {
        "available_tools": get_subagent_tool_options(),
    }


@app.get("/api/subagents")
async def get_subagents():
    return list_subagents()


@app.get("/api/subagents/{subagent_id}")
async def get_subagent(subagent_id: str):
    try:
        config = get_subagent_config(subagent_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return build_subagent_summary(config)


@app.post("/api/subagents")
async def create_subagent(config: SubagentConfig):
    try:
        saved = save_subagent_config(config)
        get_agent()
        return build_subagent_summary(saved)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/subagents/{subagent_id}")
async def update_subagent(subagent_id: str, config: SubagentConfig):
    try:
        saved = save_subagent_config(config, previous_id=subagent_id)
        get_agent()
        return build_subagent_summary(saved)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/subagents/{subagent_id}")
async def remove_subagent(subagent_id: str):
    try:
        delete_subagent_config(subagent_id)
        get_agent()
        return {"message": "Subagent deleted", "id": subagent_id}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/subagent-tasks")
async def get_subagent_tasks(subagent_id: Optional[str] = None, limit: int = 50):
    tasks = list_subagent_tasks(subagent_id=subagent_id, limit=limit)
    return [task.model_dump() for task in tasks]


@app.get("/api/subagent-tasks/{task_id}")
async def get_subagent_task_detail(task_id: str):
    try:
        task = get_subagent_task(task_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return task.model_dump()


@app.get("/api/subagent-tasks/{task_id}/messages")
async def get_subagent_task_messages(task_id: str):
    try:
        messages = get_subagent_messages(task_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"task_id": task_id, "messages": messages}


@app.get("/api/subagent-tasks/{task_id}/events")
async def get_subagent_task_events(task_id: str, after_seq: int = 0, limit: int = 200):
    try:
        events = get_subagent_events(task_id, after_seq=after_seq, limit=limit)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"task_id": task_id, "events": events, "after_seq": after_seq, "limit": limit}


@app.get("/api/subagent-runs/active")
async def get_active_subagent_runs():
    return list_active_subagent_runs()

@app.post("/api/skills/import")
async def import_skills(request: SkillImportRequest):
    if not request.files:
        raise HTTPException(status_code=400, detail="No skill files provided")

    saved_paths: List[str] = []

    for file in request.files:
        target = resolve_skill_upload_target(file.path)
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            target.write_bytes(base64.b64decode(file.content_base64))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Failed to decode {file.path}: {exc}") from exc
        saved_paths.append(str(target.relative_to(PROJECT_ROOT)).replace("\\", "/"))

    get_agent()
    return {"message": "Skill files imported", "saved_paths": saved_paths}

@app.get("/api/sessions/{session_id}")
async def get_session_messages(session_id: str):
    messages = load_session_messages(session_id)
    return {
        "session_id": sanitize_session_id(session_id),
        "messages": [serialize_session_message(message) for message in messages],
    }

@app.post("/api/sessions")
async def create_session(request: SessionCreateRequest):
    session_id = sanitize_session_id(
        request.session_id or f"session_{time.time_ns()}"
    )
    path = get_session_path(session_id)
    os.makedirs(SESSION_DIR, exist_ok=True)
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            json.dump([], f, indent=2, ensure_ascii=False)
    return {"session_id": session_id}

@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str):
    safe_session_id = sanitize_session_id(session_id)
    path = get_session_path(safe_session_id)
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Session not found")
    os.remove(path)
    return {"message": "Session deleted", "session_id": safe_session_id}

@app.get("/api/files")
async def get_file(path: str):
    safe_path = _resolve_safe_file_path(path)

    if not safe_path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    if not safe_path.is_file():
        raise HTTPException(status_code=400, detail="Path is not a file")

    try:
        content = safe_path.read_text(encoding="utf-8")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    return {"content": content}

@app.post("/api/files")
async def save_file(request: FileRequest):
    if request.content is None:
        raise HTTPException(status_code=400, detail="Content is required")

    safe_path = _resolve_safe_file_path(request.path)

    try:
        safe_path.parent.mkdir(parents=True, exist_ok=True)
        safe_path.write_text(request.content, encoding="utf-8")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    return {"message": "File saved successfully"}

@app.get("/api/sessions")
async def get_sessions():
    sessions_dir = "backend/sessions"
    if not os.path.exists(sessions_dir):
        return []
    files = [f for f in os.listdir(sessions_dir) if f.endswith(".json")]
    sessions = [build_session_summary(filename) for filename in files]
    sessions.sort(key=lambda item: item["updated_at"], reverse=True)
    return sessions

if __name__ == "__main__":
    uvicorn.run("backend.app:app", host="0.0.0.0", port=8002, reload=True)
