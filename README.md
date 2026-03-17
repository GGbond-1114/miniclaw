# Mini-OpenClaw

A lightweight, local AI Agent system.

## Repository Notes

- Keep `README.md` in version control as the primary project document.
- Root-level Markdown files other than `README.md` are treated as local notes, plans, or reports and are ignored by Git.
- Markdown files under `review_files/` are also local-only and are ignored by Git.
- Markdown files inside the app, such as `backend/memory/` and `backend/skills/`, remain part of the project and can be versioned normally.
- Runtime logs and generated task data are also local-only and are written under `.codex-run/`, `backend/sessions/`, and `backend/storage/subagent_tasks/`.

## Quick Start

On Windows, you can start both services from the project root with one command:

```powershell
.\start.ps1
```

Or double-click / run:

```bat
start.bat
```

To stop both services:

```powershell
.\stop.ps1
```

Or:

```bat
stop.bat
```

The script starts:

- Frontend: http://127.0.0.1:3000
- Backend: http://127.0.0.1:8002

Logs are written to `.codex-run/`.

## Setup

1.  **Backend Setup**:
    ```bash
    cd backend
    python -m venv .venv
    .venv\Scripts\activate
    pip install -r requirements.txt
    # Configure backend/.env
    # Default model is DeepSeek: deepseek-chat
    ```

2.  **Frontend Setup**:
    ```bash
    cd frontend
    npm install
    ```

3.  **Start The Project**:
    ```powershell
    .\start.ps1
    ```

4.  **Manual Start Backend**:
    ```bash
    cd backend
    .venv\Scripts\activate
    cd ..
    python -m backend.app
    ```

5.  **Manual Start Frontend**:
    ```bash
    cd frontend
    npm run dev
    ```

## Usage

-   Open http://localhost:3000 to access the UI.
-   The backend runs on http://localhost:8002.
-   Use the Chat interface to interact with the agent.
-   Edit memory/skills in the right panel.

## Model Config

-   The backend loads environment variables from `backend/.env`.
-   Default provider: DeepSeek
-   Default model: `deepseek-chat`
-   Default base URL: `https://api.deepseek.com`

## Architecture

-   **Backend**: FastAPI + LangChain + LangGraph + LlamaIndex.
-   **Frontend**: Next.js 14 + Shadcn/UI + Monaco Editor.
-   **Memory**: File-based (Markdown/JSON).
