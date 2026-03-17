const API_BASE = "http://localhost:8002/api";

export interface SessionSummary {
    id: string;
    message_count: number;
    updated_at: number;
    preview: string;
}

export interface SessionMessage {
    role: string;
    content: string;
    tool_calls?: any[];
    id?: string | null;
}

export interface SkillSummary {
    id: string;
    name: string;
    description: string;
    entry_file: string;
    files: string[];
}

export interface ToolOption {
    name: string;
    display_name: string;
    description: string;
}

export interface SubagentTaskSummary {
    task_id: string;
    session_id: string;
    parent_session_id: string;
    parent_message_id?: string | null;
    run_id?: string | null;
    subagent_id: string;
    subagent_label: string;
    status: string;
    goal: string;
    requested_by: string;
    executor_type: string;
    current_step: string;
    current_tool?: string | null;
    created_at: string;
    started_at?: string | null;
    last_heartbeat_at?: string | null;
    ended_at?: string | null;
    completed_at?: string | null;
    workspace_dir: string;
    primary_output?: string | null;
    next_action_hint?: string;
    event_count: number;
    message_count: number;
    pid?: number | null;
    worker_id?: string | null;
}

export interface TaskOutput {
    path: string;
    kind: string;
    description: string;
    size_bytes?: number | null;
}

export interface SubagentSummary {
    id: string;
    name: string;
    label: string;
    description: string;
    system_prompt: string;
    model?: string | null;
    tools: string[];
    skills: string[];
    enabled: boolean;
    output_contract: string;
    notes: string;
    interrupt_on: Record<string, boolean>;
    task_count: number;
    latest_task?: SubagentTaskSummary | null;
}

export interface SubagentTaskDetail extends SubagentTaskSummary {
    outputs: TaskOutput[];
    errors: string[];
    final_message: string;
}

export interface SubagentMessageRecord {
    id?: string | null;
    role: string;
    content: string;
    created_at: string;
    tool_calls?: any[] | null;
    tool_call_id?: string | null;
    name?: string | null;
    raw_type?: string;
}

export interface SubagentEventRecord {
    seq: number;
    type: string;
    ts?: string;
    [key: string]: any;
}

export interface ActiveSubagentRun {
    task_id: string;
    run_id?: string | null;
    session_id: string;
    subagent_id: string;
    status: string;
    current_step: string;
    current_tool?: string | null;
    last_heartbeat_at?: string | null;
    message_count: number;
    event_count: number;
    executor_type: string;
    pid?: number | null;
}

export async function fetchSessions() {
    const res = await fetch(`${API_BASE}/sessions`);
    if (!res.ok) throw new Error("Failed to load sessions");
    return res.json();
}

export async function fetchSessionMessages(sessionId: string) {
    const res = await fetch(`${API_BASE}/sessions/${encodeURIComponent(sessionId)}`);
    if (!res.ok) throw new Error("Failed to load session messages");
    return res.json();
}

export async function fetchSkills() {
    const res = await fetch(`${API_BASE}/skills`);
    if (!res.ok) throw new Error("Failed to load skills");
    return res.json();
}

export async function fetchSubagentMeta(): Promise<{ available_tools: ToolOption[] }> {
    const res = await fetch(`${API_BASE}/subagents/meta`);
    if (!res.ok) throw new Error("Failed to load subagent metadata");
    return res.json();
}

export async function fetchSubagents(): Promise<SubagentSummary[]> {
    const res = await fetch(`${API_BASE}/subagents`);
    if (!res.ok) throw new Error("Failed to load subagents");
    return res.json();
}

export async function fetchSubagent(subagentId: string): Promise<SubagentSummary> {
    const res = await fetch(`${API_BASE}/subagents/${encodeURIComponent(subagentId)}`);
    if (!res.ok) throw new Error("Failed to load subagent");
    return res.json();
}

export async function createSubagent(config: Omit<SubagentSummary, "task_count" | "latest_task">) {
    const res = await fetch(`${API_BASE}/subagents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
    });
    if (!res.ok) throw new Error("Failed to create subagent");
    return res.json();
}

export async function updateSubagent(subagentId: string, config: Omit<SubagentSummary, "task_count" | "latest_task">) {
    const res = await fetch(`${API_BASE}/subagents/${encodeURIComponent(subagentId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
    });
    if (!res.ok) throw new Error("Failed to update subagent");
    return res.json();
}

export async function deleteSubagent(subagentId: string) {
    const res = await fetch(`${API_BASE}/subagents/${encodeURIComponent(subagentId)}`, {
        method: "DELETE",
    });
    if (!res.ok) throw new Error("Failed to delete subagent");
    return res.json();
}

export async function fetchSubagentTasks(subagentId?: string): Promise<SubagentTaskSummary[]> {
    const query = subagentId ? `?subagent_id=${encodeURIComponent(subagentId)}` : "";
    const res = await fetch(`${API_BASE}/subagent-tasks${query}`);
    if (!res.ok) throw new Error("Failed to load subagent tasks");
    return res.json();
}

export async function fetchSubagentTask(taskId: string): Promise<SubagentTaskDetail> {
    const res = await fetch(`${API_BASE}/subagent-tasks/${encodeURIComponent(taskId)}`);
    if (!res.ok) throw new Error("Failed to load subagent task");
    return res.json();
}

export async function fetchSubagentTaskMessages(taskId: string): Promise<{ task_id: string; messages: SubagentMessageRecord[] }> {
    const res = await fetch(`${API_BASE}/subagent-tasks/${encodeURIComponent(taskId)}/messages`);
    if (!res.ok) throw new Error("Failed to load subagent task messages");
    return res.json();
}

export async function fetchSubagentTaskEvents(
    taskId: string,
    options?: { afterSeq?: number; limit?: number }
): Promise<{ task_id: string; events: SubagentEventRecord[]; after_seq: number; limit: number }> {
    const query = new URLSearchParams();
    if (typeof options?.afterSeq === "number") query.set("after_seq", String(options.afterSeq));
    if (typeof options?.limit === "number") query.set("limit", String(options.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const res = await fetch(`${API_BASE}/subagent-tasks/${encodeURIComponent(taskId)}/events${suffix}`);
    if (!res.ok) throw new Error("Failed to load subagent task events");
    return res.json();
}

export async function fetchActiveSubagentRuns(): Promise<ActiveSubagentRun[]> {
    const res = await fetch(`${API_BASE}/subagent-runs/active`);
    if (!res.ok) throw new Error("Failed to load active subagent runs");
    return res.json();
}

export async function importSkillFolder(files: Array<{ path: string; content_base64: string }>) {
    const res = await fetch(`${API_BASE}/skills/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
    });
    if (!res.ok) throw new Error("Failed to import skill folder");
    return res.json();
}

export async function createSession(sessionId?: string) {
    const res = await fetch(`${API_BASE}/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
    });
    if (!res.ok) throw new Error("Failed to create session");
    return res.json();
}

export async function deleteSession(sessionId: string) {
    const res = await fetch(`${API_BASE}/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
    });
    if (!res.ok) throw new Error("Failed to delete session");
    return res.json();
}

export async function readFile(path: string) {
    const res = await fetch(`${API_BASE}/files?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw new Error("Failed to read file");
    return res.json();
}

export async function saveFile(path: string, content: string) {
    const res = await fetch(`${API_BASE}/files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, content }),
    });
    if (!res.ok) throw new Error("Failed to save file");
    return res.json();
}
