import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { INSTALLATION_TOKEN_PERMISSIONS } from '@/core';
import { PULLS_PATH, SIGN_IN_CALLBACK_PATH } from '@/lib/account-protocol';

/**
 * Checks the GitHub App manifest `app.yml` at the repository root, read as text (no YAML dependency). The parser below
 * accepts only the block-style subset the manifest uses (maps, lists of scalars, plain scalars, `true`/`false`,
 * comments) and throws on anything else, so an unexpected construct fails the test instead of being misread.
 */
const MANIFEST_PATH = fileURLToPath(new URL('../../../../../app.yml', import.meta.url));
const ROUTE_PATH = fileURLToPath(new URL('./route.ts', import.meta.url));

type YamlValue = string | boolean | YamlValue[] | { [key: string]: YamlValue };
type YamlMap = { [key: string]: YamlValue };

interface Line {
  indent: number;
  text: string;
  number: number;
}

function parseManifest(source: string): YamlMap {
  const lines: Line[] = [];
  source.split('\n').forEach((raw, index) => {
    const number = index + 1;
    if (raw.includes('\t')) throw new Error(`line ${number}: tab`);
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) return;
    if (raw !== raw.trimEnd()) throw new Error(`line ${number}: trailing whitespace`);
    const indent = raw.length - raw.trimStart().length;
    if (indent % 2 !== 0) throw new Error(`line ${number}: odd indentation`);
    lines.push({ indent, text: raw.trim(), number });
  });

  let position = 0;

  function scalar(text: string, number: number): string | boolean {
    if (/^["'[{&*!|>%@`-]/.test(text) || / #/.test(text) || /:( |$)/.test(text)) {
      throw new Error(`line ${number}: unsupported scalar`);
    }
    if (text === 'true' || text === 'false') return text === 'true';
    return text;
  }

  function block(indent: number): YamlValue {
    return lines[position].text.startsWith('- ') ? list(indent) : map(indent);
  }

  function map(indent: number): YamlMap {
    const result: YamlMap = {};
    while (position < lines.length) {
      const line = lines[position];
      if (line.indent < indent) break;
      if (line.indent > indent) throw new Error(`line ${line.number}: unexpected indentation`);
      const match = /^([a-z_]+):(?: (.+))?$/.exec(line.text);
      if (!match) throw new Error(`line ${line.number}: expected "key: value"`);
      const [, key, value] = match;
      if (Object.hasOwn(result, key)) throw new Error(`line ${line.number}: duplicate key ${key}`);
      position += 1;
      if (value !== undefined) {
        result[key] = scalar(value, line.number);
      } else {
        if (position >= lines.length || lines[position].indent !== indent + 2) {
          throw new Error(`line ${line.number}: empty value`);
        }
        result[key] = block(indent + 2);
      }
    }
    return result;
  }

  function list(indent: number): YamlValue[] {
    const result: YamlValue[] = [];
    while (position < lines.length) {
      const line = lines[position];
      if (line.indent < indent) break;
      if (line.indent > indent || !line.text.startsWith('- ')) {
        throw new Error(`line ${line.number}: expected a list item`);
      }
      result.push(scalar(line.text.slice(2), line.number));
      position += 1;
    }
    return result;
  }

  const manifest = map(0);
  if (position !== lines.length) throw new Error(`line ${lines[position].number}: not parsed`);
  return manifest;
}

const manifest = parseManifest(readFileSync(MANIFEST_PATH, 'utf8'));

describe('app.yml (GitHub App manifest)', () => {
  it('has exactly the manifest fields the App needs, nothing more', () => {
    expect(Object.keys(manifest).sort()).toEqual([
      'callback_urls',
      'default_events',
      'default_permissions',
      'description',
      'hook_attributes',
      'name',
      'public',
      'request_oauth_on_install',
      'setup_on_update',
      'setup_url',
      'url',
    ]);
  });

  it('asks for exactly contents read, metadata read and pull_requests write', () => {
    expect(manifest.default_permissions).toEqual({ contents: 'read', metadata: 'read', pull_requests: 'write' });
  });

  it('asks for no more than the installation tokens request (least privilege, one source of truth)', () => {
    expect(manifest.default_permissions).toEqual({ ...INSTALLATION_TOKEN_PERMISSIONS });
  });

  it('subscribes to the pull_request event only', () => {
    expect(manifest.default_events).toEqual(['pull_request']);
  });

  it('is private (installable only on the owner account)', () => {
    expect(manifest.public).toBe(false);
  });

  it('points the webhook at /api/github/webhook over https, served by this route', () => {
    expect(manifest.hook_attributes).toEqual({ url: 'https://<your-deployment>/api/github/webhook' });
    const hook = new URL(String((manifest.hook_attributes as YamlMap).url).replace('<your-deployment>', 'example.com'));
    expect(hook.protocol).toBe('https:');
    expect(hook.pathname).toBe('/api/github/webhook');
    expect(existsSync(ROUTE_PATH)).toBe(true);
  });

  it('brings people back to the sign-in, and to their pull requests after installing', () => {
    expect(manifest.callback_urls).toEqual([`https://<your-deployment>${SIGN_IN_CALLBACK_PATH}`]);
    expect(manifest.setup_url).toBe(`https://<your-deployment>${PULLS_PATH}`);
    expect(manifest.setup_on_update).toBe(true);
    // Only a sign-in that began on the site has the cookie the callback asks for.
    expect(manifest.request_oauth_on_install).toBe(false);
  });

  it('has a name GitHub accepts, a description and an https homepage', () => {
    expect(typeof manifest.name).toBe('string');
    expect((manifest.name as string).length).toBeGreaterThan(0);
    expect((manifest.name as string).length).toBeLessThanOrEqual(34);
    expect(typeof manifest.description).toBe('string');
    expect(new URL(manifest.url as string).protocol).toBe('https:');
  });
});

describe('manifest parser', () => {
  it('reads nested maps, lists, booleans and comments', () => {
    expect(parseManifest('# c\na: b\nc:\n  d: true\ne:\n  - f\n  - g\n')).toEqual({
      a: 'b',
      c: { d: true },
      e: ['f', 'g'],
    });
  });

  it.each([
    ['a flow list', 'a: [b]'],
    ['a quoted scalar', 'a: "b"'],
    ['an inline comment', 'a: b # c'],
    ['a duplicate key', 'a: b\na: c'],
    ['an empty value', 'a:'],
    ['a tab', 'a:\n\t- b'],
    ['odd indentation', 'a:\n   b: c'],
    ['a stray indented line', 'a: b\n  c: d'],
    ['a list mixed with a map', 'a:\n  - b\n  c: d'],
    ['an anchor', 'a: &x b'],
  ])('rejects %s', (_name, source) => {
    expect(() => parseManifest(source)).toThrow();
  });
});
