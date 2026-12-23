import { Directory, File, Paths } from 'expo-file-system';

import { drawAgain, drawnAs, HEAD, headOf, kindOf } from './pictureFile';

/* THE COPY A SHARE SENDS (ADR 0045). The kept files are named for the app,
   "g7-000000000000123.png", which would tell whoever receives one the
   garment's id and when it was photographed, so the sheet is handed a copy
   named as the person named the garment, and the kept file is never touched.
   The copy is drawn again from the picture's pixels (src/lib/pictureFile.ts),
   so none of the photograph's EXIF goes with it, as whatever the phone can
   draw: a PNG where the picture can hold a see-through part, a JPEG at 0.92
   where it cannot (ADR 0046). Its extension is read from its
   own first bytes.

   A COPY IS NEVER DELETED WHILE AN APP IT WENT TO MAY STILL READ IT (ADR
   0047). Quick Share, Bluetooth or an upload can read it long after the sheet
   closes and the editor with it, so each share's copy is made in a folder of
   its own, named for the moment it was made, and only a folder more than a
   day old is swept away, at each share and as the app opens. The folders are
   in the cache, whose whole tree expo-sharing's Android FileProvider serves
   (its sharing_provider_paths.xml names cache-path "."). */
const root = () => new Directory(Paths.cache, 'shared');
const DAY = 24 * 60 * 60 * 1000;
/* two shares in one millisecond still get a folder each */
let made = 0;

/* what a file name cannot hold on a phone or on a computer it may reach */
const UNSAFE = /[\\/:*?"<>|\p{Cc}]/gu;
/* counted in characters as a person sees them, so a cut never halves a flag
   or an emoji joined from several; and in bytes, since a file name holds 255
   on both phones and one joined emoji can take eighteen */
const LONGEST = 80;
const MOST_BYTES = 200;

function bytesOf(text: string): number {
  let n = 0;
  for (const ch of Array.from(text)) {
    const at = ch.codePointAt(0) ?? 0;
    n += at < 0x80 ? 1 : at < 0x800 ? 2 : at < 0x10000 ? 3 : 4;
  }
  return n;
}

function cut(text: string): string {
  let kept = '';
  let bytes = 0;
  for (const one of graphemesOf(text).slice(0, LONGEST)) {
    bytes += bytesOf(one);
    if (bytes > MOST_BYTES) break;
    kept += one;
  }
  return kept;
}

/* WHAT A PERSON SEES AS ONE CHARACTER (ADR 0046). Hermes has no
   Intl.Segmenter, so this is Unicode's rule cut down to what a name holds: a
   character takes on the combining marks, variation selectors, skin tones and
   tag characters after it, a zero-width joiner and the character after that,
   and two regional indicators make one flag. */
const EXTENDS = /^[\p{M}\u{200D}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]$/u;
const REGIONAL = /^[\u{1F1E6}-\u{1F1FF}]$/u;

export function graphemesOf(text: string): string[] {
  const out: string[] = [];
  let joined = false;
  for (const ch of Array.from(text)) {
    const last = out[out.length - 1];
    const flagHalf = last !== undefined && REGIONAL.test(last) && REGIONAL.test(ch);
    if (last !== undefined && (joined || EXTENDS.test(ch) || flagHalf)) out[out.length - 1] = last + ch;
    else out.push(ch);
    joined = ch === '\u{200D}';
  }
  return out;
}

/* names Windows keeps for devices, with or without an extension after them: a
   file so named cannot be opened or saved there, so it gets a suffix */
const DEVICE = /^(con|conin[$]|conout[$]|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=[.]|$)/i;

export type Named = { name: string; category: string };

export function fileNameFor({ name, category }: Named): string {
  const spaced = name.replace(UNSAFE, ' ').replace(/\s+/g, ' ');
  const clean = cut(spaced).replace(/^[\s.]+|[\s.]+$/g, '');
  return (clean || category).replace(DEVICE, '$1_');
}

function discard(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    /* the cache is the phone's to clear */
  }
}

export async function stageSharedCopy(uri: string, garment: Named, now = Date.now()): Promise<string | null> {
  const kept = new File(uri);
  if (!kept.exists) return null;
  sweepSharedCopies(now);
  const drawn = new File(await drawAgain(uri, drawnAs(headOf(kept, HEAD))));
  const kind = kindOf(headOf(drawn));
  if (!kind) {
    discard(drawn);
    return null;
  }
  const dir = new Directory(root(), now + '-' + made++);
  dir.create({ intermediates: true, idempotent: true });
  const copy = new File(dir, fileNameFor(garment) + '.' + kind);
  try {
    await drawn.move(copy);
  } catch (failed) {
    discard(drawn);
    throw failed;
  }
  return copy.uri;
}

/* a path with no slash at its end: on a phone a folder's uri ends in one and a
   file's does not, so paths are compared bare */
const bare = (uri: string) => uri.replace(/[/]+$/, '');

/* a share's own folder, as stageSharedCopy names it: the moment, a dash, a count */
const STAGED = /^[0-9]+-[0-9]+$/;

/* A copy whose sheet never opened, its editor closed while it was made, is
   nobody's to read, so its folder goes at once. Only a share's own folder,
   named as a share names it, directly inside the shared folder, is ever
   removed. The files module reads a uri as a URL, which resolves ".", ".."
   and their encoded forms only after this has read it as text (ADR 0047), so
   the folder it resolves is held to the same folder before it is removed. */
export function removeSharedCopy(copy: string): void {
  try {
    const top = bare(root().uri);
    const folder = bare(copy).slice(0, bare(copy).lastIndexOf('/'));
    const name = folder.slice(top.length + 1);
    if (!folder.startsWith(top + '/') || !STAGED.test(name)) return;
    const dir = new Directory(folder);
    if (bare(dir.uri) !== top + '/' + name) return;
    if (dir.exists) dir.delete();
  } catch {
    /* the sweep takes it after a day */
  }
}

/* A folder's age is the moment in its name. Anything else in the shared
   folder, a copy left loose by an older build, carries no time and goes. One
   that cannot be removed now stops none of the rest. */
export function sweepSharedCopies(now = Date.now()): void {
  let entries: (File | Directory)[] = [];
  try {
    const dir = root();
    if (dir.exists) entries = dir.list();
  } catch {
    /* swept at the next share or launch */
  }
  for (const entry of entries) {
    try {
      const at = Number((bare(entry.uri).split('/').pop() ?? '').split('-')[0]);
      if (!(entry instanceof Directory) || !(at > now - DAY)) entry.delete();
    } catch {
      /* what cannot be swept now goes at the next share or launch */
    }
  }
}
