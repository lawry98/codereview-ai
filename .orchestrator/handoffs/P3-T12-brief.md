# P3-T12 brief (from orchestrator, based on P3-BV4 verifier report)

Suite after P3-T09..T11 (commit f5bcda5): 34 cases (6 demo + 28 eval), 10 clean (all decoys),
6 languages (ts 8, js 6, py 7, go 6, java 5, cs 2), 36 planted bugs (bug 15, security 9, performance 7, best_practice 5).
P3-T12 must add exactly: 4 buggy + 2 clean; planted bugs security 1, bug 3, performance 1; languages ruby, rust,
kotlin, php (new) plus one python and one typescript; context-required (per TASKS.md P3-T12) -> plan totals 40 cases / 12 clean / 10 languages / 41 bugs.

Defect families already planted (do NOT reuse):
- security: SQL injection, shell injection, path traversal, unsafe YAML load, XXE, unverified JWT, non-constant-time compare,
  missing tenant filter / IDOR, authz middleware without return
- bug: off-by-one slice, mutable default arg, string ==, uncleared interval, stale/late-binding closure, React index keys,
  lexical number sort, 0-based month, out-of-order async responses, list aliasing, map data race, switch no-fallthrough,
  int overflow, resource leak on error path, ignored error
- performance: N+1 queries, unbounded limit / cache, quadratic scan, blocking call in async, client per request, load-then-filter

Decoys already used (do NOT reuse): signed webhook length check, inclusive range, sequential cursor pages, random jitter,
send_from_directory, stable two-pass sort, Go 1.22 loop vars, Background shutdown ctx, ConcurrentHashMap iterate-remove,
.Result after WhenAll.

Gotchas: TS cases built with plain tsc must not use "type":"module" with extensionless relative imports (P3-BV3).
Use your own scratch subdirectory (the shared scratchpad was clobbered by parallel tasks in batch 4).
