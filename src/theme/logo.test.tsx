import { render, screen } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logo } from './logo';
import { logo } from './tokens';

const svg = readFileSync(join(__dirname, '../../assets/logo.svg'), 'utf8');
/* the paint of the part of assets/logo.svg with this id */
const paintOf = (id: string) => svg.match(new RegExp('id="' + id + '"[^>]*(?:fill|stroke)="(#[0-9A-Fa-f]{6})"'))?.[1];

/* docs/Acceptance.md: every colour comes from tokens.ts, the logo's included
   (ADR 0036), and those are the SVG's own. */
it('draws the logo in colours from tokens.ts, which are the SVG’s', () => {
  expect(readFileSync(join(__dirname, 'logo.tsx'), 'utf8')).not.toMatch(/#[0-9A-Fa-f]{3,8}(?![0-9A-Za-z])/);
  expect(logo).toEqual({ ground: paintOf('ground'), hanger: paintOf('hanger'), sun: paintOf('sun'), rays: paintOf('rays') });
});

/* the attributes of the part of assets/logo.svg with this id */
const partOf = (id: string) =>
  Object.fromEntries([...(svg.match(new RegExp('<[a-z]+ id="' + id + '"[^>]*>'))?.[0] ?? '').matchAll(/([a-z-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/* The copy beside the titles is assets/logo.svg without its ground (ADR 0036),
   so the two are one drawing: each part's shape and stroke are the SVG's. */
it('draws the SVG’s own hanger, sun and rays, and no ground', async () => {
  await render(<Logo />);
  type Drawn = { type: string; props: Record<string, unknown>; children: (Drawn | string)[] | null };
  const all = (n: Drawn | string): Drawn[] => (typeof n === 'string' ? [] : [n, ...(n.children ?? []).flatMap(all)]);
  const parts = all(screen.toJSON() as unknown as Drawn);
  const paths = parts.filter((n) => n.type === 'RNSVGPath').map((n) => [n.props.d, n.props.strokeWidth]);
  const circles = parts.filter((n) => n.type === 'RNSVGCircle').map((n) => [n.props.cx, n.props.cy, n.props.r].map(Number));
  const [hanger, sun, rays] = [partOf('hanger'), partOf('sun'), partOf('rays')];
  expect(paths).toEqual([
    [hanger.d, Number(hanger['stroke-width'])],
    [rays.d, Number(rays['stroke-width'])],
  ]);
  expect(circles).toEqual([[sun.cx, sun.cy, sun.r].map(Number)]);
  expect(parts.some((n) => n.type === 'RNSVGRect')).toBe(false);
});
