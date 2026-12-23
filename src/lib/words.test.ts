/// <reference types="node" />
import { readFileSync } from 'fs';
import { join } from 'path';

import fixture from '../../fixtures/pick.json';
import { drawn } from '../strings/drawn';
import sample from './forecast/fixture.json';
import { sampleCloset } from './sample';
import { categories, units, vibes, warmths } from './words';

/* ONE LIST, WRITTEN THREE TIMES: drawn by the mockup, typed here, and printed
   in README.md's contract (ADR 0020). This holds the three to one, so a word
   changed in one place and not the others fails here and not on the wire. */
const readme = readFileSync(join(__dirname, '../../README.md'), 'utf8').replace(/\r\n/g, '\n');

const listed = (field: string) => {
  const row = readme.match(new RegExp('^\\| `' + field + '` \\| (.+) \\|$', 'm'));
  if (!row) throw new Error('README.md lists no ' + field);
  return [...row[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
};

it.each([
  ['category', categories],
  ['warmth', warmths],
  ['vibe', vibes],
  ['units', units],
])('README.md lists the same %s words as src/lib/words.ts', (field, words) => {
  expect(listed(field)).toEqual([...words]);
});

it("uses Fig 08's Vibe for a garment's Style on Fig 18", () => {
  const f = drawn.fig18;
  expect([f.everyday, f.smart, f.active, f.occasion]).toEqual([...vibes]);
});

/* The example in README.md is the sample closet as it crosses the wire, with no
   names (ADR 0019), the sample day's first hours, and the fixture, word for
   word. Its `...` stands for the rest of the day's hours. */
it("README.md's example is the sample closet asked about and the fixture answered", () => {
  const block = readme.match(/```\nPOST \/pick\n\n([^]*?)\n\n200\n\n([^]*?)\n```/);
  if (!block) throw new Error('README.md has no POST /pick example');
  const json = (s: string) => JSON.parse(s.replace(/,\s*\.\.\.\s*\]/g, ']'));
  const [sent, answered] = [json(block[1]), json(block[2])];
  expect(sent.garments).toEqual(sampleCloset.map(({ id, category, warmth }) => ({ id, category, warmth })));
  expect(sent.hours.length).toBeGreaterThan(0);
  sent.hours.forEach((hour: object, i: number) => expect(hour).toMatchObject(sample.forecast.hours[i]));
  expect(answered).toEqual(fixture);
  expect(fixture.covers.from).toBe(sent.now.slice(0, 13) + ':00');
  expect(vibes).toContain(sent.vibe);
  expect(units).toContain(sent.units);
});
