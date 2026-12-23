import type { CloudDoc, GarmentWrite } from '../cloud';

/* THE STAND-IN EVERY TEST GETS FOR cloud.ts (jest.setup.ts): one phone's
   garment documents held in memory, emptied before each test
   (jest.setupAfterEnv.ts). A test reaches it through
   jest.requireMock('…/lib/cloud').fake, which is the same instance the store
   imports. Like a Firestore batch, a commit lands whole or not at all.

   A failure is one of the two cloud.ts tells apart: 'offline' is Firestore that
   cannot be reached, which fails as Unreachable, and 'refused' is Firestore
   refusing, which fails as it came. */
export class Unreachable extends Error {}

type Failure = 'offline' | 'refused';
const docs = new Map<string, Record<string, unknown>>();
const commits: GarmentWrite[][] = [];
const readsToFail: Failure[] = [];
const writesToFail: Failure[] = [];
let offline = false;

function failIfAsked(queue: Failure[]): void {
  const failure = offline ? 'offline' : queue.shift();
  if (failure === 'offline') throw new Unreachable('offline');
  if (failure === 'refused') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const fake = {
  docs,
  /* every batch committed, in order, as the store handed it over */
  commits,
  failNextRead: (how: Failure) => void readsToFail.push(how),
  failNextWrite: (how: Failure) => void writesToFail.push(how),
  /* every read and write fails as unreachable until goOnline or reset, as with
     no network, and the documents stay as they were */
  goOffline: () => void (offline = true),
  goOnline: () => void (offline = false),
  reset: () => {
    docs.clear();
    commits.length = 0;
    readsToFail.length = 0;
    writesToFail.length = 0;
    offline = false;
  },
};

export const startCloud = jest.fn(async () => 'test-phone');

export async function readGarments(): Promise<CloudDoc[]> {
  failIfAsked(readsToFail);
  return [...docs].map(([id, data]) => ({ id, data: copy(data) }));
}

export async function commitGarments(writes: GarmentWrite[]): Promise<void> {
  failIfAsked(writesToFail);
  if (writes.some((w) => w.op === 'update' && !docs.has(w.id))) throw new Error('not-found');
  /* Firestore refuses a field left undefined, and JSON would drop it unseen */
  if (writes.some((w) => w.op !== 'delete' && Object.values(w.data).includes(undefined))) throw new Error('invalid-argument');
  for (const w of writes) {
    if (w.op === 'set') docs.set(w.id, copy(w.data));
    else if (w.op === 'delete') docs.delete(w.id);
    else {
      const next = { ...docs.get(w.id), ...copy(w.data) };
      for (const field of w.remove) delete next[field];
      docs.set(w.id, next);
    }
  }
  commits.push(copy(writes));
}
