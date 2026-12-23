import AsyncStorage from '@react-native-async-storage/async-storage';

import { commitGarments, readGarments, Unreachable, type CloudDoc, type GarmentWrite } from './cloud';
import type { PickGarment } from './pick';
import { hasGarmentWords, isOneOf, vibes, type Vibe } from './words';

/* A garment as the closet keeps it: what crosses the wire (README.md), in the
   words Fig 18 draws (ADR 0020), and what is never sent, its name (ADR 0019),
   its style, whether it is a favourite (ADR 0027), and the photograph's file
   name (ADR 0028). A track that needs another field adds it here, and to
   firestore.rules, which refuses a garment with a field it does not list, by
   pull request to Max, so there is one shape that every screen saves and reads.

   THE CLOSET'S ORDER IS THE ORDER ITS GARMENTS WERE ADDED, newest last: Add
   garment appends and the editor changes a garment where it stands, so Fig
   15's Recently added reads it from the end. Firestore keeps that order as each
   document's `addedAt`, which no screen sees, so a change that moves a garment
   within the list is not kept.

   THE CLOSET IS KEPT IN FIRESTORE (ADR 0033), one document per garment, and
   every Firebase call is in cloud.ts. */
export type Garment = PickGarment & { name: string; style?: Vibe; favourite?: boolean; photo?: string };

/* AN EMPTY CLOSET IS NOT A BROKEN ONE. A first run is `ok` with no garments;
   data that cannot be read is a failure, so the Closet never tells somebody
   they own nothing when it simply could not read what they own. */
export type LoadFailure = 'unreadable' | 'corrupt';
export type LoadResult = { ok: true; garments: Garment[] } | { ok: false; failure: LoadFailure };

export type UpdateResult = { ok: true; garments: Garment[] } | { ok: false; failure: LoadFailure | 'unwritable' };

export type SaveResult = { ok: true } | { ok: false };

const isGarment = (v: unknown): v is Garment => {
  if (typeof v !== 'object' || v === null) return false;
  const g = v as Record<string, unknown>;
  return (
    typeof g.id === 'string' &&
    typeof g.name === 'string' &&
    hasGarmentWords(g) &&
    (g.style === undefined || isOneOf(vibes, g.style)) &&
    (g.favourite === undefined || typeof g.favourite === 'boolean') &&
    (g.photo === undefined || typeof g.photo === 'string')
  );
};

/* EVERY READ AND WRITE WAITS FOR THE ONE BEFORE IT, so two screens changing
   the closet at once cannot both read the old one and undo each other. A task
   that throws fails its own caller and not the ones queued behind it. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const run = last.then(task);
  last = run.catch(() => undefined);
  return run;
}

/* A garment's document: its fields without the id, which names the document,
   and without any left undefined, which Firestore refuses. */
const fieldsOf = (g: Garment): Record<string, unknown> =>
  Object.fromEntries(Object.entries(g).filter(([key, value]) => key !== 'id' && value !== undefined));

const addedAtOf = (d: CloudDoc) => d.data.addedAt;
const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/* Inside the store, Firestore that cannot be reached is told from Firestore
   that refuses (cloud.ts), so that a change can be kept for the first. A
   screen is shown both as 'unreadable' or 'unwritable', as before. */
type Failure = LoadFailure | 'unwritable' | 'unreachable';
type Read = { ok: true; docs: CloudDoc[]; garments: Garment[] } | { ok: false; failure: LoadFailure | 'unreachable' };
const unreachableOr = <F extends Failure>(error: unknown, failure: F): F | 'unreachable' => (error instanceof Unreachable ? 'unreachable' : failure);

async function read(): Promise<Read> {
  let docs: CloudDoc[];
  try {
    docs = await readGarments();
  } catch (error) {
    return { ok: false, failure: unreachableOr(error, 'unreadable') };
  }
  if (!docs.every((d) => typeof addedAtOf(d) === 'number' && Number.isFinite(addedAtOf(d)))) {
    return { ok: false, failure: 'corrupt' };
  }
  docs = [...docs].sort((a, b) => (addedAtOf(a) as number) - (addedAtOf(b) as number));
  const garments = docs.map(({ id, data: { addedAt: _addedAt, ...fields } }) => ({ ...fields, id }));
  if (!garments.every(isGarment)) return { ok: false, failure: 'corrupt' };
  return { ok: true, docs, garments };
}

/* THE CLOSET LAST READ OR WRITTEN IS KEPT ON THE PHONE, since the JS SDK keeps
   nothing across launches, and is read when Firestore cannot be reached, so a
   phone offline still shows what it owns (Fig 08g). Under its own key: a
   closet saved on the phone before Firebase stays where it was and is never
   read. Versioned, so a build that changes the shape can tell an older copy
   from a broken one.

   A CHANGE MADE WHILE FIRESTORE CANNOT BE REACHED IS MADE TO THIS COPY (ADR
   0033), and `unsent` marks it as holding changes Firestore has not taken:
   'changes', sent as a change is, or 'replace', the sample closet put in
   offline, sent as the replace it was. The mark is written in the same item as
   the garments, so neither can be kept without the other. A copy with no mark
   holds nothing Firestore lacks. */
const COPY_KEY = 'wardrobe.closet.copy';
const COPY_VERSION = 1;

type Unsent = 'changes' | 'replace';
type Copy = { garments: Garment[]; unsent?: Unsent };

/* Whether it was kept: a change offline is reported saved only if it was. */
async function keepCopy(garments: Garment[], unsent?: Unsent): Promise<boolean> {
  try {
    await AsyncStorage.setItem(COPY_KEY, JSON.stringify({ version: COPY_VERSION, garments, ...(unsent && { unsent }) }));
    return true;
  } catch {
    /* the copy kept before stays, which is still a closet this phone read */
    return false;
  }
}

async function readCopy(): Promise<Copy | null> {
  try {
    const raw = await AsyncStorage.getItem(COPY_KEY);
    if (raw === null) return null;
    const kept = JSON.parse(raw) as { version?: unknown; garments?: unknown; unsent?: unknown } | null;
    if (!kept || kept.version !== COPY_VERSION || !Array.isArray(kept.garments) || !kept.garments.every(isGarment)) return null;
    if (kept.unsent === undefined) return { garments: kept.garments };
    return kept.unsent === 'changes' || kept.unsent === 'replace' ? { garments: kept.garments, unsent: kept.unsent } : null;
  } catch {
    return null;
  }
}

/* A change offline, made to the copy and reported saved only once it is kept. */
async function keptOffline(garments: Garment[], unsent: Unsent): Promise<UpdateResult> {
  return (await keepCopy(garments, unsent)) ? { ok: true, garments } : { ok: false, failure: 'unwritable' };
}

/* What turns the documents there are into the closet `next`: a set for each
   new garment, added after every garment already there; an update of only the
   fields that changed, naming the ones that went; a delete for each garment
   left out. */
function writesFor(docs: CloudDoc[], next: Garment[]): GarmentWrite[] {
  const saved = new Map(docs.map((d) => [d.id, d.data]));
  const kept = new Set(next.map((g) => g.id));
  let addedAt = Math.max(Date.now(), ...docs.map((d) => (addedAtOf(d) as number) + 1));
  const writes: GarmentWrite[] = [];

  for (const garment of next) {
    const fields = fieldsOf(garment);
    const before = saved.get(garment.id);
    if (!before) {
      writes.push({ op: 'set', id: garment.id, data: { ...fields, addedAt: addedAt++ } });
      continue;
    }
    const { addedAt: _addedAt, ...was } = before;
    const data = Object.fromEntries(Object.entries(fields).filter(([key, value]) => !sameValue(was[key], value)));
    const remove = Object.keys(was).filter((key) => !(key in fields));
    if (Object.keys(data).length || remove.length) writes.push({ op: 'update', id: garment.id, data, remove });
  }
  for (const d of docs) if (!kept.has(d.id)) writes.push({ op: 'delete', id: d.id });
  return writes;
}

/* What replaces every document there is, readable or not, with `garments` in
   their order: a delete for each one left out and a set for each garment. */
function replacing(docs: CloudDoc[], garments: Garment[]): GarmentWrite[] {
  const kept = new Set(garments.map((g) => g.id));
  const addedAt = Date.now();
  return [
    ...docs.filter((d) => !kept.has(d.id)).map((d): GarmentWrite => ({ op: 'delete', id: d.id })),
    ...garments.map((g, i): GarmentWrite => ({ op: 'set', id: g.id, data: { ...fieldsOf(g), addedAt: addedAt + i } })),
  ];
}

/* Makes `garments` the closet in Firestore, in one batch: as a change does,
   over a closet it can read, or as the sample closet does, over whatever is
   there. */
async function send(garments: Garment[], how: Unsent): Promise<{ ok: true } | { ok: false; failure: Failure }> {
  let writes: GarmentWrite[];
  if (how === 'replace') {
    try {
      writes = replacing(await readGarments(), garments);
    } catch (error) {
      return { ok: false, failure: unreachableOr(error, 'unreadable') };
    }
  } else {
    const now = await read();
    if (!now.ok) return now;
    writes = writesFor(now.docs, garments);
  }
  if (!writes.length) return { ok: true };
  try {
    await commitGarments(writes);
    return { ok: true };
  } catch (error) {
    return { ok: false, failure: unreachableOr(error, 'unwritable') };
  }
}

/* CHANGES KEPT ON THE PHONE ARE SENT BEFORE ANYTHING ELSE READS FIRESTORE, by
   loadCloset and updateCloset first of all, so a read can never replace a copy
   holding changes Firestore has not taken. resetCloset replaces them instead.
   Sending the copy makes it the truth there, which is safe only because one
   phone is the only writer of its closet (one anonymous account per phone,
   cloud.ts): nothing can have changed in Firestore that the copy lacks. The
   mark is cleared only once the batch has landed. */
async function sendKept(copy: Copy & { unsent: Unsent }, garments = copy.garments) {
  const sent = await send(garments, copy.unsent);
  if (sent.ok) await keepCopy(garments);
  return sent;
}

/* For the app to call when it comes to the front or the connection returns. */
export function sendKeptChanges(): Promise<void> {
  return inTurn(async () => {
    const copy = await readCopy();
    if (copy?.unsent) await sendKept({ ...copy, unsent: copy.unsent });
  });
}

export function loadCloset(): Promise<LoadResult> {
  return inTurn(async () => {
    const copy = await readCopy();
    if (copy?.unsent) {
      const sent = await sendKept({ ...copy, unsent: copy.unsent });
      if (!sent.ok) return sent.failure === 'corrupt' ? { ok: false, failure: 'corrupt' } : { ok: true, garments: copy.garments };
    }
    const now = await read();
    if (now.ok) {
      await keepCopy(now.garments);
      return { ok: true, garments: now.garments };
    }
    /* a closet Firestore holds but cannot read is reported, never covered over */
    if (now.failure === 'corrupt') return { ok: false, failure: 'corrupt' };
    return copy ? { ok: true, garments: copy.garments } : { ok: false, failure: 'unreadable' };
  });
}

/* A CHANGE IS MADE TO THE CLOSET AS SAVED, NOT TO A SCREEN'S COPY OF IT: the
   change is handed what is saved now, which is the copy on the phone while it
   holds changes not yet sent, and they go together. A closet that could not be
   read is never written over, so a failed read cannot turn into lost garments.
   Firestore that cannot be reached keeps the change on the phone, but only
   over a copy there is: with none there is no closet to change. */
export function updateCloset(change: (garments: Garment[]) => Garment[]): Promise<UpdateResult> {
  return inTurn(async () => {
    const copy = await readCopy();
    if (copy?.unsent) {
      const next = change(copy.garments);
      const sent = await sendKept({ ...copy, unsent: copy.unsent }, next);
      if (sent.ok) return { ok: true, garments: next };
      return sent.failure === 'unreachable' ? keptOffline(next, copy.unsent) : { ok: false, failure: sent.failure };
    }
    const now = await read();
    if (!now.ok) {
      if (now.failure !== 'unreachable') return { ok: false, failure: now.failure };
      return copy ? keptOffline(change(copy.garments), 'changes') : { ok: false, failure: 'unreadable' };
    }
    const next = change(now.garments);
    const writes = writesFor(now.docs, next);
    if (writes.length) {
      try {
        await commitGarments(writes);
      } catch (error) {
        return error instanceof Unreachable ? keptOffline(next, 'changes') : { ok: false, failure: 'unwritable' };
      }
    }
    await keepCopy(next);
    return { ok: true, garments: next };
  });
}

/* Replaces whatever is saved, readable or not. The only way past a closet that
   cannot be read, so it is called on a person's explicit say-so and nowhere
   else. It still has to list what is there, to delete it. Changes kept on the
   phone are not sent first, since this replaces them; offline it is kept as a
   replace, over a copy there is. */
export function resetCloset(garments: Garment[] = []): Promise<SaveResult> {
  return inTurn(async () => {
    const sent = await send(garments, 'replace');
    if (sent.ok) {
      await keepCopy(garments);
      return { ok: true };
    }
    if (sent.failure !== 'unreachable' || !(await readCopy())) return { ok: false };
    return { ok: (await keptOffline(garments, 'replace')).ok };
  });
}
