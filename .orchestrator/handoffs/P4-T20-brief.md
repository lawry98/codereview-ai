# P4-T20 brief (orchestrator notes collected during Phase 4)
Fold these into docs / FOLLOWUPS P4-F01..F05 (with exact steps) in addition to the task entry:
- Docker real check (P4-F01): exact commands in handoffs/P4-T08.md and P4-T10.md (`npm run sandbox:check -- --smoke` with SANDBOX_PROVIDER=docker); verify docker CLI error while container still running is not read as a failing test (P4-BV2-03).
- Vercel real check (P4-F02): steps in handoffs/P4-T09.md and P4-T10.md; also check: SDK `exitCode ?? 0` on reconnect (now mitigated by random marker, P4-BV3-03/[orchestrator-02]); passwordless sudo in managed images; python/timeout availability in images; stop() vs delete(); memory/pids/disk limits not settable in SDK 5.
- Vercel residuals (P4-T10 handoff): rm/mkdir helpers still trust SDK exitCode; PYTHONDONTWRITEBYTECODE not set; a process in the sandbox could read the marker from /proc and forge the line (adversarial test only).
- Prover prompt-size cap 100k chars and token-pool interplay (P4-BV1-03, P4-T11 handoff).
- .env.example: VERCEL_TOKEN / VERCEL_ORG_ID / VERCEL_PROJECT_ID are now also read by the app when SANDBOX_PROVIDER=vercel off Vercel (not only GitHub Actions secrets); VERCEL_TOKEN is redacted.
- @vercel/sandbox 5.4.1 added; jose bumped 6.1.3→6.2.3; npm audit unchanged count (cross-spawn now also reachable from SDK).
