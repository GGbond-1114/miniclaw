"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatInterface } from "@/components/chat/ChatInterface";
import { CodeEditor } from "@/components/editor/CodeEditor";
import {
  ActiveSubagentRun,
  createSession,
  createSubagent,
  deleteSession,
  deleteSubagent,
  fetchActiveSubagentRuns,
  fetchSessions,
  fetchSkills,
  fetchSubagent,
  fetchSubagentMeta,
  fetchSubagentTaskEvents,
  fetchSubagentTaskMessages,
  fetchSubagentTask,
  fetchSubagentTasks,
  fetchSubagents,
  importSkillFolder,
  readFile,
  saveFile,
  updateSubagent,
  SessionSummary,
  SkillSummary,
  SubagentSummary,
  SubagentEventRecord,
  SubagentTaskDetail,
  SubagentTaskSummary,
  SubagentMessageRecord,
  ToolOption,
} from "@/lib/api";
import { FolderUp, Plus, RefreshCw, Save, Trash2, Wrench } from "lucide-react";

const DEFAULT_FILE = "backend/memory/MEMORY.md";
const DEFAULT_SESSION = "main_session";
const RIGHT_PANEL_WIDTH = 560;
const MIN_PANEL_HEIGHT = 140;

type InspectorMode = "file" | "subagent" | "task";
type TaskInspectorTab = "overview" | "messages" | "events" | "active";
type EditableSubagent = Omit<SubagentSummary, "task_count" | "latest_task">;

function formatRelativeTime(timestamp: number) {
  const deltaMs = Date.now() - timestamp * 1000;
  const minutes = Math.max(1, Math.floor(deltaMs / 60000));

  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatIsoTime(value?: string | null) {
  if (!value) return "Pending";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function createSessionId(seed?: string) {
  if (seed && seed.trim()) {
    return seed.trim().replace(/\s+/g, "_");
  }

  const now = new Date();
  const parts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ];

  return `session_${parts.join("")}`;
}

function createSubagentId(seed?: string) {
  const base =
    seed?.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") ||
    `subagent-${Date.now()}`;
  return base || `subagent-${Date.now()}`;
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

function getEditorLanguage(path: string) {
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".yaml") || path.endsWith(".yml")) return "yaml";
  if (path.endsWith(".py")) return "python";
  return "markdown";
}

function toEditableSubagent(summary: SubagentSummary): EditableSubagent {
  const { task_count, latest_task, ...editable } = summary;
  return editable;
}

function createDefaultSubagentConfig(seed?: string): EditableSubagent {
  const id = createSubagentId(seed);
  return {
    id,
    name: id,
    label: seed?.trim() || id.replace(/-/g, " "),
    description: "Describe when the main agent should delegate work to this subagent.",
    system_prompt:
      "You are a focused subagent. Save important outputs into the workspace outputs/ folder and finish with a short receipt.",
    model: "",
    tools: ["read_file", "write_file", "list_directory"],
    skills: [],
    enabled: true,
    output_contract: "Write a concise summary to outputs/summary.md and the longer report to outputs/report.md when needed.",
    notes: "",
    interrupt_on: {},
  };
}

function buildWorkspaceFilePath(task: SubagentTaskDetail, relativePath: string) {
  return `${task.workspace_dir}/${relativePath}`;
}

function roleBadgeClass(role: string) {
  if (role === "assistant") return "bg-emerald-500/10 text-emerald-700";
  if (role === "user") return "bg-sky-500/10 text-sky-700";
  if (role === "system") return "bg-amber-500/10 text-amber-700";
  if (role === "tool") return "bg-violet-500/10 text-violet-700";
  return "bg-muted text-muted-foreground";
}

function summarizeEvent(event: SubagentEventRecord) {
  const keys = Object.keys(event).filter((key) => !["seq", "type", "ts"].includes(key));
  if (keys.length === 0) return "No extra payload";
  return keys
    .slice(0, 4)
    .map((key) => `${key}: ${typeof event[key] === "object" ? JSON.stringify(event[key]) : String(event[key])}`)
    .join(" · ");
}

export default function Home() {
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const skillUploadInputRef = useRef<HTMLInputElement>(null);

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [subagents, setSubagents] = useState<SubagentSummary[]>([]);
  const [toolOptions, setToolOptions] = useState<ToolOption[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState(DEFAULT_SESSION);
  const [newSessionName, setNewSessionName] = useState("");
  const [newSubagentName, setNewSubagentName] = useState("");
  const [sessionPanelHeight, setSessionPanelHeight] = useState(300);
  const [isDragging, setIsDragging] = useState(false);
  const [isSessionPanelCollapsed, setIsSessionPanelCollapsed] = useState(false);
  const [isInspectorCollapsed, setIsInspectorCollapsed] = useState(false);

  const [inspectorMode, setInspectorMode] = useState<InspectorMode>("file");
  const [activeFile, setActiveFile] = useState<string>(DEFAULT_FILE);
  const [fileContent, setFileContent] = useState("");
  const [savedFileContent, setSavedFileContent] = useState("");
  const [isSavingFile, setIsSavingFile] = useState(false);

  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);
  const [subagentDraft, setSubagentDraft] = useState<EditableSubagent | null>(null);
  const [savedSubagentDraft, setSavedSubagentDraft] = useState<EditableSubagent | null>(null);
  const [isSavingSubagent, setIsSavingSubagent] = useState(false);
  const [subagentTasks, setSubagentTasks] = useState<SubagentTaskSummary[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<SubagentTaskDetail | null>(null);
  const [taskMessages, setTaskMessages] = useState<SubagentMessageRecord[]>([]);
  const [taskEvents, setTaskEvents] = useState<SubagentEventRecord[]>([]);
  const [activeRuns, setActiveRuns] = useState<ActiveSubagentRun[]>([]);
  const [taskInspectorTab, setTaskInspectorTab] = useState<TaskInspectorTab>("overview");

  const [isUploadingSkillFolder, setIsUploadingSkillFolder] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [skillError, setSkillError] = useState("");
  const [subagentError, setSubagentError] = useState("");

  const hasUnsavedFileChanges = fileContent !== savedFileContent;
  const hasUnsavedSubagentChanges =
    JSON.stringify(subagentDraft) !== JSON.stringify(savedSubagentDraft);

  const activeSkill = useMemo(
    () => skills.find((skill) => skill.files.includes(activeFile) || skill.entry_file === activeFile),
    [activeFile, skills]
  );
  const editorLanguage = useMemo(() => getEditorLanguage(activeFile), [activeFile]);
  const selectedTaskActiveRun = useMemo(
    () =>
      activeRuns.find(
        (run) => run.task_id === selectedTask?.task_id || (!!selectedTask?.run_id && run.run_id === selectedTask.run_id)
      ) ?? null,
    [activeRuns, selectedTask]
  );
  const visibleActiveRuns = useMemo(() => {
    if (!selectedSubagentId) return activeRuns;
    return activeRuns.filter(
      (run) =>
        run.subagent_id === selectedSubagentId ||
        run.task_id === selectedTask?.task_id ||
        (!!selectedTask?.run_id && run.run_id === selectedTask.run_id)
    );
  }, [activeRuns, selectedSubagentId, selectedTask]);

  const loadFile = useCallback(async (path: string) => {
    const data = await readFile(path);
    setFileContent(data.content);
    setSavedFileContent(data.content);
  }, []);

  const openFile = useCallback(
    (path: string) => {
      setInspectorMode("file");
      setActiveFile(path);
      setIsInspectorCollapsed(false);
    },
    []
  );

  const refreshSessions = useCallback(async () => {
    try {
      setSessionError("");
      const data: SessionSummary[] = await fetchSessions();
      setSessions(data);

      if (data.length === 0) {
        const created = await createSession(DEFAULT_SESSION);
        const bootstrapData: SessionSummary[] = await fetchSessions();
        setSessions(bootstrapData);
        setSelectedSessionId(created.session_id);
        return;
      }

      if (!data.some((session) => session.id === selectedSessionId)) {
        setSelectedSessionId(data[0].id);
      }
    } catch (error) {
      console.error(error);
      setSessionError("Session panel failed to load.");
    }
  }, [selectedSessionId]);

  const refreshSkills = useCallback(async () => {
    try {
      setSkillError("");
      const data: SkillSummary[] = await fetchSkills();
      setSkills(data);
    } catch (error) {
      console.error(error);
      setSkillError("Skill list failed to load.");
    }
  }, []);

  const refreshSubagents = useCallback(async () => {
    try {
      setSubagentError("");
      const [meta, data] = await Promise.all([fetchSubagentMeta(), fetchSubagents()]);
      setToolOptions(meta.available_tools);
      setSubagents(data);

      if (!selectedSubagentId && data.length > 0) {
        setSelectedSubagentId(data[0].id);
      } else if (selectedSubagentId && !data.some((item) => item.id === selectedSubagentId)) {
        setSelectedSubagentId(data[0]?.id ?? null);
      }
    } catch (error) {
      console.error(error);
      setSubagentError("Subagent panel failed to load.");
    }
  }, [selectedSubagentId]);

  const refreshSubagentTasks = useCallback(async (subagentId: string | null) => {
    if (!subagentId) {
      setSubagentTasks([]);
      return;
    }
    try {
      const data = await fetchSubagentTasks(subagentId);
      setSubagentTasks(data);
    } catch (error) {
      console.error(error);
      setSubagentError("Could not load subagent tasks.");
    }
  }, []);

  const refreshActiveRuns = useCallback(async () => {
    try {
      const data = await fetchActiveSubagentRuns();
      setActiveRuns(data);
    } catch (error) {
      console.error(error);
      setSubagentError("Could not load active subagent runs.");
    }
  }, []);

  const refreshTaskWorkspace = useCallback(async (taskId: string | null) => {
    if (!taskId) {
      setSelectedTask(null);
      setTaskMessages([]);
      setTaskEvents([]);
      return;
    }

    try {
      const [task, messages, events] = await Promise.all([
        fetchSubagentTask(taskId),
        fetchSubagentTaskMessages(taskId),
        fetchSubagentTaskEvents(taskId, { limit: 500 }),
      ]);
      setSelectedTask(task);
      setTaskMessages(messages.messages);
      setTaskEvents(events.events);
    } catch (error) {
      console.error(error);
      setSubagentError("Could not load task detail.");
    }
  }, []);

  useEffect(() => {
    if (inspectorMode === "file") {
      loadFile(activeFile).catch(console.error);
    }
  }, [activeFile, inspectorMode, loadFile]);

  useEffect(() => {
    refreshSessions().catch(console.error);
    refreshSkills().catch(console.error);
    refreshSubagents().catch(console.error);
    refreshActiveRuns().catch(console.error);
  }, [refreshSessions, refreshSkills, refreshSubagents, refreshActiveRuns]);

  useEffect(() => {
    if (!selectedSubagentId) {
      setSubagentDraft(null);
      setSavedSubagentDraft(null);
      setSubagentTasks([]);
      return;
    }

    fetchSubagent(selectedSubagentId)
      .then((data) => {
        const editable = toEditableSubagent(data);
        setSubagentDraft(editable);
        setSavedSubagentDraft(editable);
      })
      .catch((error) => {
        console.error(error);
        setSubagentError("Could not load subagent detail.");
      });

    refreshSubagentTasks(selectedSubagentId).catch(console.error);
  }, [refreshSubagentTasks, selectedSubagentId]);

  useEffect(() => {
    refreshTaskWorkspace(selectedTaskId).catch(console.error);
  }, [refreshTaskWorkspace, selectedTaskId]);

  useEffect(() => {
    const handleFocus = () => {
      refreshSkills().catch(console.error);
      refreshSubagents().catch(console.error);
      refreshActiveRuns().catch(console.error);
      if (selectedSubagentId) {
        refreshSubagentTasks(selectedSubagentId).catch(console.error);
      }
      if (selectedTaskId) {
        refreshTaskWorkspace(selectedTaskId).catch(console.error);
      }
    };

    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [refreshActiveRuns, refreshSkills, refreshSubagentTasks, refreshSubagents, refreshTaskWorkspace, selectedSubagentId, selectedTaskId]);

  useEffect(() => {
    if (!selectedSubagentId && !selectedTaskId && activeRuns.length === 0) return;

    const timer = window.setInterval(() => {
      refreshActiveRuns().catch(console.error);
      if (selectedSubagentId) {
        refreshSubagentTasks(selectedSubagentId).catch(console.error);
      }
      if (selectedTaskId) {
        refreshTaskWorkspace(selectedTaskId).catch(console.error);
      }
    }, 4000);

    return () => window.clearInterval(timer);
  }, [activeRuns.length, refreshActiveRuns, refreshSubagentTasks, refreshTaskWorkspace, selectedSubagentId, selectedTaskId]);

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (event: MouseEvent) => {
      if (!rightPanelRef.current) return;

      const bounds = rightPanelRef.current.getBoundingClientRect();
      const nextHeight = event.clientY - bounds.top;
      const maxHeight = bounds.height - MIN_PANEL_HEIGHT;
      setSessionPanelHeight(Math.min(Math.max(nextHeight, MIN_PANEL_HEIGHT), maxHeight));
    };

    const handleMouseUp = () => setIsDragging(false);

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging]);

  const handleCreateSession = async () => {
    const sessionId = createSessionId(newSessionName);
    try {
      setSessionError("");
      const created = await createSession(sessionId);
      setNewSessionName("");
      await refreshSessions();
      setSelectedSessionId(created.session_id);
      setIsSessionPanelCollapsed(false);
    } catch (error) {
      console.error(error);
      setSessionError("Could not create session.");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      setSessionError("");
      await deleteSession(sessionId);
      const remainingSessions = sessions.filter((session) => session.id !== sessionId);
      await refreshSessions();

      if (selectedSessionId === sessionId) {
        if (remainingSessions.length > 0) {
          setSelectedSessionId(remainingSessions[0].id);
        } else {
          const created = await createSession(DEFAULT_SESSION);
          await refreshSessions();
          setSelectedSessionId(created.session_id);
        }
      }
    } catch (error) {
      console.error(error);
      setSessionError("Could not delete session.");
    }
  };

  const handleSaveFile = async () => {
    try {
      setIsSavingFile(true);
      await saveFile(activeFile, fileContent);
      setSavedFileContent(fileContent);
    } catch (error) {
      console.error(error);
    } finally {
      setIsSavingFile(false);
    }
  };

  const handleUploadSkillFolder = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    try {
      setIsUploadingSkillFolder(true);
      setSkillError("");

      const payload = await Promise.all(
        Array.from(fileList).map(async (file) => {
          const relativePath =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;

          return {
            path: relativePath,
            content_base64: arrayBufferToBase64(await file.arrayBuffer()),
          };
        })
      );

      await importSkillFolder(payload);
      await refreshSkills();

      const firstRelativePath =
        ((fileList[0] as File & { webkitRelativePath?: string }).webkitRelativePath || "").replace(/\\/g, "/");
      const rootFolder = firstRelativePath.split("/")[0];
      if (rootFolder) {
        openFile(`backend/skills/${rootFolder}/SKILL.md`);
      }
    } catch (error) {
      console.error(error);
      setSkillError("Skill folder upload failed.");
    } finally {
      setIsUploadingSkillFolder(false);
      if (event.target) {
        event.target.value = "";
      }
    }
  };

  const handleCreateSubagent = async () => {
    try {
      const draft = createDefaultSubagentConfig(newSubagentName);
      const created = await createSubagent(draft);
      setNewSubagentName("");
      await refreshSubagents();
      setSelectedSubagentId(created.id);
      setInspectorMode("subagent");
      setIsInspectorCollapsed(false);
    } catch (error) {
      console.error(error);
      setSubagentError("Could not create subagent.");
    }
  };

  const handleSaveSubagent = async () => {
    if (!subagentDraft || !selectedSubagentId) return;
    try {
      setIsSavingSubagent(true);
      setSubagentError("");
      const saved = await updateSubagent(selectedSubagentId, subagentDraft);
      await refreshSubagents();
      setSelectedSubagentId(saved.id);
      const editable = toEditableSubagent(saved);
      setSubagentDraft(editable);
      setSavedSubagentDraft(editable);
    } catch (error) {
      console.error(error);
      setSubagentError("Could not save subagent.");
    } finally {
      setIsSavingSubagent(false);
    }
  };

  const handleDeleteSubagent = async () => {
    if (!selectedSubagentId) return;
    try {
      setSubagentError("");
      await deleteSubagent(selectedSubagentId);
      const nextId = subagents.find((item) => item.id !== selectedSubagentId)?.id ?? null;
      await refreshSubagents();
      setSelectedSubagentId(nextId);
      if (!nextId) {
        setInspectorMode("file");
        openFile(DEFAULT_FILE);
      }
    } catch (error) {
      console.error(error);
      setSubagentError("Could not delete subagent.");
    }
  };

  const handleSelectSubagent = (subagentId: string) => {
    setSelectedSubagentId(subagentId);
    setSelectedTaskId(null);
    setInspectorMode("subagent");
    setIsInspectorCollapsed(false);
  };

  const handleSelectTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    setTaskInspectorTab("overview");
    setInspectorMode("task");
    setIsInspectorCollapsed(false);
  };

  const sessionPanelStyle = useMemo(() => {
    if (isSessionPanelCollapsed) return { height: "56px" };
    if (isInspectorCollapsed) return { flex: 1 };
    return { height: `${sessionPanelHeight}px` };
  }, [isInspectorCollapsed, isSessionPanelCollapsed, sessionPanelHeight]);

  const inspectorPanelStyle = useMemo(() => {
    if (isInspectorCollapsed) return { height: "56px" };
    if (isSessionPanelCollapsed) return { flex: 1 };
    return { flex: 1 };
  }, [isInspectorCollapsed, isSessionPanelCollapsed]);

  return (
    <main className="flex h-screen w-full overflow-hidden bg-background text-foreground">
      <aside className="flex w-72 flex-col gap-4 border-r bg-muted/20 p-4">
        <h1 className="text-xl font-bold">Mini-OpenClaw</h1>

        <div className="min-h-0 space-y-4 overflow-y-auto">
          <section>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Memory</h2>
            <button
              onClick={() => openFile("backend/memory/MEMORY.md")}
              className={`mt-2 block w-full rounded px-2 py-1 text-left text-sm ${
                inspectorMode === "file" && activeFile === "backend/memory/MEMORY.md"
                  ? "bg-accent"
                  : "hover:bg-muted"
              }`}
            >
              MEMORY.md
            </button>
          </section>

          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Skills</h2>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => refreshSkills().catch(console.error)}
                  className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                  type="button"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => skillUploadInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                  type="button"
                >
                  <FolderUp className="h-3.5 w-3.5" />
                  {isUploadingSkillFolder ? "Uploading" : "Upload"}
                </button>
              </div>
            </div>

            <input
              ref={skillUploadInputRef}
              type="file"
              multiple
              onChange={handleUploadSkillFolder}
              className="hidden"
              {...({ webkitdirectory: "", directory: "" } as any)}
            />

            <div className="mt-2 space-y-2">
              {skills.map((skill) => (
                <button
                  key={skill.id}
                  onClick={() => openFile(skill.entry_file || `backend/skills/${skill.id}/SKILL.md`)}
                  className={`block w-full rounded-md border px-3 py-2 text-left ${
                    inspectorMode === "file" &&
                    activeFile === (skill.entry_file || `backend/skills/${skill.id}/SKILL.md`)
                      ? "border-primary/30 bg-primary/5"
                      : "border-transparent bg-transparent hover:bg-muted"
                  }`}
                  type="button"
                >
                  <div className="truncate text-sm font-medium text-foreground">{skill.id}</div>
                  <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                    {skill.description || skill.name}
                  </div>
                </button>
              ))}
            </div>

            {skillError && <div className="mt-2 text-xs text-destructive">{skillError}</div>}
          </section>

          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Subagents</h2>
              <button
                onClick={() => refreshSubagents().catch(console.error)}
                className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                type="button"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-2 flex gap-2">
              <input
                value={newSubagentName}
                onChange={(event) => setNewSubagentName(event.target.value)}
                placeholder="new subagent"
                className="min-w-0 flex-1 rounded-md border bg-input px-3 py-2 text-sm"
              />
              <button
                onClick={handleCreateSubagent}
                className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                type="button"
              >
                <Plus className="h-4 w-4" />
                New
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {subagents.map((subagent) => (
                <button
                  key={subagent.id}
                  onClick={() => handleSelectSubagent(subagent.id)}
                  className={`block w-full rounded-md border px-3 py-2 text-left ${
                    inspectorMode === "subagent" && selectedSubagentId === subagent.id
                      ? "border-primary/30 bg-primary/5"
                      : "border-transparent bg-transparent hover:bg-muted"
                  }`}
                  type="button"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="truncate text-sm font-medium text-foreground">
                      {subagent.label || subagent.id}
                    </div>
                    <div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                      {subagent.enabled ? "on" : "off"}
                    </div>
                  </div>
                  <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">{subagent.description}</div>
                  <div className="mt-2 flex gap-3 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                    <span>{subagent.tools.length} tools</span>
                    <span>{subagent.task_count} tasks</span>
                  </div>
                </button>
              ))}
            </div>

            {subagentError && <div className="mt-2 text-xs text-destructive">{subagentError}</div>}
          </section>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col border-r">
        <ChatInterface
          sessionId={selectedSessionId}
          onSessionActivity={() => {
            refreshSessions().catch(console.error);
            if (selectedSubagentId) {
              refreshSubagentTasks(selectedSubagentId).catch(console.error);
            }
          }}
        />
      </section>

      <aside
        ref={rightPanelRef}
        className="flex h-full shrink-0 flex-col border-l bg-background"
        style={{ width: RIGHT_PANEL_WIDTH }}
      >
        <section style={sessionPanelStyle} className="flex min-h-[56px] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-3">
            <div>
              <div className="text-[11px] uppercase tracking-[0.24em] text-muted-foreground">Sessions</div>
              <div className="mt-1 text-sm font-semibold">{selectedSessionId}</div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => refreshSessions().catch(console.error)}
                className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                type="button"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setIsSessionPanelCollapsed((value) => !value)}
                className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                type="button"
              >
                {isSessionPanelCollapsed ? "Expand" : "Collapse"}
              </button>
            </div>
          </div>

          {!isSessionPanelCollapsed && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="border-b bg-background px-3 py-3">
                <div className="flex gap-2">
                  <input
                    value={newSessionName}
                    onChange={(event) => setNewSessionName(event.target.value)}
                    placeholder="new_session_name"
                    className="flex-1 rounded-md border bg-input px-3 py-2 text-sm"
                  />
                  <button
                    onClick={handleCreateSession}
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                    type="button"
                  >
                    <Plus className="h-4 w-4" />
                    New
                  </button>
                </div>
                <div className="mt-2 text-xs text-muted-foreground">
                  Create, switch, refresh, or delete sessions here. The chat panel follows the selected session.
                </div>
                {sessionError && <div className="mt-2 text-xs text-destructive">{sessionError}</div>}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                <div className="space-y-2">
                  {sessions.map((session) => (
                    <div
                      key={session.id}
                      className={`rounded-xl border p-3 transition ${
                        selectedSessionId === session.id
                          ? "border-primary/30 bg-primary/5 shadow-sm"
                          : "border-border bg-card hover:border-primary/20 hover:bg-muted/30"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => setSelectedSessionId(session.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-mono text-sm text-foreground">{session.id}</div>
                          <div className="mt-1 flex gap-3 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                            <span>{session.message_count} msgs</span>
                            <span>{formatRelativeTime(session.updated_at)}</span>
                          </div>
                          <div className="mt-2 max-h-10 overflow-hidden text-sm text-muted-foreground">
                            {session.preview || "Empty session. Start the thread from the chat panel."}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteSession(session.id)}
                          className="rounded-md border border-transparent p-2 text-muted-foreground hover:border-destructive/20 hover:bg-destructive/10 hover:text-destructive"
                          aria-label={`Delete ${session.id}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
        {!isSessionPanelCollapsed && !isInspectorCollapsed && (
          <div
            onMouseDown={() => setIsDragging(true)}
            className="group flex h-3 cursor-row-resize items-center justify-center border-y bg-muted/20"
          >
            <div className="h-1 w-16 rounded-full bg-border transition group-hover:bg-primary/40" />
          </div>
        )}

        <section style={inspectorPanelStyle} className="flex min-h-[56px] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-3">
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
                {inspectorMode === "file" ? "File Inspector" : inspectorMode === "subagent" ? "Subagent Manager" : "Task Workspace"}
              </div>
              <div className="mt-1 truncate font-mono text-sm text-foreground">
                {inspectorMode === "file" && activeFile}
                {inspectorMode === "subagent" && (subagentDraft?.id || "No subagent selected")}
                {inspectorMode === "task" && (selectedTask?.task_id || selectedTaskId || "No task selected")}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {inspectorMode === "file" && (
                <>
                  <button
                    onClick={() => loadFile(activeFile).catch(console.error)}
                    className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                    type="button"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={handleSaveFile}
                    disabled={isSavingFile || !hasUnsavedFileChanges}
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs text-primary-foreground disabled:opacity-50"
                    type="button"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {isSavingFile ? "Saving" : "Save"}
                  </button>
                </>
              )}

              {inspectorMode === "subagent" && (
                <>
                  <button
                    onClick={() => selectedSubagentId && refreshSubagentTasks(selectedSubagentId).catch(console.error)}
                    className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                    type="button"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={handleDeleteSubagent}
                    disabled={!selectedSubagentId}
                    className="rounded border border-destructive/20 px-2 py-1 text-xs text-destructive disabled:opacity-50"
                    type="button"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={handleSaveSubagent}
                    disabled={isSavingSubagent || !hasUnsavedSubagentChanges || !subagentDraft}
                    className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs text-primary-foreground disabled:opacity-50"
                    type="button"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {isSavingSubagent ? "Saving" : "Save"}
                  </button>
                </>
              )}

              {inspectorMode === "task" && selectedTask && (
                <>
                  {selectedTask.primary_output && (
                    <button
                      onClick={() => openFile(buildWorkspaceFilePath(selectedTask, selectedTask.primary_output!))}
                      className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs text-primary-foreground"
                      type="button"
                    >
                      Open Primary
                    </button>
                  )}
                  <button
                    onClick={() => {
                      refreshActiveRuns().catch(console.error);
                      if (selectedTaskId) {
                        refreshTaskWorkspace(selectedTaskId).catch(console.error);
                      }
                    }}
                    className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                    type="button"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </>
              )}

              <button
                onClick={() => setIsInspectorCollapsed((value) => !value)}
                className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                type="button"
              >
                {isInspectorCollapsed ? "Expand" : "Collapse"}
              </button>
            </div>
          </div>
          {!isInspectorCollapsed && inspectorMode === "file" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b px-3 py-2 text-xs text-muted-foreground">
                <span>{hasUnsavedFileChanges ? "Unsaved changes" : "Saved"}</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => openFile("backend/memory/MEMORY.md")}
                    className={`rounded px-2 py-1 ${
                      activeFile === "backend/memory/MEMORY.md" ? "bg-accent text-foreground" : "hover:bg-muted"
                    }`}
                    type="button"
                  >
                    MEMORY
                  </button>
                  <button
                    onClick={() => openFile("DEEPAGENTS_SUBAGENT_REPORT.md")}
                    className={`rounded px-2 py-1 ${
                      activeFile === "DEEPAGENTS_SUBAGENT_REPORT.md" ? "bg-accent text-foreground" : "hover:bg-muted"
                    }`}
                    type="button"
                  >
                    REPORTS
                  </button>
                </div>
              </div>
              {activeSkill && activeSkill.files.length > 0 && (
                <div className="flex flex-wrap gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
                  {activeSkill.files.map((filePath) => {
                    const label = filePath.split("/").pop() || filePath;
                    return (
                      <button
                        key={filePath}
                        onClick={() => openFile(filePath)}
                        className={`rounded px-2 py-1 ${
                          activeFile === filePath ? "bg-accent text-foreground" : "hover:bg-muted"
                        }`}
                        type="button"
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="min-h-0 flex-1">
                <CodeEditor value={fileContent} onChange={setFileContent} language={editorLanguage} />
              </div>
            </div>
          )}

          {!isInspectorCollapsed && inspectorMode === "subagent" && subagentDraft && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="space-y-4 p-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="text-sm">
                    <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">ID</div>
                    <input
                      value={subagentDraft.id}
                      onChange={(event) =>
                        setSubagentDraft((current) => current && { ...current, id: event.target.value })
                      }
                      className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                    />
                  </label>

                  <label className="text-sm">
                    <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Label</div>
                    <input
                      value={subagentDraft.label}
                      onChange={(event) =>
                        setSubagentDraft((current) => current && { ...current, label: event.target.value })
                      }
                      className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                    />
                  </label>

                  <label className="text-sm">
                    <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Name</div>
                    <input
                      value={subagentDraft.name}
                      onChange={(event) =>
                        setSubagentDraft((current) => current && { ...current, name: event.target.value })
                      }
                      className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                    />
                  </label>

                  <label className="text-sm">
                    <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Model</div>
                    <input
                      value={subagentDraft.model ?? ""}
                      onChange={(event) =>
                        setSubagentDraft((current) => current && { ...current, model: event.target.value })
                      }
                      placeholder="Leave blank to inherit default model"
                      className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                    />
                  </label>
                </div>

                <label className="text-sm">
                  <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Description</div>
                  <textarea
                    value={subagentDraft.description}
                    onChange={(event) =>
                      setSubagentDraft((current) => current && { ...current, description: event.target.value })
                    }
                    rows={3}
                    className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                  />
                </label>

                <label className="text-sm">
                  <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">System Prompt</div>
                  <textarea
                    value={subagentDraft.system_prompt}
                    onChange={(event) =>
                      setSubagentDraft((current) => current && { ...current, system_prompt: event.target.value })
                    }
                    rows={7}
                    className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                  />
                </label>

                <label className="text-sm">
                  <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Output Contract</div>
                  <textarea
                    value={subagentDraft.output_contract}
                    onChange={(event) =>
                      setSubagentDraft((current) => current && { ...current, output_contract: event.target.value })
                    }
                    rows={3}
                    className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                  />
                </label>

                <label className="flex items-center gap-3 rounded-md border px-3 py-3 text-sm">
                  <input
                    type="checkbox"
                    checked={subagentDraft.enabled}
                    onChange={(event) =>
                      setSubagentDraft((current) => current && { ...current, enabled: event.target.checked })
                    }
                  />
                  <span>Enabled for main-agent delegation</span>
                </label>

                <div className="rounded-xl border p-4">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Wrench className="h-4 w-4" />
                    Tool Access
                  </div>
                  <div className="mt-3 grid gap-2 md:grid-cols-2">
                    {toolOptions.map((tool) => {
                      const checked = subagentDraft.tools.includes(tool.name);
                      return (
                        <label key={tool.name} className="rounded-md border px-3 py-3 text-sm">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => {
                                const nextTools = event.target.checked
                                  ? [...subagentDraft.tools, tool.name]
                                  : subagentDraft.tools.filter((name) => name !== tool.name);
                                setSubagentDraft((current) => current && { ...current, tools: nextTools });
                              }}
                            />
                            <div className="min-w-0">
                              <div className="font-medium">{tool.name}</div>
                              <div className="mt-1 text-xs text-muted-foreground">{tool.description}</div>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border p-4">
                  <div className="text-sm font-medium">Bound Skills</div>
                  <div className="mt-3 grid gap-2">
                    {skills.map((skill) => {
                      const skillPath = skill.entry_file;
                      const checked = subagentDraft.skills.includes(skillPath);
                      return (
                        <label key={skill.id} className="rounded-md border px-3 py-3 text-sm">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => {
                                const nextSkills = event.target.checked
                                  ? [...subagentDraft.skills, skillPath]
                                  : subagentDraft.skills.filter((path) => path !== skillPath);
                                setSubagentDraft((current) => current && { ...current, skills: nextSkills });
                              }}
                            />
                            <div className="min-w-0">
                              <div className="font-medium">{skill.id}</div>
                              <div className="mt-1 text-xs text-muted-foreground">
                                {skill.description || skill.entry_file}
                              </div>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label className="text-sm">
                  <div className="mb-1 text-xs uppercase tracking-[0.18em] text-muted-foreground">Notes</div>
                  <textarea
                    value={subagentDraft.notes}
                    onChange={(event) =>
                      setSubagentDraft((current) => current && { ...current, notes: event.target.value })
                    }
                    rows={3}
                    className="w-full rounded-md border bg-input px-3 py-2 text-sm"
                  />
                </label>

                <div className="rounded-xl border p-4">
                  <div className="text-sm font-medium">Recent Task Workspaces</div>
                  <div className="mt-2 text-xs text-muted-foreground">
                    Delegated tasks automatically get a workspace with task.json, manifest.json, and outputs/.
                  </div>
                  <div className="mt-3 space-y-2">
                    {subagentTasks.length === 0 && (
                      <div className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
                        No task workspace yet. Ask the main agent to delegate work with this subagent.
                      </div>
                    )}
                    {subagentTasks.map((task) => (
                      <button
                        key={task.task_id}
                        onClick={() => handleSelectTask(task.task_id)}
                        className="block w-full rounded-md border px-3 py-3 text-left hover:bg-muted"
                        type="button"
                      >
                        {(() => {
                          const activeRun =
                            activeRuns.find(
                              (run) => run.task_id === task.task_id || (!!task.run_id && run.run_id === task.run_id)
                            ) ?? null;
                          return (
                            <>
                              <div className="flex items-center justify-between gap-3">
                                <div className="truncate font-mono text-sm">{task.task_id}</div>
                                <div className="flex items-center gap-2">
                                  {activeRun && (
                                    <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-[10px] font-medium uppercase tracking-[0.18em] text-emerald-700">
                                      Active
                                    </span>
                                  )}
                                  <div className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                                    {task.status}
                                  </div>
                                </div>
                              </div>
                              <div className="mt-1 text-sm text-muted-foreground">{task.goal}</div>
                              <div className="mt-2 text-xs text-muted-foreground">
                                {task.workspace_dir} {task.primary_output ? `· ${task.primary_output}` : ""}
                              </div>
                              <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                                <span>{task.message_count} msgs</span>
                                <span>{task.event_count} events</span>
                                <span>{activeRun?.current_step || task.current_step || "Idle"}</span>
                              </div>
                            </>
                          );
                        })()}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {!isInspectorCollapsed && inspectorMode === "task" && selectedTask && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="space-y-4 p-4">
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="rounded-xl border p-4">
                    <div className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Status</div>
                    <div className="mt-2 text-lg font-semibold">{selectedTask.status}</div>
                    <div className="mt-2 text-sm text-muted-foreground">
                      Created {formatIsoTime(selectedTask.created_at)}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      Started {formatIsoTime(selectedTask.started_at)}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      Completed {formatIsoTime(selectedTask.completed_at)}
                    </div>
                  </div>

                  <div className="rounded-xl border p-4">
                    <div className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Workspace</div>
                    <div className="mt-2 font-mono text-sm">{selectedTask.workspace_dir}</div>
                    <div className="mt-2 text-sm text-muted-foreground">
                      Primary output: {selectedTask.primary_output || "Not set"}
                    </div>
                    <div className="mt-2 text-sm text-muted-foreground">
                      {selectedTask.next_action_hint || "No hint provided"}
                    </div>
                  </div>

                  <div className="rounded-xl border p-4">
                    <div className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Runtime</div>
                    <div className="mt-2 space-y-2 text-sm text-muted-foreground">
                      <div>Run: {selectedTask.run_id || "N/A"}</div>
                      <div>Session: {selectedTask.session_id}</div>
                      <div>Current step: {selectedTaskActiveRun?.current_step || selectedTask.current_step || "Idle"}</div>
                      <div>Current tool: {selectedTaskActiveRun?.current_tool || selectedTask.current_tool || "None"}</div>
                      <div>Heartbeat: {formatIsoTime(selectedTask.last_heartbeat_at)}</div>
                      <div>
                        {selectedTask.message_count} msgs · {selectedTask.event_count} events · {selectedTask.executor_type}
                      </div>
                      <div>PID: {selectedTask.pid ?? "N/A"}</div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border p-2">
                  <div className="flex flex-wrap gap-2">
                    {(["overview", "messages", "events", "active"] as TaskInspectorTab[]).map((tab) => (
                      <button
                        key={tab}
                        onClick={() => setTaskInspectorTab(tab)}
                        className={`rounded-lg px-3 py-2 text-sm capitalize ${
                          taskInspectorTab === tab
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:bg-muted"
                        }`}
                        type="button"
                      >
                        {tab}
                        {tab === "messages" ? ` (${taskMessages.length})` : ""}
                        {tab === "events" ? ` (${taskEvents.length})` : ""}
                        {tab === "active" ? ` (${visibleActiveRuns.length})` : ""}
                      </button>
                    ))}
                  </div>
                </div>

                {taskInspectorTab === "overview" && (
                  <>
                    <div className="rounded-xl border p-4">
                      <div className="text-sm font-medium">Goal</div>
                      <div className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{selectedTask.goal}</div>
                    </div>

                    <div className="rounded-xl border p-4">
                      <div className="text-sm font-medium">Saved Files</div>
                      <div className="mt-3 space-y-2">
                        {selectedTask.outputs.map((output) => (
                          <div key={output.path} className="rounded-md border px-3 py-3">
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="font-mono text-sm">{output.path}</div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {output.kind} {output.size_bytes ? `· ${output.size_bytes} bytes` : ""}
                                </div>
                              </div>
                              <button
                                onClick={() => openFile(buildWorkspaceFilePath(selectedTask, output.path))}
                                className="rounded border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                                type="button"
                              >
                                Open
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border p-4">
                      <div className="text-sm font-medium">Final Message</div>
                      <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                        {selectedTask.final_message || "No final message saved."}
                      </pre>
                    </div>

                    {selectedTask.errors.length > 0 && (
                      <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4">
                        <div className="text-sm font-medium text-destructive">Errors</div>
                        <pre className="mt-3 overflow-x-auto whitespace-pre-wrap text-xs text-destructive">
                          {selectedTask.errors.join("\n")}
                        </pre>
                      </div>
                    )}
                  </>
                )}

                {taskInspectorTab === "messages" && (
                  <div className="rounded-xl border p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-sm font-medium">Messages</div>
                      <div className="text-xs text-muted-foreground">{taskMessages.length} total</div>
                    </div>
                    <div className="mt-3 space-y-3">
                      {taskMessages.length === 0 && (
                        <div className="rounded-md border border-dashed px-3 py-6 text-sm text-muted-foreground">
                          No messages recorded yet.
                        </div>
                      )}
                      {taskMessages.map((message, index) => (
                        <div key={`${message.id || message.created_at}-${index}`} className="rounded-lg border p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`rounded-full px-2 py-1 text-[11px] font-medium uppercase tracking-[0.18em] ${roleBadgeClass(message.role)}`}>
                              {message.role}
                            </span>
                            <span className="font-mono text-xs text-muted-foreground">{message.id || "no-id"}</span>
                            <span className="text-xs text-muted-foreground">{formatIsoTime(message.created_at)}</span>
                            {message.tool_calls && message.tool_calls.length > 0 && (
                              <span className="rounded-full bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                                {message.tool_calls.length} tool call{message.tool_calls.length > 1 ? "s" : ""}
                              </span>
                            )}
                          </div>
                          <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                            {message.content || "(empty content)"}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {taskInspectorTab === "events" && (
                  <div className="rounded-xl border p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-sm font-medium">Events</div>
                      <div className="text-xs text-muted-foreground">{taskEvents.length} total</div>
                    </div>
                    <div className="mt-3 space-y-3">
                      {taskEvents.length === 0 && (
                        <div className="rounded-md border border-dashed px-3 py-6 text-sm text-muted-foreground">
                          No events recorded yet.
                        </div>
                      )}
                      {taskEvents.map((event) => (
                        <div key={event.seq} className="rounded-lg border p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-primary/10 px-2 py-1 text-[11px] font-medium uppercase tracking-[0.18em] text-primary">
                              #{event.seq}
                            </span>
                            <span className="font-medium">{event.type}</span>
                            <span className="text-xs text-muted-foreground">{formatIsoTime(event.ts)}</span>
                          </div>
                          <div className="mt-2 text-sm text-muted-foreground">{summarizeEvent(event)}</div>
                          <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                            {JSON.stringify(event, null, 2)}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {taskInspectorTab === "active" && (
                  <div className="space-y-4">
                    <div className="rounded-xl border p-4">
                      <div className="text-sm font-medium">Active Runs</div>
                      <div className="mt-2 text-sm text-muted-foreground">
                        Current in-process runs for the selected subagent and task.
                      </div>
                    </div>
                    {visibleActiveRuns.length === 0 && (
                      <div className="rounded-xl border border-dashed px-4 py-8 text-sm text-muted-foreground">
                        No active runs right now.
                      </div>
                    )}
                    {visibleActiveRuns.map((run) => (
                      <div
                        key={`${run.run_id || run.task_id}`}
                        className={`rounded-xl border p-4 ${
                          run.task_id === selectedTask.task_id ? "border-primary/30 bg-primary/5" : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <div className="font-mono text-sm">{run.task_id}</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {run.run_id || "no-run-id"} · {run.subagent_id}
                            </div>
                          </div>
                          <div className="rounded-full bg-emerald-500/10 px-2 py-1 text-[11px] font-medium uppercase tracking-[0.18em] text-emerald-700">
                            {run.status}
                          </div>
                        </div>
                        <div className="mt-3 grid gap-2 text-sm text-muted-foreground md:grid-cols-2">
                          <div>Current step: {run.current_step || "Idle"}</div>
                          <div>Current tool: {run.current_tool || "None"}</div>
                          <div>Heartbeat: {formatIsoTime(run.last_heartbeat_at)}</div>
                          <div>
                            {run.message_count} msgs · {run.event_count} events · {run.executor_type}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex gap-2">
                  {selectedTask.primary_output && (
                    <button
                      onClick={() => openFile(buildWorkspaceFilePath(selectedTask, selectedTask.primary_output!))}
                      className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                      type="button"
                    >
                      Open Primary Output
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setInspectorMode("subagent");
                      setSelectedSubagentId(selectedTask.subagent_id);
                    }}
                    className="rounded border px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
                    type="button"
                  >
                    Back To Subagent
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </aside>
    </main>
  );
}
