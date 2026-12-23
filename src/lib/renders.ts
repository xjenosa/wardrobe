import { Directory, File, Paths } from 'expo-file-system';

import { render, type ImageFailure, type Picture } from './images';
import type { Category } from './words';

/* THE PICTURES OF AN OUTFIT WORN, KEPT IN THE APP'S DOCUMENTS (ADR 0042), so the
   same outfit on the same person is drawn once and never paid for again: going
   back to an outfit, opening Today offline and relaunching all find the one
   already made. A picture is filed under its key, `pictureKey`, made from what
   it was drawn from: the reference photo's and each garment's photograph's file
   name, and each garment's category, which its prompt names. A file name is new
   for every photograph taken, so a new photograph of either is a new picture,
   and it holds no folder, so a phone that moves the app's documents, as iOS
   does, still finds every picture. Each costs the person, on their own OpenAI
   key (ADR 0043).

   THE EIGHT LAST USED ARE KEPT, and the one used longest ago goes when a ninth
   comes, since a day has a handful of outfits at most and pictures are large.
   Used is drawn on Today, not made: a picture made first and shown every day
   is never the one dropped and paid for again. An index beside the pictures
   says when each was last used; a picture it does not name is no picture, and
   a file it does not name is cleared away when the next picture is kept.

   A PICTURE GOES WITH ITS PHOTOGRAPHS. The index also names the photographs
   each was drawn from, so removing the reference photo, or a garment or its
   photograph, removes every picture drawn from it: none can be drawn again. */
const folder = () => new Directory(Paths.document, 'renders');
const KEEP = 8;
const INDEX = 'index.json';

const fileName = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

export const pictureKey = (personUri: string, garments: { uri: string; category: Category }[]) =>
  JSON.stringify([fileName(personUri), garments.map((g) => [fileName(g.uri), g.category])]);

/* a key as a file name: djb2, as 32 bits in base 36 */
function nameOf(key: string): string {
  let hash = 5381;
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

type Entry = { file: string; used: number; from?: string[] };
type Index = Record<string, Entry>;

/* Never throws: an index that cannot be read is an empty one. */
function readIndex(dir: Directory): Index {
  try {
    const file = new File(dir, INDEX);
    if (!file.exists) return {};
    const read = JSON.parse(file.textSync()) as unknown;
    if (typeof read !== 'object' || read === null) return {};
    return Object.fromEntries(
      Object.entries(read).filter(([, e]) => typeof e?.file === 'string' && typeof e?.used === 'number'),
    ) as Index;
  } catch {
    return {};
  }
}

function writeIndex(dir: Directory, index: Index) {
  const file = new File(dir, INDEX);
  if (!file.exists) file.create();
  file.writeSync(JSON.stringify(index));
}

export function loadRender(key: string): string | null {
  try {
    const dir = folder();
    if (!dir.exists) return null;
    const entry = readIndex(dir)[nameOf(key)];
    if (!entry) return null;
    const file = new File(dir, entry.file);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/* A kept picture drawn on screen now, so it is the last one dropped. */
export function touchRender(key: string, now = Date.now()) {
  try {
    const dir = folder();
    if (!dir.exists) return;
    const index = readIndex(dir);
    const entry = index[nameOf(key)];
    if (!entry || entry.used >= now) return;
    writeIndex(dir, { ...index, [nameOf(key)]: { ...entry, used: now } });
  } catch {
    /* a use not written only brings the picture's turn to go sooner */
  }
}

/* Never throws: what cannot be removed now goes when it is dropped. */
export function forgetRenders(photoNames: string[]) {
  try {
    const dir = folder();
    if (!dir.exists || photoNames.length === 0) return;
    const index = readIndex(dir);
    const names = new Set(photoNames.map(fileName));
    const gone = Object.entries(index).filter(([, e]) => (e.from ?? []).some((n) => names.has(n)));
    if (gone.length === 0) return;
    for (const [hash, e] of gone) {
      delete index[hash];
      const file = new File(dir, e.file);
      if (file.exists) file.delete();
    }
    writeIndex(dir, index);
  } catch {
    /* a picture left behind costs space, and can never be drawn again */
  }
}

export async function keepRender(
  key: string,
  picture: Picture,
  now = Date.now(),
  from: string[] = [],
): Promise<{ ok: true; uri: string } | { ok: false }> {
  const dir = folder();
  const name = nameOf(key) + '.' + (picture.type === 'png' ? 'png' : 'jpg');
  const file = new File(dir, name);
  try {
    if (!dir.exists) dir.create();
    if (!file.exists) file.create();
    await file.write(picture.data, { encoding: 'base64' });
    const index: Index = { ...readIndex(dir), [nameOf(key)]: { file: name, used: now, from: from.map(fileName) } };
    const gone = Object.entries(index)
      .sort(([, a], [, b]) => b.used - a.used)
      .slice(KEEP);
    for (const [hash] of gone) delete index[hash];
    writeIndex(dir, index);
    try {
      const named = new Set([INDEX, ...Object.values(index).map((e) => e.file)]);
      for (const f of dir.list()) if (f instanceof File && !named.has(fileName(f.uri))) f.delete();
    } catch {
      /* an old picture left behind costs space, not the picture just made */
    }
  } catch {
    try {
      if (file.exists) file.delete();
    } catch {
      /* nothing left to undo */
    }
    return { ok: false };
  }
  return { ok: true, uri: file.uri };
}

/* ONE ASK PER PICTURE AT A TIME. Today asks again whenever it is drawn with a
   new answer, and leaving it does not stop a render already out: the picture is
   kept when it comes, whoever is still looking. Today moving on to another
   outfit does stop it, through `signal`, rather than paying for both. */
type Drawn = { ok: true; uri: string } | { ok: false; failure: ImageFailure | 'notKept' };
const out = new Map<string, Promise<Drawn>>();

export function drawOutfit(
  key: string,
  personUri: string,
  garments: { uri: string; category: Category }[],
  signal?: AbortSignal,
): Promise<Drawn> {
  const found = loadRender(key);
  if (found) {
    touchRender(key);
    return Promise.resolve({ ok: true, uri: found });
  }
  const already = out.get(key);
  if (already) return already;
  const asking = render(personUri, garments, { signal })
    .then(async (answer): Promise<Drawn> => {
      if (!answer.ok) return answer;
      const kept = await keepRender(key, answer.picture, Date.now(), [personUri, ...garments.map((g) => g.uri)]);
      return kept.ok ? kept : { ok: false, failure: 'notKept' };
    })
    .finally(() => out.delete(key));
  out.set(key, asking);
  return asking;
}
