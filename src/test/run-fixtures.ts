/**
 * Runs for UI tests: a full multi-agent run and a single-agent run on the js-jwt-decode demo (its real paths and
 * lines), and helpers to make small ones. Every event is stamped and validated like a real run's. Test-only: nothing
 * outside `*.test.ts(x)` files may import this module.
 */
import { createRunEmitter, type RunEvent, type RunEventInput, type RunEventOf } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';
import type { ReviewedFile, ReviewedSource } from '@/core/source/reviewed';

type InputOf<T extends RunEventInput['type']> = Extract<RunEventInput, { type: T }>;

/** Stamps and validates events exactly like a real run, one second apart. */
export function stampRun(inputs: readonly RunEventInput[], runId = 'run-test'): RunEvent[] {
  const events: RunEvent[] = [];
  let ticks = 0;
  const emitter = createRunEmitter(runId, (event) => events.push(event), {
    now: () => new Date(Date.UTC(2026, 11, 20, 9, 30, ticks++)),
  });
  for (const input of inputs) emitter.emit(input);
  return events;
}

export function makeFinding(overrides: Partial<FindingWithId> & Pick<FindingWithId, 'id'>): FindingWithId {
  return {
    category: 'bug',
    severity: 'warning',
    file: 'src/app.js',
    line: 12,
    endLine: null,
    issue: `Issue ${overrides.id}`,
    suggestion: `Suggestion ${overrides.id}`,
    fixedCode: null,
    ...overrides,
  };
}

export const step = (stepId: string, label: string, kind: InputOf<'step_started'>['kind'], agent?: string): RunEventInput => ({
  type: 'step_started',
  stepId,
  label,
  kind,
  ...(agent === undefined ? {} : { agent }),
});

export const call = (stepId: string, callId: string, name: string, input: unknown = {}): RunEventInput => ({
  type: 'tool_call',
  stepId,
  callId,
  name,
  input,
});

export const result = (stepId: string, callId: string, name: string, summary: string, ok = true): RunEventInput => ({
  type: 'tool_result',
  stepId,
  callId,
  name,
  ok,
  summary,
});

/** A whole `read_file` call and its result. */
export const read = (stepId: string, callId: string, path: string, first: number, last: number, total = last): RunEventInput[] => [
  call(stepId, callId, 'read_file', { path, startLine: null, endLine: null }),
  result(stepId, callId, 'read_file', `Read ${path} lines ${first}-${last} of ${total}`),
];

/** A `report_finding` call, its finding and its result. */
export const report = (stepId: string, callId: string, finding: FindingWithId): RunEventInput[] => {
  const { id, ...input } = finding;
  return [
    call(stepId, callId, 'report_finding', input),
    { type: 'finding', finding, callId },
    result(stepId, callId, 'report_finding', `Recorded ${id}: ${finding.severity} ${finding.category}`),
  ];
};

export const finish = (stepId: string, callId: string): RunEventInput[] => [
  call(stepId, callId, 'finish', { summary: 'Done.', overallScore: 4 }),
  result(stepId, callId, 'finish', 'Finished with score 4/10'),
];

export const verdict = (
  findingId: string,
  decision: 'kept' | 'dropped',
  reason: string,
  stage?: 'merge' | 'verify',
): RunEventInput => ({ type: 'verdict', findingId, decision, reason, ...(stage === undefined ? {} : { stage }) });

export const mergedInto = (findingId: string, target: string): RunEventInput =>
  verdict(findingId, 'dropped', `Duplicate of ${target} (same file, overlapping lines, compatible category).`, 'merge');

export const sandboxRun = (
  findingId: string,
  phase: 'repro' | 'fix',
  exitCode: number | null,
  overrides: Partial<InputOf<'sandbox_result'>> = {},
): RunEventInput => ({
  type: 'sandbox_result',
  findingId,
  phase,
  passed: exitCode === 0,
  exitCode,
  output: exitCode === 0 ? `ok 1 - ${findingId}` : `not ok 1 - ${findingId}`,
  durationMs: phase === 'repro' ? 2_300 : 850,
  language: 'javascript',
  command: `node --test ${findingId}.sandbox.test.js`,
  testPath: `${findingId}.sandbox.test.js`,
  testCode: `const { test } = require('node:test');\ntest('${findingId}', () => {});`,
  timedOut: false,
  ...overrides,
});

export const done = (overrides: Partial<InputOf<'done'>> = {}): RunEventInput => ({
  type: 'done',
  summary: 'The new auth middleware trusts unsigned tokens, so every project route can be used as any user.',
  overallScore: 3,
  findingCount: 6,
  usage: { inputTokens: 84_210, outputTokens: 6_120, cacheReadTokens: 41_200 },
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  simulated: false,
  durationMs: 74_300,
  stopReason: 'finished',
  steps: 16,
  ...overrides,
});

export const failure = (overrides: Partial<InputOf<'error'>> = {}): RunEventInput => ({
  type: 'error',
  code: 'provider_error',
  message: 'The AI provider did not answer in time. Try the review again in a minute.',
  retryable: true,
  ...overrides,
});

const AUTH = 'src/middleware/auth.js';
const PROJECTS = 'src/routes/projects.js';

/** f1 to f8 of the rich run: every severity and category, a range, one without a line, with and without fixed code. */
export const RICH_FINDINGS = {
  f1: makeFinding({
    id: 'f1', category: 'security', severity: 'critical', file: AUTH, line: 23, endLine: 28,
    issue: 'requireUser reads the token with jwt.decode, which never checks the signature.',
    suggestion: 'Use jwt.verify with a fixed algorithm list.',
    fixedCode: "const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });",
  }),
  f2: makeFinding({
    id: 'f2', category: 'security', severity: 'info', file: AUTH, line: 34,
    issue: 'The API key is compared with ===, so response timing leaks how much of a guess is correct.',
    suggestion: 'Compare the digests with crypto.timingSafeEqual.',
  }),
  f3: makeFinding({
    id: 'f3', category: 'bug', severity: 'warning', file: AUTH, line: 24,
    issue: 'A token without exp passes the expiry check.',
    suggestion: 'Reject tokens that have no numeric exp claim.',
  }),
  f4: makeFinding({
    id: 'f4', category: 'bug', severity: 'warning', file: PROJECTS, line: 9, endLine: 12,
    issue: 'parseId accepts values such as "1e3" because Number() converts them.',
    suggestion: 'Check the raw string before converting it.',
    fixedCode: 'return /^[1-9]\\d*$/.test(value) ? Number(value) : null;',
  }),
  f5: makeFinding({
    id: 'f5', category: 'performance', severity: 'info', file: PROJECTS, line: 16, endLine: 23,
    issue: 'The list is cut at 100 rows with no cursor.',
    suggestion: 'Accept a cursor parameter.',
  }),
  f6: makeFinding({
    id: 'f6', category: 'best_practice', severity: 'warning', file: 'src/routes/internal.js', line: 6, endLine: 10,
    issue: 'The internal usage route looks reachable without authentication.',
    suggestion: 'Mount requireApiKey on the internal router.',
  }),
  f7: makeFinding({
    id: 'f7', category: 'refactoring', severity: 'info', file: PROJECTS, line: 77, endLine: 81,
    issue: 'The "parse the id or answer 404" block is repeated.',
    suggestion: "Move it into router.param('id', ...).",
  }),
  f8: makeFinding({
    id: 'f8', category: 'best_practice', severity: 'warning', file: 'src/config.js', line: null,
    issue: 'JWT_SECRET has no startup check.',
    suggestion: 'Validate the required variables when the process starts.',
  }),
} as const;

/** A finding with a title. The rich run has none, like every run saved before titles existed. */
export function titledFinding(overrides: Partial<FindingWithId> = {}): FindingWithId {
  return { ...RICH_FINDINGS.f1, title: 'Token signatures are never checked', ...overrides };
}

/** One hunk with the counts in its header worked out from its lines, which start with `+`, `-` or a space. */
export function hunk(oldStart: number, newStart: number, lines: readonly string[]): string {
  const count = (side: string) => lines.filter((line) => line[0] === side || line[0] === ' ').length;
  return [`@@ -${oldStart},${count('-')} +${newStart},${count('+')} @@`, ...lines].join('\n');
}

function reviewedFile(path: string, overrides: Partial<ReviewedFile> = {}): ReviewedFile {
  const { patch = null } = overrides;
  const count = (sign: string) => (patch ?? '').split('\n').filter((line) => line[0] === sign).length;
  return {
    path,
    previousPath: null,
    status: 'modified',
    additions: count('+'),
    deletions: count('-'),
    patch,
    omitted: patch === null ? 'unavailable' : null,
    truncated: false,
    ...overrides,
  };
}

/**
 * The commit and diff of the pull request that the rich run could have reviewed. f1, f3, f4 and f7 lie inside the hunks,
 * f2 and f5 in a changed file but outside of them, f8 has no line, and the file of f6 did not change. Next to them: a file
 * whose diff is cut, a removed one, a renamed one, an image and a diff that did not fit.
 */
export function reviewedSource(overrides: Partial<ReviewedSource> = {}): ReviewedSource {
  return {
    headSha: '3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394',
    title: 'Sign users in with a JWT instead of a session',
    files: [
      reviewedFile('package-lock.json', { additions: 1_204, deletions: 318, omitted: 'budget' }),
      reviewedFile('public/logo.png', { status: 'added' }),
      reviewedFile('src/config.js', {
        patch: hunk(3, 3, [
          ' module.exports = {',
          '-  port: 3000,',
          '+  port: Number(process.env.PORT ?? 3000),',
          '+  jwtSecret: process.env.JWT_SECRET,',
          '   databaseUrl: process.env.DATABASE_URL,',
          ' };',
        ]),
        truncated: true,
      }),
      reviewedFile('src/lib/session.js', {
        status: 'removed',
        patch: hunk(1, 0, ['-const sessions = new Map();', '-', '-module.exports = { sessions };']),
      }),
      reviewedFile(AUTH, {
        patch: hunk(20, 20, [
          ' function requireUser(req, res, next) {',
          '   const token = readToken(req);',
          '   if (!token) return res.status(401).end();',
          '-  const session = sessions.get(token);',
          '-  if (!session) return res.status(401).end();',
          '+  const payload = jwt.decode(token);',
          '+  if (payload.exp < Date.now() / 1000) {',
          '+    return res.status(401).end();',
          '+  }',
          '+  req.user = { id: payload.sub, role: payload.role };',
          '   next();',
          ' }',
        ]),
      }),
      reviewedFile(PROJECTS, {
        patch: [
          hunk(6, 6, [
            ' const router = Router();',
            ' ',
            '-const parseId = (value) => value;',
            '+/** The id of a project, or null when it is not one. */',
            '+function parseId(value) {',
            '+  const id = Number(value);',
            '+  return Number.isInteger(id) && id > 0 ? id : null;',
            '+}',
            ' ',
            " router.get('/', async (req, res) => {",
          ]),
          hunk(70, 74, [
            " router.delete('/:id', async (req, res) => {",
            '-  const id = req.params.id;',
            '+  // The same check as in the handler above.',
            '+  // An id that is not one is a project that is not there.',
            '+  const id = parseId(req.params.id);',
            '+  if (id === null) {',
            "+    return res.status(404).json({ error: 'not found' });",
            '+  }',
            '   await db.projects.remove(id, req.user.id);',
            '   res.status(204).end();',
            ' });',
          ]),
        ].join('\n'),
      }),
      reviewedFile('src/server.js', { status: 'renamed', previousPath: 'src/index.js' }),
    ],
    moreFiles: false,
    ...overrides,
  };
}

const AGENTS = ['security', 'correctness', 'performance', 'maintainability'] as const;

/**
 * The stages of the rich run, in order: 4 specialists report 8 findings; f3 is merged into f1; the verifier keeps six
 * (f5 without checking it) and drops f6; f1 is proven, the fix of f4 fails.
 */
export const RICH_STAGES = {
  source: [step('source', 'Fetching demo/js-jwt-decode', 'tool')],
  review: [
    ...AGENTS.map((agent) => step(`${agent}/step-1`, 'Step 1', 'review', agent)),
    ...AGENTS.flatMap((agent) => [
      call(`${agent}/step-1`, 'c1', 'get_pr_diff'),
      result(`${agent}/step-1`, 'c1', 'get_pr_diff', '5 changed files (+84 -16)'),
    ]),
    ...AGENTS.map((agent) => step(`${agent}/step-2`, 'Step 2', 'review', agent)),
    ...read('security/step-2', 'c2', AUTH, 1, 40),
    ...read('correctness/step-2', 'c2', PROJECTS, 1, 92),
    call('performance/step-2', 'c2', 'search_code', { query: 'db.query', path: null }),
    result('performance/step-2', 'c2', 'search_code', '7 matches in 2 files'),
    ...read('maintainability/step-2', 'c2', 'src/config.js', 1, 16),
    ...report('security/step-2', 'c3', RICH_FINDINGS.f1),
    ...report('security/step-2', 'c4', RICH_FINDINGS.f2),
    ...report('correctness/step-2', 'c3', RICH_FINDINGS.f3),
    ...report('correctness/step-2', 'c4', RICH_FINDINGS.f4),
    ...report('performance/step-2', 'c3', RICH_FINDINGS.f5),
    ...report('maintainability/step-2', 'c3', RICH_FINDINGS.f6),
    ...report('maintainability/step-2', 'c4', RICH_FINDINGS.f7),
    ...report('maintainability/step-2', 'c5', RICH_FINDINGS.f8),
    ...AGENTS.map((agent) => step(`${agent}/step-3`, 'Step 3', 'review', agent)),
    ...AGENTS.flatMap((agent) => finish(`${agent}/step-3`, 'c6')),
  ],
  merge: [step('merge', 'Merging specialist findings', 'other'), mergedInto('f3', 'f1')],
  verify: [
    step('verify', 'Verifying 7 findings', 'verify'),
    verdict('f1', 'kept', 'Lines 23-28 call jwt.decode and nothing later verifies the signature.', 'verify'),
    verdict('f2', 'kept', 'Line 34 compares a secret with ===.', 'verify'),
    verdict('f4', 'kept', 'Number("1e3") is 1000, so parseId accepts it.', 'verify'),
    verdict('f5', 'kept', "Not verified: the run's time limit was reached.", 'verify'),
    verdict('f6', 'dropped', 'src/app.js mounts requireApiKey in front of this router.', 'verify'),
    verdict('f7', 'kept', 'The same block appears in both handlers.', 'verify'),
    verdict('f8', 'kept', 'src/config.js reads both variables without a check.', 'verify'),
  ],
  sandbox: [
    step('sandbox-f1', 'Sandbox proof for f1', 'sandbox'),
    sandboxRun('f1', 'repro', 1),
    sandboxRun('f1', 'fix', 0),
    step('sandbox-f4', 'Sandbox proof for f4', 'sandbox'),
    sandboxRun('f4', 'repro', 1),
    sandboxRun('f4', 'fix', 1),
  ],
  done: [done({ mode: 'multi-agent', sandbox: 'docker' })],
} satisfies Record<string, RunEventInput[]>;

export type RichStage = keyof typeof RICH_STAGES;

/** The rich run up to and including `last` (default: all of it). */
export function richRun(last: RichStage = 'done'): RunEvent[] {
  const names = Object.keys(RICH_STAGES) as RichStage[];
  return stampRun(names.slice(0, names.indexOf(last) + 1).flatMap((name) => RICH_STAGES[name]));
}

/** The events of a single-agent run: no agents, verdicts or proofs. Reads one file, reports f1 and f4. */
export const SINGLE_INPUTS: readonly RunEventInput[] = [
  step('source', 'Fetching acme/projects-api#42', 'tool'),
  step('step-1', 'Step 1', 'review'),
  ...read('step-1', 'a1', AUTH, 1, 40),
  step('step-2', 'Step 2', 'review'),
  ...report('step-2', 'a2', RICH_FINDINGS.f4),
  ...report('step-2', 'a3', RICH_FINDINGS.f1),
  step('step-3', 'Step 3', 'review'),
  ...finish('step-3', 'a4'),
];

/** The single-agent run with its `done` event. */
export function singleRun(overrides: Partial<Omit<RunEventOf<'done'>, 'type'>> = {}): RunEvent[] {
  return stampRun([...SINGLE_INPUTS, done({ findingCount: 2, steps: 3, ...overrides })]);
}
