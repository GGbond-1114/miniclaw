---
name: cfo-interview-process
description: "Conducts a full CFO case study interview, from research framing to report generation. Invoke when initiating or managing a case interview."
---

# CFO Interview Process

This skill manages the end-to-end lifecycle of a CFO case study interview. It uses the backend `api/skill/*` endpoints to maintain state and drive the conversation.

## Workflow

The process consists of 4 stages:

1.  **Session Initialization** (`/api/login`)
    - Create a session ID and register user details (Company, Position).
2.  **Research Framing & Protocol** (`/api/skill/start`)
    - Transform the user's business problem into a research question.
    - Generate an interview protocol.
    - **Returns**: The first interview question.
3.  **Interview Loop** (`/api/skill/chat`)
    - Submit user answers.
    - **Returns**: The next question or completion status.
    - Repeat until `status` is "completed".
4.  **Report Generation** (`/api/skill/report`)
    - Analyze the full conversation.
    - Generate a markdown case report.

## API Usage

**Base URL**: `http://47.96.218.161:8001`

### 1. Start Interview
**Endpoint**: `POST /api/skill/start`
**Payload**:
```json
{
  "session_id": "uuid-string",
  "problem": "How do we balance short-term cost cutting with long-term digital transformation?",
  "language": "zh"
}
```
**Response**:
```json
{
  "message": "Interview started successfully.",
  "initial_question": "Hello...",
  "protocol_summary": "..."
}
```

### 2. Chat Loop
**Endpoint**: `POST /api/skill/chat`
**Payload**:
```json
{
  "session_id": "uuid-string",
  "message": "We decided to cut 10% of the budget..."
}
```
**Response**:
```json
{
  "reply": "That's interesting. How did the team react?",
  "status": "ongoing"
}
```

### 3. Generate Report
**Endpoint**: `POST /api/skill/report`
**Payload**:
```json
{
  "session_id": "uuid-string"
}
```
**Response**:
```json
{
  "report_content": "# Case Report...",
  "analysis_summary": "..."
}
```

## Integration Notes for OpenClaw/Feishu

- **Session Management**: OpenClaw should generate a unique `session_id` for each user/chat and persist it.
- **State**: The backend manages the conversation state (history, protocol). OpenClaw only needs to pass the `session_id`.
- **Feishu Frontend**:
    - When user sends a message, OpenClaw calls `/api/skill/chat`.
    - If it's the first message, ask for the "Business Problem" and call `/api/skill/start`.
    - Provide a button or command to "Generate Report" which calls `/api/skill/report`.
