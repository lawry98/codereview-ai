/**
 * `npm run record` (scripts/record-demo-runs.ts), with `--live` on a stand-in for the paid provider: the Mock agent under
 * another name. No key, no network, and everything is written to a directory of its own.
 */
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getConfig, ProviderError, type LLMProvider } from '@/core';
import { DEFAULT_DEMO_EXAMPLES_ROOT, DEFAULT_DEMO_RECORDINGS_ROOT } from '@/core/demo/fs';
import { createMockProvider } from '@/core/llm/mock';
import type { ChatRequest, ChatResponse } from '@/core/llm/types';
import { parseRecording, type RunRecording } from '@/core/runs/recording';
import { mockRecordings } from '@/test/mock-recordings';

import { recordDemoRuns, unfinishedReason } from '../scripts/record-demo-runs';

const FIRST = 'ts-sql-injection';
const SECOND = 'go-path-traversal';
/** A dated version that no bundled recording has, so a recording by it was written here. It has the price of its model. */
const MODEL = 'claude-opus-5-5-20990101';
const ENOUGH = ['--max-tokens', '800000'];

let root: string;
let output: string[];
const config = getConfig({ AI_PROVIDER: 'mock' });
const recordings = () => join(root, 'recordings');
const text = () => output.join('\n');

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'record-demo-runs-'));
  output = [];
  await cp(DEFAULT_DEMO_EXAMPLES_ROOT, join(root, 'examples'), { recursive: true });
  await cp(DEFAULT_DEMO_RECORDINGS_ROOT, recordings(), { recursive: true });
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

/** Answers like the Mock agent, but counts as a real model. `change` may alter an answer or throw instead. */
function paidProvider(change: (response: ChatResponse, request: ChatRequest) => ChatResponse = (response) => response) {
  const mock = createMockProvider();
  const chat = vi.fn(async (request: ChatRequest) => change({ ...(await mock.chat(request)), model: MODEL }, request));
  return { id: 'anthropic', model: MODEL, simulated: false, chat, stream: mock.stream } satisfies LLMProvider;
}

const run = (provider: LLMProvider | undefined, ...argv: string[]) =>
  recordDemoRuns(argv, {
    provider,
    config,
    recordingsRoot: recordings(),
    examplesRoot: join(root, 'examples'),
    catalogPath: join(root, 'catalog.json'),
    log: (line) => output.push(line),
  });

const record = (provider: LLMProvider, ...argv: string[]) => run(provider, '--live', ...argv);
/** Without `--live`: the script makes its own Mock provider. */
const recordMock = (...argv: string[]) => run(undefined, ...argv);

const fileOf = (slug: string) => readFile(join(recordings(), `${slug}.json`), 'utf8');
const modelOf = async (slug: string) => parseRecording(JSON.parse(await fileOf(slug)))?.model;
const bundled = (slug: string) => readFile(join(DEFAULT_DEMO_RECORDINGS_ROOT, `${slug}.json`), 'utf8');
const two = ['--slug', FIRST, '--slug', SECOND];
const isAbout = (request: ChatRequest, path: string) => JSON.stringify(request.messages[0]).includes(path);

describe('npm run record -- --live', () => {
  it('says what it will do and cost before the first call, then writes the finished runs', async () => {
    let before = '';
    const provider = paidProvider((response) => {
      before ||= text();
      return response;
    });
    expect(await record(provider, ...two, ...ENOUGH)).toBe(0);

    expect(before).toContain(`${FIRST}, ${SECOND}`);
    expect(before).toContain(`anthropic/${MODEL}, multi-agent`);
    expect(before).toContain('800,000 (--max-tokens)');
    expect(before).toContain('390,000 tokens');
    expect(before).toMatch(/Estimated cost: about \$2\.36 at list price/);
    for (const slug of [FIRST, SECOND]) {
      const written = parseRecording(JSON.parse(await fileOf(slug)));
      expect(written, slug).toMatchObject({ simulated: false, provider: 'anthropic', model: MODEL });
    }
    expect(text()).not.toContain('Left as they were');
    expect((await readdir(recordings())).filter((name) => !name.endsWith('.json'))).toEqual([]);
    const catalog = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8')) as { recordings: RunRecording[] };
    expect(catalog.recordings.filter(({ model }) => model === MODEL).map(({ id }) => id).sort()).toEqual([
      `demo-${SECOND}`,
      `demo-${FIRST}`,
    ]);
  });

  it('does not start with the default guard for all examples, and names the flags', async () => {
    const provider = paidProvider();
    expect(await record(provider)).toBe(1);
    expect(provider.chat).not.toHaveBeenCalled();
    expect(text()).toContain('Not started, nothing spent');
    expect(text()).toContain('--live --max-tokens 2400000');
    expect(text()).toContain('--accept-small-guard');
    expect(await readdir(root)).not.toContain('catalog.json');
  });

  it('keeps the old recording when the guard cuts a run off', async () => {
    const provider = paidProvider();
    expect(await record(provider, '--slug', FIRST, '--max-tokens', '20000', '--accept-small-guard')).toBe(1);
    expect(provider.chat).toHaveBeenCalled();
    expect(await fileOf(FIRST)).toBe(await bundled(FIRST));
    expect(text()).toContain(`${FIRST}: cut off (stop: token_limit)`);
    expect(text()).toContain(`npm run record -- --live --slug ${FIRST} --max-tokens 400000`);
  });

  it('keeps the old recording when only the verifier ran out of tokens', async () => {
    // Every reviewer finishes, but the last answers use up all that was left for the verifier.
    const provider = paidProvider((response) =>
      response.toolCalls.some(({ name }) => name === 'finish')
        ? { ...response, usage: { inputTokens: 120_000, outputTokens: 0 } }
        : response,
    );
    expect(await record(provider, '--slug', FIRST)).toBe(1);
    expect(text()).toContain('stop: finished');
    expect(text()).toMatch(/cut off before 3 finding\(s\) could be verified/);
    expect(await fileOf(FIRST)).toBe(await bundled(FIRST));
  });

  it('keeps the old recording of a run that failed, counts its tokens, and goes on', async () => {
    const provider = paidProvider((response, request) => {
      if (isAbout(request, 'src/routes/products.ts') && request.messages.length > 1) throw new ProviderError('refusal');
      return isAbout(request, 'src/routes/products.ts')
        ? { ...response, usage: { inputTokens: 10_000, outputTokens: 0 } }
        : response;
    });
    expect(await record(provider, ...two, ...ENOUGH)).toBe(1);
    expect(await fileOf(FIRST)).toBe(await bundled(FIRST));
    expect(await modelOf(SECOND)).toBe(MODEL);
    expect(text()).toMatch(new RegExp(`Left as they were[^]*${FIRST}: failed: `));
    const spent = Number(/Live tokens spent: ([\d,]+) of 800,000/.exec(text())?.[1].replaceAll(',', ''));
    expect(spent).toBeGreaterThan(40_000);
  });

  it('does not start a run that what is left of the guard cannot finish', async () => {
    const provider = paidProvider((response) => ({ ...response, usage: { inputTokens: 15_000, outputTokens: 0 } }));
    expect(await record(provider, ...two, '--max-tokens', '400000')).toBe(1);
    expect(await modelOf(FIRST)).toBe(MODEL);
    expect(await fileOf(SECOND)).toBe(await bundled(SECOND));
    expect(text()).toMatch(new RegExp(`${SECOND}: not started, [\\d,]+ tokens left of the guard`));
    expect(text()).toContain(`npm run record -- --live --slug ${SECOND} --max-tokens 400000`);
  });

  it('says so when the model has no price', async () => {
    const provider = { ...paidProvider(), model: 'some-new-model' };
    await record(provider);
    expect(text()).toContain('Estimated cost: unknown: there is no price for some-new-model');
  });
});

describe('npm run record', () => {
  it('does not replace a recording of a real model without a flag', async () => {
    expect(await record(paidProvider(), '--slug', FIRST)).toBe(0);
    const paid = await fileOf(FIRST);
    await rm(join(root, 'catalog.json'));

    for (const argv of [['--slug', FIRST], two, []]) {
      output = [];
      expect(await recordMock(...argv)).toBe(1);
      expect(text()).toContain(`${FIRST} (anthropic/${MODEL})`);
      expect(text()).toContain('--replace-real');
    }
    expect(await fileOf(FIRST)).toBe(paid);
    expect(await fileOf(SECOND)).toBe(await bundled(SECOND));
    expect(await readdir(root)).not.toContain('catalog.json');

    expect(await recordMock('--slug', FIRST, '--replace-real')).toBe(0);
    expect(parseRecording(JSON.parse(await fileOf(FIRST)))).toMatchObject({ simulated: true, provider: 'mock' });
  });

  it('protects one in a format that is not valid any more', async () => {
    const old = JSON.stringify({ v: 0, provider: 'openai', model: 'gpt-5', simulated: false });
    await writeFile(join(recordings(), `${FIRST}.json`), old);
    expect(await recordMock('--slug', FIRST)).toBe(1);
    expect(text()).toContain(`${FIRST} (openai/gpt-5)`);
    expect(await fileOf(FIRST)).toBe(old);
  });

  it('replaces simulated ones without asking, and leaves an unchanged run alone', async () => {
    await recordMock('--slug', SECOND, '--replace-real');
    const first = await fileOf(SECOND);
    expect(await recordMock('--slug', SECOND)).toBe(0);
    expect(text()).toContain('(unchanged)');
    expect(await fileOf(SECOND)).toBe(first);
    const older = { ...(JSON.parse(first) as RunRecording), model: 'mock-0' };
    await writeFile(join(recordings(), `${SECOND}.json`), JSON.stringify(older));
    expect(await recordMock('--slug', SECOND)).toBe(0);
    expect(await modelOf(SECOND)).toBe('mock-1');
  });
});

describe('unfinishedReason', () => {
  it('accepts a finished run, and one whose verifier looked but could not tell', async () => {
    const recording = (await mockRecordings()).get(FIRST)!;
    expect(unfinishedReason(recording)).toBeNull();
    const withReason = (reason: string): RunRecording => ({
      ...recording,
      events: recording.events.map((event) => (event.type === 'verdict' && event.stage === 'verify' ? { ...event, reason } : event)),
    });
    expect(unfinishedReason(withReason('Not verified: the finding names no file and line to check.'))).toBeNull();
    expect(unfinishedReason(withReason("Not verified: the run's time limit was reached."))).toMatch(/cut off before/);
    expect(unfinishedReason(withReason('Not verified: the AI provider call failed (rate_limited).'))).toMatch(/cut off before/);
  });
});
