import { describe, expect, it } from 'vitest';

import { getDemoExample, listDemoExamples, type DemoExampleSummary } from '@/core';
import { DemoExampleSummarySchema } from '@/core/demo/schema';

import { dynamic, GET, runtime } from './route';

const SUMMARY_KEYS = [
  'bugCount',
  'bugs',
  'categories',
  'languages',
  'recordingId',
  'recordingMode',
  'recordingSimulated',
  'slug',
  'summary',
  'title',
];
const BUG_KEYS = ['category', 'endLine', 'explanation', 'file', 'id', 'severity', 'startLine', 'title'];

async function callExamples() {
  const response = GET();
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as { examples: DemoExampleSummary[] } };
}

describe('GET /api/demo/examples', () => {
  it('runs on Node at request time', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it('lists every bundled example as a gallery summary, publicly cacheable', async () => {
    const { response, body } = await callExamples();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(Object.keys(body)).toEqual(['examples']);
    expect(body.examples.length).toBeGreaterThanOrEqual(1);
    expect(body.examples).toEqual(listDemoExamples());

    for (const summary of body.examples) {
      expect(DemoExampleSummarySchema.parse(summary)).toEqual(summary);
      expect(Object.keys(summary).sort()).toEqual(SUMMARY_KEYS);
      for (const bug of summary.bugs) expect(Object.keys(bug).sort()).toEqual(BUG_KEYS);
    }
  });

  it('never exposes file contents, diffs, evidence or the raw answer key', async () => {
    const { body, text } = await callExamples();

    for (const forbidden of ['"files"', '"changedFiles"', '"diff"', '"evidence"', '"answerKey"', '"pr"']) {
      expect(text).not.toContain(forbidden);
    }
    for (const summary of body.examples) {
      const example = getDemoExample(summary.slug);
      expect(example).not.toBeNull();
      if (example === null) continue;
      expect(text).not.toContain(JSON.stringify(example.diff));
      for (const bug of example.answerKey.bugs) expect(text).not.toContain(JSON.stringify(bug.evidence));
      for (const file of example.changedFiles) {
        if (file.patch !== null) expect(text).not.toContain(JSON.stringify(file.patch));
      }
      for (const content of Object.values(example.files)) {
        // An 80-character slice of each file, JSON-escaped like the body, so short shared lines cannot match.
        if (content.length >= 80) expect(text).not.toContain(JSON.stringify(content.slice(0, 80)).slice(1, -1));
      }
    }
  });
});
