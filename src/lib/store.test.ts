import AsyncStorage from '@react-native-async-storage/async-storage';

import { sampleCloset as sample } from './sample';
import { loadCloset, resetCloset, sendKeptChanges, updateCloset, type Garment } from './store';

/* Firestore is the in-memory stand-in for cloud.ts (jest.setup.ts), emptied
   before each test. A document is what Firestore holds: the garment without
   its id, which is the document's, and with `addedAt`. */
const { fake } = jest.requireMock<typeof import('./__mocks__/cloud')>('./cloud');

const coat: Garment = { id: 'g1', name: 'Navy overcoat', category: 'Outerwear', warmth: 'Warmest', style: 'Everyday' };
const trousers: Garment = { id: 'g3', name: 'Charcoal trousers', category: 'Bottoms', warmth: 'Mid-season' };
const beanie: Garment = { id: 'g5', name: 'Charcoal beanie', category: 'Accessories' };
const add = (g: Garment) => (garments: Garment[]) => [...garments, g];
/* when a garment was added, as Firestore keeps it */
const [first, second, third] = [1, 2, 3];
const later = Date.now() + 60_000;
/* `addedAt` null leaves it out */
const put = ({ id, ...fields }: Record<string, unknown>, addedAt: number | null = first) =>
  fake.docs.set(id as string, addedAt === null ? fields : { ...fields, addedAt });

beforeEach(async () => {
  jest.restoreAllMocks();
  await AsyncStorage.clear();
});

describe('loadCloset()', () => {
  it('reads a first run as an empty closet, not a failure', async () => {
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [] });
  });

  it('reads back what was saved', async () => {
    await updateCloset(add(coat));
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat] });
  });

  it('reads the sample closet as a closet', async () => {
    await expect(resetCloset(sample)).resolves.toEqual({ ok: true });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: sample });
  });

  it('reads the garments in the order they were added, whatever order Firestore returns them in', async () => {
    put(trousers, second);
    put(beanie, third);
    put(coat, first);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers, beanie] });
  });

  it.each(['name', 'category', 'warmth'])('reports a garment with no %s as corrupt', async (field) => {
    const garment: Record<string, unknown> = { ...coat };
    delete garment[field];
    put(garment);
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('reports a garment with no time it was added as corrupt, since the closet could not be put in order', async () => {
    put(coat, null);
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('reads an accessory with no warmth, since an accessory may leave it out', async () => {
    put(beanie);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [beanie] });
  });

  it.each([
    ['a category', { category: 'Knitwear' }],
    ['a warmth', { warmth: 'Fleece' }],
    ['a style', { style: 'Formal' }],
  ])('reports %s that is not one of the drawn words as corrupt', async (_what, change) => {
    put({ ...coat, ...change });
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('reads back a favourite', async () => {
    put({ ...coat, favourite: true });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [{ ...coat, favourite: true }] });
  });

  it('reports a favourite that is not a yes or a no as corrupt', async () => {
    put({ ...coat, favourite: 'yes' });
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('reads back a photograph file name', async () => {
    put({ ...coat, photo: 'g1-000000000000001.jpg' });
    await expect(loadCloset()).resolves.toEqual({
      ok: true,
      garments: [{ ...coat, photo: 'g1-000000000000001.jpg' }],
    });
  });

  it('reports a photograph that is not a string as corrupt', async () => {
    put({ ...coat, photo: 12 });
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('reports Firestore that cannot be read as unreadable', async () => {
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'unreadable' });
  });
});

describe('updateCloset()', () => {
  it('hands each change what is saved now, so two changes at once both land', async () => {
    await Promise.all([updateCloset(add(coat)), updateCloset(add(trousers))]);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
  });

  /* Two adds are two sets that land side by side whatever each read, so it
     takes two changes to one garment to show the second reads the first. */
  it('hands each change what is saved now, so two changes to one garment both land', async () => {
    put(coat);
    const rename = (garments: Garment[]) => garments.map((g) => ({ ...g, name: g.name + ', mended' }));
    await Promise.all([updateCloset(rename), updateCloset(rename)]);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [{ ...coat, name: 'Navy overcoat, mended, mended' }] });
  });

  it('adds a garment as one set, after every garment already there', async () => {
    put(trousers, later);
    await expect(updateCloset(add(coat))).resolves.toEqual({ ok: true, garments: [trousers, coat] });
    expect(fake.commits).toEqual([
      [{ op: 'set', id: 'g1', data: { name: 'Navy overcoat', category: 'Outerwear', warmth: 'Warmest', style: 'Everyday', addedAt: expect.any(Number) } }],
    ]);
    expect(fake.docs.get('g1')!.addedAt).toBeGreaterThan(fake.docs.get('g3')!.addedAt as number);
  });

  it('changes a garment as one update of what changed, and removes what it no longer has', async () => {
    put(coat);
    await updateCloset((garments) => garments.map(({ style: _style, ...g }) => ({ ...g, warmth: 'Warm' as const })));
    expect(fake.commits).toEqual([[{ op: 'update', id: 'g1', data: { warmth: 'Warm' }, remove: ['style'] }]]);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [{ id: 'g1', name: 'Navy overcoat', category: 'Outerwear', warmth: 'Warm' }] });
  });

  it('deletes a garment the change leaves out', async () => {
    put(coat, first);
    put(trousers, second);
    await updateCloset((garments) => garments.filter((g) => g.id !== 'g1'));
    expect(fake.commits).toEqual([[{ op: 'delete', id: 'g1' }]]);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [trousers] });
  });

  it('sends an add, an edit and a delete in one change as one batch', async () => {
    put(coat, first);
    put(trousers, second);
    await updateCloset((garments) => [...garments.filter((g) => g.id !== 'g3').map((g) => ({ ...g, favourite: true })), beanie]);
    expect(fake.commits).toHaveLength(1);
    expect(fake.commits[0].map((w) => [w.op, w.id])).toEqual([
      ['update', 'g1'],
      ['set', 'g5'],
      ['delete', 'g3'],
    ]);
  });

  it('writes nothing when the change changes nothing', async () => {
    put(coat);
    await expect(updateCloset((garments) => garments)).resolves.toEqual({ ok: true, garments: [coat] });
    expect(fake.commits).toEqual([]);
  });

  it('never writes a field it was handed as undefined, which Firestore refuses', async () => {
    await updateCloset(add({ ...beanie, style: undefined, photo: undefined }));
    expect(fake.commits[0]).toEqual([{ op: 'set', id: 'g5', data: { name: 'Charcoal beanie', category: 'Accessories', addedAt: expect.any(Number) } }]);
  });

  it('never writes over a closet it could not read', async () => {
    put({ ...coat, favourite: 'yes' });
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: false, failure: 'corrupt' });
    expect(fake.commits).toEqual([]);
  });

  it('never writes when Firestore cannot be read', async () => {
    fake.failNextRead('refused');
    await expect(updateCloset(add(coat))).resolves.toEqual({ ok: false, failure: 'unreadable' });
    expect(fake.commits).toEqual([]);
  });

  it('reports a write that fails instead of throwing', async () => {
    fake.failNextWrite('refused');
    await expect(updateCloset(add(coat))).resolves.toEqual({ ok: false, failure: 'unwritable' });
    expect(fake.docs.size).toBe(0);
  });

  it('keeps working after a change that throws', async () => {
    await expect(
      updateCloset(() => {
        throw new Error('bug');
      }),
    ).rejects.toThrow('bug');
    await expect(updateCloset(add(coat))).resolves.toEqual({ ok: true, garments: [coat] });
  });
});

describe('resetCloset()', () => {
  it('replaces every garment in one batch, in the order it is given', async () => {
    put(coat, first);
    put(trousers, second);
    await expect(resetCloset([beanie, trousers])).resolves.toEqual({ ok: true });
    expect(fake.commits).toHaveLength(1);
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [beanie, trousers] });
  });

  it('replaces a closet that could not be read', async () => {
    put({ ...coat, favourite: 'yes' });
    put(trousers, null);
    await expect(resetCloset()).resolves.toEqual({ ok: true });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [] });
  });

  it('reports a write that fails instead of throwing', async () => {
    put(coat);
    fake.failNextWrite('refused');
    await expect(resetCloset()).resolves.toEqual({ ok: false });
  });

  it('reports a closet it cannot list, since it would not know what to replace', async () => {
    put(coat);
    fake.failNextRead('refused');
    await expect(resetCloset(sample)).resolves.toEqual({ ok: false });
    expect(fake.commits).toEqual([]);
  });
});

/* THE JS SDK KEEPS NOTHING ACROSS LAUNCHES, so the store keeps the closet it
   last read or wrote on the phone and reads that when Firestore cannot answer
   (ADR 0033). A change offline is made to it, below. */
describe('the closet kept on the phone', () => {
  const COPY = 'wardrobe.closet.copy';

  it('is read when Firestore cannot be reached', async () => {
    put(coat, first);
    put(trousers, second);
    await loadCloset();
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
  });

  it('is the closet as last changed, not only as last read', async () => {
    await updateCloset(add(coat));
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat] });
  });

  it('is the sample closet once it has been put in', async () => {
    await resetCloset(sample);
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: sample });
  });

  it('never stands in for a closet Firestore holds but cannot read', async () => {
    put(coat);
    await loadCloset();
    put({ ...coat, favourite: 'yes' });
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
  });

  it('stays as it was when a write is refused', async () => {
    put(coat);
    await loadCloset();
    fake.failNextWrite('refused');
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: false, failure: 'unwritable' });
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat] });
  });

  it('counts as no copy when it cannot be read', async () => {
    put(coat);
    await loadCloset();
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'unreadable' });
  });

  it.each([
    ['not JSON', '{not json'],
    ['from an unknown version', JSON.stringify({ version: 99, garments: [coat] })],
    ['holding a garment that is not one', JSON.stringify({ version: 1, garments: [{ ...coat, favourite: 'yes' }] })],
  ])('counts as no copy when it is %s', async (_what, raw) => {
    await AsyncStorage.setItem(COPY, raw);
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'unreadable' });
  });

  it('leaves a closet saved on the phone before Firebase alone, and never reads it', async () => {
    const before = JSON.stringify({ version: 1, garments: [coat] });
    await AsyncStorage.setItem('wardrobe.closet', before);
    fake.failNextRead('offline');
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'unreadable' });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [] });
    await expect(AsyncStorage.getItem('wardrobe.closet')).resolves.toBe(before);
  });

  it('does not stop Firestore being read when it cannot be written', async () => {
    put(coat);
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat] });
  });
});

/* A CHANGE MADE WHILE FIRESTORE CANNOT BE REACHED IS KEPT ON THE PHONE AND SENT
   ON THE NEXT CONNECTION (ADR 0033), which is safe only because one phone is
   the only writer of its closet. A refusal is not kept, and neither is a
   change with no copy on the phone to make it to. */
const COPY = 'wardrobe.closet.copy';
const keptCopy = async () => JSON.parse((await AsyncStorage.getItem(COPY)) ?? 'null') as { garments: Garment[]; unsent?: string } | null;

/* the closet read once, so the phone holds its copy, then the network gone */
async function offlineWith(...garments: Garment[]) {
  garments.forEach((g, i) => put(g, i + 1));
  await loadCloset();
  fake.goOffline();
}

/* A relaunch: store.ts loaded afresh, holding nothing in memory, over the same
   phone storage and the same Firestore. */
function relaunched(): typeof import('./store') {
  const storage: unknown = jest.requireMock('@react-native-async-storage/async-storage');
  const cloud: unknown = jest.requireMock('./cloud');
  let store!: typeof import('./store');
  jest.isolateModules(() => {
    jest.doMock('@react-native-async-storage/async-storage', () => storage);
    jest.doMock('./cloud', () => cloud);
    store = jest.requireActual<typeof import('./store')>('./store');
  });
  return store;
}

describe('a change made while Firestore cannot be reached', () => {
  it('is kept on the phone and reported saved', async () => {
    await offlineWith(coat);
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    expect([...fake.docs.keys()]).toEqual(['g1']);
  });

  it('is kept when Firestore was read but the write ran out of time', async () => {
    put(coat);
    fake.failNextWrite('offline');
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    fake.goOffline();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
  });

  it('puts the sample closet in on the phone, and reports it saved', async () => {
    await offlineWith(coat);
    await expect(resetCloset(sample)).resolves.toEqual({ ok: true });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: sample });
  });

  it.each([
    ['read', () => fake.failNextRead('refused'), 'unreadable'],
    ['write', () => fake.failNextWrite('refused'), 'unwritable'],
  ])('is not kept when Firestore refuses the %s', async (_what, refuse, failure) => {
    put(coat);
    await loadCloset();
    refuse();
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: false, failure });
    refuse();
    await expect(resetCloset(sample)).resolves.toEqual({ ok: false });
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat] });
    fake.goOffline();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat] });
  });

  it('fails with no copy on the phone, since there is no closet to change', async () => {
    put(coat);
    fake.goOffline();
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: false, failure: 'unreadable' });
    await expect(resetCloset(sample)).resolves.toEqual({ ok: false });
    await expect(AsyncStorage.getItem(COPY)).resolves.toBeNull();
  });

  it('fails when it cannot be kept on the phone either, rather than saying it saved', async () => {
    await offlineWith(coat);
    /* Once at a time: AsyncStorage's stand-in is a mock already, so a spy on it
       is that mock and is not restored after the test. */
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
    await expect(updateCloset(add(trousers))).resolves.toEqual({ ok: false, failure: 'unwritable' });
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
    await expect(resetCloset(sample)).resolves.toEqual({ ok: false });
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat] });
  });

  it('is still kept, and still sent, after the app is closed and opened again', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    const store = relaunched();
    await expect(store.loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    fake.goOnline();
    await expect(relaunched().loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    expect([...fake.docs.keys()]).toEqual(['g1', 'g3']);
  });
});

describe('changes kept on the phone', () => {
  it('are sent by the next call that reaches Firestore, before it reads', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    expect(fake.commits).toEqual([
      [{ op: 'set', id: 'g3', data: { name: 'Charcoal trousers', category: 'Bottoms', warmth: 'Mid-season', addedAt: expect.any(Number) } }],
    ]);
  });

  it('are sent with the next change, in one batch', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    await expect(updateCloset(add(beanie))).resolves.toEqual({ ok: true, garments: [coat, trousers, beanie] });
    expect(fake.commits.map((batch) => batch.map((w) => [w.op, w.id]))).toEqual([
      [
        ['set', 'g3'],
        ['set', 'g5'],
      ],
    ]);
  });

  it('join with later changes made offline, and go in one batch', async () => {
    await offlineWith(coat, trousers);
    await updateCloset(add(beanie));
    await updateCloset((garments) => garments.filter((g) => g.id !== 'g1'));
    fake.goOnline();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [trousers, beanie] });
    expect(fake.commits.map((batch) => batch.map((w) => [w.op, w.id]))).toEqual([
      [
        ['set', 'g5'],
        ['delete', 'g1'],
      ],
    ]);
  });

  it.each([
    ['refused', () => fake.failNextWrite('refused')],
    ['offline', () => fake.failNextWrite('offline')],
    ['unreadable', () => fake.failNextRead('refused')],
  ])('are never replaced by a read from Firestore while unsent (%s)', async (_how, fail) => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    fail();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [coat, trousers] });
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat, trousers], unsent: 'changes' });
  });

  it('keep their mark until the batch has landed, and lose it then', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    const cloud = jest.requireMock<typeof import('./__mocks__/cloud')>('./cloud');
    const commit = cloud.commitGarments;
    const markWhileSending: unknown[] = [];
    jest.spyOn(cloud, 'commitGarments').mockImplementation(async (writes) => {
      markWhileSending.push((await keptCopy())?.unsent);
      return commit(writes);
    });
    await loadCloset();
    expect(markWhileSending).toEqual(['changes']);
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat, trousers] });
  });

  it('keep their mark when sending fails offline, and go on the next call', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    fake.failNextWrite('offline');
    await loadCloset();
    expect([...fake.docs.keys()]).toEqual(['g1']);
    await expect(keptCopy()).resolves.toEqual(expect.objectContaining({ unsent: 'changes' }));
    await loadCloset();
    expect([...fake.docs.keys()]).toEqual(['g1', 'g3']);
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat, trousers] });
  });

  it('that Firestore refuses stay kept, and a later change fails as a refusal does', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    fake.failNextWrite('refused');
    await expect(updateCloset(add(beanie))).resolves.toEqual({ ok: false, failure: 'unwritable' });
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat, trousers], unsent: 'changes' });
    await expect(updateCloset(add(beanie))).resolves.toEqual({ ok: true, garments: [coat, trousers, beanie] });
    expect([...fake.docs.keys()]).toEqual(['g1', 'g3', 'g5']);
  });

  it('are not sent over a closet Firestore holds but cannot read, which is reported', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    put({ ...coat, favourite: 'yes' });
    await expect(loadCloset()).resolves.toEqual({ ok: false, failure: 'corrupt' });
    expect(fake.commits).toEqual([]);
    await expect(keptCopy()).resolves.toEqual(expect.objectContaining({ unsent: 'changes' }));
  });

  it('send the sample closet put in offline as the replace it was, over whatever is there', async () => {
    await offlineWith(coat, trousers);
    await resetCloset([beanie, trousers]);
    fake.goOnline();
    put({ ...coat, favourite: 'yes' });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [beanie, trousers] });
    expect([...fake.docs.keys()].sort()).toEqual(['g3', 'g5']);
  });

  it('a change offline after the sample closet joins its replace', async () => {
    await offlineWith(coat);
    await resetCloset([trousers]);
    await updateCloset(add(beanie));
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [trousers, beanie], unsent: 'replace' });
    fake.goOnline();
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [trousers, beanie] });
    expect([...fake.docs.keys()].sort()).toEqual(['g3', 'g5']);
  });

  it('are given up for the sample closet put in online, which replaces them', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    await expect(resetCloset([beanie])).resolves.toEqual({ ok: true });
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [beanie] });
    await expect(loadCloset()).resolves.toEqual({ ok: true, garments: [beanie] });
  });

  it('are sent on their own when asked, as the app does on coming to the front', async () => {
    await offlineWith(coat);
    await updateCloset(add(trousers));
    fake.goOnline();
    await sendKeptChanges();
    expect([...fake.docs.keys()]).toEqual(['g1', 'g3']);
    await expect(keptCopy()).resolves.toEqual({ version: 1, garments: [coat, trousers] });
  });

  it('when there are none, asking sends nothing and reads nothing', async () => {
    put(coat);
    await loadCloset();
    const cloud = jest.requireMock<typeof import('./__mocks__/cloud')>('./cloud');
    const read = jest.spyOn(cloud, 'readGarments');
    await sendKeptChanges();
    expect(read).not.toHaveBeenCalled();
    expect(fake.commits).toEqual([]);
  });
});
