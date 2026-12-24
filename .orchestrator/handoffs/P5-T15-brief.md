# P5-T15 brief (orchestrator notes collected during Phase 5)
Fold into docs / FOLLOWUPS (P5-F01..) in addition to the task entry:
- Local source (CLI path reviews): consider honouring .gitignore; P5-T13 extends the secret-file skip list (orchestrator-04) — document which files are skipped and that file contents of a local review are sent to the chosen AI provider (Mock sends nothing anywhere).
- P5-BV1-03 accepted minor points: a directory named `.env` is still walked; private-key redaction matches the whole key only.
- PUBLIC_BASE_URL rejects credentials/query/fragment (P5-T01); MCP_AUTH_TOKEN < 32 chars → /api/mcp 503.
- Lint guard for src/cli and src/mcp catches bare and @/ imports only; the T14 bundle check is the backstop for relative imports into Next/React code.
- P5-T07 followup candidates (see handoffs/P5-T07.md): duplicate check on PRs with >300 reviews only scans the oldest 300; bot identity check (exact `<slug>[bot]` login if T08 wires it, else account type only).
- P5-T05: no real GitHub API check yet; live App check steps in handoffs/P5-T05.md; EC keys pass config but fail at getToken.
- P5-BV3: private keys under other names (id_rsa.bak, *.p8) still sent in local reviews → content-based detection followup candidate.
- P5-T11: self-hosted should set PUBLIC_BASE_URL (else share links use the request origin); no CORS (browser MCP clients unsupported); JSON-RPC batches → 400; /api/mcp open mode spends one demo credit per review call, token mode none.
- P5-T08 followup candidates (handoffs/P5-T08.md): live GET /app slug check; LLM re-run after a POST that failed but may have created the review (marker check prevents double post).
- P5-BV4-02: /api/mcp credits refusal now tells MCP users what works over MCP (retry after reset, get_run replay, local stdio with own key; self-hosters set MCP_AUTH_TOKEN) — docs must say the same.
- P5-T09: app.yml has no redirect_url → App registration is manual (docs + FOLLOWUP); live signed 'opened' delivery not smoke-tested (would call api.github.com); health adds githubApp.configured and mcp.auth.
