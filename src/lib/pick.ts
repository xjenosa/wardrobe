import AsyncStorage from '@react-native-async-storage/async-storage';

import empty from '../../fixtures/pick-empty.json';
import nothingFits from '../../fixtures/pick-nothing-fits.json';
import day from '../../fixtures/pick.json';
import { dayOf } from './day';
import type { Category, Units, Vibe, Warmth } from './words';

/* The contract in README.md. The app sends words, never what a garment is worth
   (ADR 0002, ADR 0020), and the service decides what to wear and what to say
   about the day (ADR 0019). Nothing in this file decides anything: it carries
   the request out and the answer back (AGENTS.md, rule 1). `Weather` is the
   day as one summary, the request's older shape, still answered but with no
   hours covered (ADR 0038). */
export type Weather = {
  lowC: number;
  highC: number;
  feelsLowC: number;
  feelsHighC: number;
  /* the forecast's own WMO weather code; the words Today prints for it are the
     app's, and the service never reads a word for the sky */
  code: number;
  windKph: number;
  humidity: number;
};

/* A garment as it crosses the wire: what it is, in words, and never what the
   person calls it. No plate draws a reason that could name it, so its name
   stays on the phone (ADR 0019). */
export type PickGarment =
  | { id: string; category: Exclude<Category, 'Accessories'>; warmth: Warmth }
  | { id: string; category: 'Accessories'; warmth?: Warmth };

/* One hour of the forecast as it crosses the wire. Every time in the contract,
   `at`, `now` and both ends of `covers`, is the place's wall clock written
   "2026-01-08T09:00", with no offset, so no time zone is sent. */
export type PickHour = {
  at: string;
  tempC: number;
  feelsC: number;
  code: number;
  precipChance: number;
  precipMm: number;
  windKph: number;
  humidity: number;
};

/* THE DAY GOES OUT AS ITS HOURS, with the time it is asked (ADR 0038). `now`
   is sent on its own because a kept forecast starts at the hour it was
   fetched, earlier than now, and the stretch the answer covers starts at the
   hour `now` falls in. `hours` runs oldest first and holds that hour. A
   request with `weather` instead is the older shape. */
type TheDay =
  | { now: string; hours: PickHour[]; weather?: undefined }
  | { weather: Weather; now?: undefined; hours?: undefined };

/* An empty closet is still sent: the day's lines are drawn over it (Fig 10b). */
export type PickRequest = TheDay & { garments: PickGarment[]; vibe: Vibe; units: Units };

/* The part of the day the outfit is picked for, both ends included and both
   an `at` the request sent. One unbroken stretch, never a list; `to` may fall
   on tomorrow's date. It says what the pick is for, never which hours it is
   right for: on a day `fits` is false it still comes (ADR 0038). */
export type Covers = { from: string; to: string };

/* SENTENCES, NOT CODES. Each line is drawn as it comes and left out when it is
   empty. On a day nothing owned suits, `fits` is false, `wear` is the closest
   the closet comes and `dayLine` says so (Fig 09). An answer for an empty
   closet wears nothing, suits no range and covers no hours, and so does one to
   a request with no hours. No answer gives a reason, since no plate draws one
   (ADR 0019). */
export type PickResponse = {
  wear: string[];
  suitsC: { lowC: number; highC: number } | null;
  covers: Covers | null;
  dayLine: string;
  takeLine: string;
  fits: boolean;
};

/* A FAILURE IS A VALUE, NOT A THROW, so a screen cannot forget the failed state:
   it has to branch on `ok` to reach the answer at all. A failure carries the
   day's last real answer when one is kept for it, and null when none is.
   `noService` is no service address set and a closet the fixtures were not made
   for, which is a state of the build and not a broken answer. */
export type PickFailure = 'network' | 'timeout' | 'status' | 'malformed' | 'noService';

type Asked = { ok: true; response: PickResponse } | { ok: false; failure: PickFailure };

export type PickResult =
  | { ok: true; response: PickResponse }
  | { ok: false; failure: PickFailure; kept: PickResponse | null };

const TIMEOUT_MS = 15000;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isRange = (v: unknown): boolean => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return isNumber(r.lowC) && isNumber(r.highC) && r.lowC <= r.highC;
};

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const isWallClock = (v: unknown): v is string => typeof v === 'string' && WALL_CLOCK.test(v);

/* the fixed width of a wall-clock time is what lets its text order stand for
   its time order */
const isStretch = (v: unknown): boolean => {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return isWallClock(c.from) && isWallClock(c.to) && c.from <= c.to;
};

/* An answer to the older request may leave `covers` out, read as null. */
type Answer = Omit<PickResponse, 'covers'> & { covers?: Covers | null };

/* THE FIXTURES PASS THE SAME CHECK AS THE SERVICE, so the two cannot drift
   apart without a test failing (ADR 0015). */
export function isPickResponse(v: unknown): v is Answer {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  if (!Array.isArray(r.wear) || !r.wear.every((id) => typeof id === 'string')) return false;
  const outfit = r.wear.length > 0;
  const range = outfit ? isRange(r.suitsC) : r.suitsC === null;
  const covers = r.covers ?? null;
  const stretch = covers === null || (outfit && isStretch(covers));
  return (
    range &&
    stretch &&
    typeof r.dayLine === 'string' &&
    typeof r.takeLine === 'string' &&
    typeof r.fits === 'boolean'
  );
}

const coversSent = (request: PickRequest, covers: Covers) => {
  const sent = new Set((request.hours ?? []).map((h) => h.at));
  return sent.has(covers.from) && sent.has(covers.to);
};

/* AN ANSWER NAMES ONLY WHAT IT WAS SENT: garments by id, and the stretch it
   covers by two hours' `at`. One naming anything else is something a screen
   cannot draw, so it fails as malformed rather than reaching one. Two sources
   are read otherwise. A kept answer covers the hours sent when it was asked,
   and a forecast fetched since starts later, so its stretch is not checked
   again. A fixture's stretch was written for the sample day's hours in
   src/lib/forecast/fixture.json, so on any other day the fixture covers no
   hours and Weather shows its dash, rather than the app moving the stretch
   onto today, which would be choosing it (AGENTS.md, rule 1). */
type Source = 'service' | 'kept' | 'fixture';
function accept(request: PickRequest, body: unknown, source: Source): Asked {
  const sent = new Set(request.garments.map((g) => g.id));
  if (!isPickResponse(body) || !body.wear.every((id) => sent.has(id))) return { ok: false, failure: 'malformed' };
  const covers = body.covers ?? null;
  if (covers === null || source === 'kept' || coversSent(request, covers)) {
    return { ok: true, response: { ...body, covers } };
  }
  return source === 'fixture' ? { ok: true, response: { ...body, covers: null } } : { ok: false, failure: 'malformed' };
}

/* WITH NO SERVICE ADDRESS, THE ANSWER IS A FIXTURE, which is how every screen is
   built before a service exists (ADR 0021). The answers were made for the
   sample closet in fixtures/closet.json and answer no other, which fails as
   noService, in Celsius whatever the units. An empty closet gets fixtures/pick-empty.json; any
   other gets the day chosen here, fixtures/pick.json until a placeholder or a
   test asks for the day nothing fits. */
export type FixtureDay = 'fits' | 'nothingFits';
let fixtureDay: FixtureDay = 'fits';
export function chooseFixture(next: FixtureDay) {
  fixtureDay = next;
}

/* THE DAY'S LAST REAL ANSWER IS KEPT FOR EACH VIBE, AND ONLY FOR THAT DAY AND
   THAT CLOSET: its lines describe that day's weather, its outfit, or its finding
   that nothing fits, describes the closet it was asked about, and both answer
   the vibe asked for (ADR 0021). After a failed ask it comes back beside the
   failure only if it was made today for the same closet, garment for garment,
   in the same units, since its sentences print degrees, and for the same vibe.
   A fixture is never kept, so one can never stand in for a failure. One kept
   before vibes were, a single answer with no vibe, is never handed back. */
const KEPT = 'wardrobe.lastAnswer';
type Kept = { day?: unknown; closet?: unknown; units?: unknown; response?: unknown };

/* a closet as one string, whatever order its garments come in, read as it was
   sent: a garment's name is left out, since the answer never heard it and a
   renamed garment gets the same answer */
const closetOf = (garments: unknown): string | null =>
  Array.isArray(garments)
    ? garments.map((g: Partial<PickGarment>) => JSON.stringify([g.id, g.category, g.warmth ?? null])).sort().join('\n')
    : null;

/* the kept answers by vibe, or none when what is kept is not that */
async function keptByVibe(): Promise<Partial<Record<Vibe, Kept>>> {
  const raw = await AsyncStorage.getItem(KEPT);
  const saved = raw === null ? null : (JSON.parse(raw) as unknown);
  return typeof saved === 'object' && saved !== null && !('day' in saved) ? (saved as Partial<Record<Vibe, Kept>>) : {};
}

async function keep(request: PickRequest, response: PickResponse, now: Date) {
  let others: Partial<Record<Vibe, Kept>> = {};
  try {
    others = await keptByVibe();
  } catch {
    /* what cannot be read is written over: this answer is the newest */
  }
  try {
    const entry = { day: dayOf(now), closet: closetOf(request.garments), units: request.units, response };
    await AsyncStorage.setItem(KEPT, JSON.stringify({ ...others, [request.vibe]: entry }));
  } catch {
    /* a kept answer is a courtesy; failing to keep one fails nothing */
  }
}

async function kept(request: PickRequest, now: Date): Promise<PickResponse | null> {
  try {
    const saved = (await keptByVibe())[request.vibe];
    if (!saved || saved.day !== dayOf(now) || saved.closet !== closetOf(request.garments)) return null;
    if (saved.units !== request.units) return null;
    const still = accept(request, saved.response, 'kept');
    return still.ok ? still.response : null;
  } catch {
    return null;
  }
}

/* EXPO_PUBLIC_PICK_URL is the service's base address. Expo builds it into the
   app, so it is public by construction and never a secret. */
export const hasService = () => Boolean(process.env.EXPO_PUBLIC_PICK_URL);

export async function pick(
  request: PickRequest,
  {
    url = process.env.EXPO_PUBLIC_PICK_URL,
    timeoutMs = TIMEOUT_MS,
    now = () => new Date(),
  }: { url?: string; timeoutMs?: number; now?: () => Date } = {},
): Promise<PickResult> {
  if (!url) {
    const fixture = request.garments.length === 0 ? empty : fixtureDay === 'fits' ? day : nothingFits;
    const answered = accept(request, fixture, 'fixture');
    return answered.ok ? answered : { ok: false, failure: 'noService', kept: null };
  }
  const asked = await ask(request, url, timeoutMs);
  if (asked.ok) {
    await keep(request, asked.response, now());
    return asked;
  }
  return { ...asked, kept: await kept(request, now()) };
}

/* ONLY WHAT README.md NAMES CROSSES THE WIRE. A screen may hand pick() the
   closet as it is saved, which also carries what stays on the phone: a
   garment's name (ADR 0019), its style, whether it is a favourite
   (ADR 0027), and its photograph (ADR 0028). A screen may hand it the
   forecast's own hours too, which carry more than the contract asks for. */
const garmentOnTheWire = ({ id, category, warmth }: PickGarment) => ({ id, category, warmth });
const hourOnTheWire = ({ at, tempC, feelsC, code, precipChance, precipMm, windKph, humidity }: PickHour) => ({
  at,
  tempC,
  feelsC,
  code,
  precipChance,
  precipMm,
  windKph,
  humidity,
});
const onTheWire = (request: PickRequest) => ({
  ...(request.hours ? { now: request.now, hours: request.hours.map(hourOnTheWire) } : { weather: request.weather }),
  garments: request.garments.map(garmentOnTheWire),
  vibe: request.vibe,
  units: request.units,
});

async function ask(request: PickRequest, url: string, timeoutMs: number): Promise<Asked> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cut = (): Asked => ({ ok: false, failure: controller.signal.aborted ? 'timeout' : 'network' });
  try {
    let response: Response;
    try {
      response = await fetch(url.replace(/\/+$/, '') + '/pick', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(onTheWire(request)),
        signal: controller.signal,
      });
    } catch {
      return cut();
    }
    if (!response.ok) return { ok: false, failure: 'status' };

    /* Read as text first: a body that stops arriving is the network, a body
       that arrives but is not JSON is the service. */
    let text: string;
    try {
      text = await response.text();
    } catch {
      return cut();
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, failure: 'malformed' };
    }
    return accept(request, body, 'service');
  } finally {
    clearTimeout(timer);
  }
}
