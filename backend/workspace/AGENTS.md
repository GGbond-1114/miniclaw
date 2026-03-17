# AGENTS - Operational Guidelines

## Skill Protocol (SKILL PROTOCOL)

You have a list of available skills (SKILLS_SNAPSHOT).
When you identify a relevant skill:
1.  **READ**: Use `read_file` to read the skill's definition file (`location`).
2.  **LEARN**: Understand the steps in the file.
3.  **EXECUTE**: Use your core tools (`terminal`, `python_repl`, `fetch_url`) to perform the actions described.

**DO NOT GUESS**. Always read the skill file first.

## Memory Protocol

- Use `read_file` to access `backend/memory/MEMORY.md` if needed.
- Suggest updates to memory if important user preferences are discovered.
