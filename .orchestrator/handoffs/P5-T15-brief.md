# P5-T15 brief (orchestrator notes collected during Phase 5)
Fold into docs / FOLLOWUPS (P5-F01..) in addition to the task entry:
- Local source (CLI path reviews): consider honouring .gitignore; P5-T13 extends the secret-file skip list (orchestrator-04) — document which files are skipped and that file contents of a local review are sent to the chosen AI provider (Mock sends nothing anywhere).
- P5-BV1-03 accepted minor points: a directory named `.env` is still walked; private-key redaction matches the whole key only.
- PUBLIC_BASE_URL rejects credentials/query/fragment (P5-T01); MCP_AUTH_TOKEN < 32 chars → /api/mcp 503.
- Lint guard for src/cli and src/mcp catches bare and @/ imports only; the T14 bundle check is the backstop for relative imports into Next/React code.
