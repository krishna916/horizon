# CLAUDE.md

The project's agent instructions live in `AGENTS.md` (shared with Codex, Gemini and other agents). Do not duplicate them here; edit `AGENTS.md` instead.

@AGENTS.md

## Claude Code notes

- Skills referenced above (e.g. `align-context`, `testing-spring-integration`) live in `.agents/skills/` and are exposed to Claude Code through the `.claude/skills` symlink. If the symlink is missing (e.g. a Windows checkout without `core.symlinks`), read `.agents/skills/<name>/SKILL.md` directly when a rule says "REQUIRED SKILL".
- Subdirectory guides (`client/AGENTS.md`, `server/AGENTS.md`) are loaded via `client/CLAUDE.md` and `server/CLAUDE.md` when working in those folders.
