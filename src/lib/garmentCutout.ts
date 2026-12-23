import { Directory, File, Paths } from 'expo-file-system';

import { keyTurn } from './imageKey';
import { cutout, hasImageService } from './images';

/* A GARMENT'S CUT-OUT, ONE PNG PER PHOTOGRAPH in the app's documents (ADR
   0042), beside the photographs (src/lib/garmentPhoto.ts) and never in the
   closet's record, so nothing about it reaches Firestore. It is named after the
   photograph it was cut from, "g7-000000000000123.png" for
   "g7-000000000000123.jpg": a garment whose photograph changes can never show
   the old one's cut-out, and the name still starts with the garment id, so a
   deleted garment's cut-outs are found by id.

   A cut-out that cannot be read is no cut-out: the photograph stands in, so
   nothing here fails out loud. */
const folder = () => new Directory(Paths.document, 'cutouts');

const baseFor = (photoUri: string) => (photoUri.split('/').pop() ?? '').replace(/[.][a-z0-9]+$/i, '');
const nameFor = (photoUri: string) => baseFor(photoUri) + '.png';

/* A CUT-OUT OPENAI ANSWERED BUT THAT COULD NOT BE USED, an answer that was not
   a PNG cut-out or one the phone could not keep, has been paid for, so its
   photograph is marked tried, an empty file beside the cut-outs, and never
   asked for again (ADR 0042). A new photograph of the garment is asked as
   usual, and the mark goes with the garment like its cut-out. A mark that
   cannot be written leaves the photograph to the next launch, as before. */
const triedFor = (photoUri: string) => new File(folder(), baseFor(photoUri) + '.tried');

function tried(photoUri: string): boolean {
  try {
    return triedFor(photoUri).exists;
  } catch {
    return false;
  }
}

function markTried(photoUri: string) {
  try {
    const dir = folder();
    if (!dir.exists) dir.create();
    const mark = triedFor(photoUri);
    if (!mark.exists) mark.create();
  } catch {
    /* the next launch asks again, which is what a mark saves */
  }
}

export function loadGarmentCutout(photoUri: string | null): string | null {
  if (!photoUri) return null;
  try {
    const dir = folder();
    if (!dir.exists) return null;
    const file = new File(dir, nameFor(photoUri));
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/* Written under another name and moved into place whole, since a cut-out is
   found by its name alone: an editor opened mid-write would draw, and Share
   would send, an empty PNG (ADR 0045). */
export async function keepGarmentCutout(photoUri: string, data: string): Promise<{ ok: true; uri: string } | { ok: false }> {
  const dir = folder();
  const file = new File(dir, nameFor(photoUri));
  const part = new File(dir, nameFor(photoUri) + '.part');
  try {
    if (!dir.exists) dir.create();
    if (!part.exists) part.create();
    await part.write(data, { encoding: 'base64' });
    await part.move(file, { overwrite: true });
    return { ok: true, uri: file.uri };
  } catch {
    try {
      if (part.exists) part.delete();
    } catch {
      /* nothing left to undo */
    }
    return { ok: false };
  }
}

export function removeGarmentCutout(id: string): { ok: boolean } {
  try {
    const dir = folder();
    if (!dir.exists) return { ok: true };
    for (const file of dir.list()) {
      if (file instanceof File && file.uri.includes('/' + id + '-')) file.delete();
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/* EACH PHOTOGRAPH IS SENT TO BE CUT ONCE PER LAUNCH AT MOST, UNDER EACH KEY: a
   cut-out kept is never asked for again, and one that failed waits for the next
   launch rather than being asked on every visit to the closet, since each ask
   costs the person, on their own OpenAI key (ADR 0043). A key changed in You
   starts afresh, so a photograph refused under the old key is asked under the
   new one at once. Asked one at a time, in the closet's order, and marked
   before the ask, so a second call while the first is out skips what it is
   sending. */
const asked = new Set<string>();
let askedUnder = -1;

export async function makeCutouts(
  photos: Record<string, string | null>,
  onMade: (id: string, uri: string) => void = () => {},
): Promise<void> {
  if (!hasImageService()) return;
  if (keyTurn() !== askedUnder) {
    asked.clear();
    askedUnder = keyTurn();
  }
  for (const [id, photoUri] of Object.entries(photos)) {
    if (!photoUri || asked.has(photoUri) || loadGarmentCutout(photoUri) || tried(photoUri)) continue;
    asked.add(photoUri);
    const answer = await cutout(photoUri);
    if (!answer.ok) {
      if (answer.failure === 'malformed') markTried(photoUri);
      continue;
    }
    const kept = await keepGarmentCutout(photoUri, answer.picture.data);
    if (kept.ok) onMade(id, kept.uri);
    else markTried(photoUri);
  }
}
