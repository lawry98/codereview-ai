import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

it('brings every bar that does not stick in a short window out from under the header, whichever class says so', () => {
  const components = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx'));
  const used = components.flatMap((file) => readFileSync(path.join('src', file), 'utf8').match(/(?<=short:)(static|relative|absolute|fixed)\b/g) ?? []);
  const utility = /@utility stays-in-view \{[\s\S]*?\n\}/.exec(readFileSync('src/app/globals.css', 'utf8'))?.[0] ?? '';
  const named = [...utility.matchAll(/&:where\((\.short[^)]*)\)/g)].map(([, classes]) => classes.replaceAll('.short\\:', '').split(', ').sort());
  const wanted = [...new Set(used)].sort();
  expect(wanted.length).toBeGreaterThan(0);
  // For the bar itself, and for what is in it.
  expect(named).toEqual([wanted, wanted]);
});
