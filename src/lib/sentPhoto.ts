import { Directory, File, Paths } from 'expo-file-system';

import { drawAgain, drawnAs, HEAD, kindOf } from './pictureFile';

/* A PHOTOGRAPH AS IT LEAVES THE PHONE FOR OPENAI (ADR 0048). Each request is
   sent a copy with no camera metadata, location above all, made as the request
   is, so photographs kept before this go clean too and no kept file, cut-out
   or picture cache changes: those are filed under the kept photographs' names
   (src/lib/garmentCutout.ts, src/lib/renders.ts), which never see the copy.

   A JPEG or a PNG is copied with its metadata cut out and every byte of its
   image kept, so OpenAI is sent the very pixels it was sent before. The
   orientation is the one thing kept from a JPEG's or PNG's EXIF, alone, so the
   picture is told which way up it is exactly as before. Anything else, which
   OpenAI does not take as it is, is drawn again like the shared copy
   (src/lib/pictureFile.ts), upright and with nothing else. */

const JPEG_APP0 = 0xe0;
const JPEG_APP1 = 0xe1;
const JPEG_APP2 = 0xe2;
const JPEG_APP14 = 0xee;
const JPEG_COM = 0xfe;
const JPEG_SOS = 0xda;
const JPEG_EOI = 0xd9;

const startsWith = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/* THE ORIENTATION IN A TIFF BLOCK, as EXIF writes it: IFD0's tag 0x0112, a
   SHORT or a LONG (type 3 or 4), whose value fills its field's first two or
   four bytes in the block's own byte order (ADR 0049). */
function orientationIn(tiff: Uint8Array): number | null {
  const big = tiff[0] === 0x4d;
  const read = (at: number, n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = big ? v * 256 + tiff[at + i] : v + tiff[at + i] * 256 ** i;
    return v;
  };
  if (tiff.length < 8 || !(startsWith(tiff, 0, 'MM') || startsWith(tiff, 0, 'II'))) return null;
  const ifd = read(4, 4);
  const count = read(ifd, 2);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return null;
    if (read(entry, 2) === 0x0112) {
      const type = read(entry + 2, 2);
      const value = type === 3 ? read(entry + 8, 2) : type === 4 ? read(entry + 8, 4) : 0;
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/* a TIFF block holding the orientation and nothing else */
const orientationTiff = (value: number) =>
  Uint8Array.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);

/* WHICH OF A JPEG'S SEGMENTS STAY. Those that decode it stay whole. Of the
   application segments only three are kept, since each changes the pixels:
   JFIF's density, the ICC colour profile and Adobe's colour transform. EXIF,
   XMP, IPTC, the multi-picture index and comments go, and so does a JFXX
   segment, whose thumbnail is a JPEG that can carry EXIF of its own (ADR
   0049). */
function keepsJpegSegment(marker: number, segment: Uint8Array): boolean {
  if (marker === JPEG_APP0) return startsWith(segment, 4, 'JFIF\0');
  if (marker === JPEG_APP2) return startsWith(segment, 4, 'ICC_PROFILE\0');
  if (marker === JPEG_APP14) return startsWith(segment, 4, 'Adobe');
  if (marker >= JPEG_APP0 && marker <= 0xef) return false;
  return marker !== JPEG_COM;
}

/* A JPEG WITHOUT ITS METADATA, every byte of its image kept. Its segments are
   walked to the end of the image, the coded data copied as it is, and nothing
   after the end goes either: a motion photo's video or a second picture with
   EXIF of its own. Throws on what is not a JPEG it can walk. */
export function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('not a JPEG');
  const kept: Uint8Array[] = [];
  let orientation: number | null = null;
  let at = 2;
  for (;;) {
    while (bytes[at] === 0xff && bytes[at + 1] === 0xff) at++;
    if (bytes[at] !== 0xff || at + 1 >= bytes.length) throw new Error('no marker');
    const marker = bytes[at + 1];
    if (marker === JPEG_EOI) break;
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (end > bytes.length) throw new Error('segment runs past the end');
    const segment = bytes.subarray(at, end);
    if (keepsJpegSegment(marker, segment)) kept.push(segment);
    else if (marker === JPEG_APP1 && startsWith(segment, 4, 'Exif\0\0') && orientation === null) {
      orientation = orientationIn(segment.subarray(10));
    }
    at = end;
    if (marker === JPEG_SOS) {
      /* the coded data runs to the next marker that is neither a stuffed 0xFF
         nor a restart: another scan's tables, or the end */
      const from = at;
      while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && (bytes[at + 1] < 0xd0 || bytes[at + 1] > 0xd7))) at++;
      kept.push(bytes.subarray(from, at));
      if (at + 1 >= bytes.length) throw new Error('no end of image');
    }
  }
  const exif =
    orientation && orientation !== 1
      ? (() => {
          const body = joined([Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0, 0]), orientationTiff(orientation)]);
          return joined([Uint8Array.from([0xff, JPEG_APP1, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
        })()
      : null;
  const jfif = kept[0] && kept[0][1] === JPEG_APP0 ? [kept.shift()!] : [];
  return joined([Uint8Array.from([0xff, 0xd8]), ...jfif, ...(exif ? [exif] : []), ...kept, Uint8Array.from([0xff, JPEG_EOI])]);
}

/* THE PNG CHUNKS KEPT, AN ALLOW LIST (ADR 0049): the image and the chunks that
   change how it draws, its transparency, gamma, chromaticities, colour space,
   profile, significant bits and HDR colour. Everything else goes, whatever is
   in it: text, time, EXIF (its orientation is written back alone), physical
   size, a suggested background or palette, an app's private chunk, and the
   animation chunks, since a still drawn from the PNG is its image data alone,
   as every reader that does not animate draws it. */
const PNG_KEPT = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'cICP', 'mDCV', 'cLLI']);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const u32 = (n: number) => Uint8Array.from([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);

/* A PNG's chunks, each with its type and where it lies. Throws on what is not
   a PNG it can walk. */
function pngChunks(bytes: Uint8Array): { type: string; at: number; end: number }[] {
  if (kindOf(bytes) !== 'png') throw new Error('not a PNG');
  const chunks: { type: string; at: number; end: number }[] = [];
  let at = 8;
  for (;;) {
    if (at + 12 > bytes.length) throw new Error('chunk runs past the end');
    const length = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const end = at + 12 + length;
    if (end > bytes.length) throw new Error('chunk runs past the end');
    chunks.push({ type, at, end });
    at = end;
    if (type === 'IEND') return chunks;
  }
}

const latin1 = (text: string) => Uint8Array.from([...text].map((c) => c.charCodeAt(0)));

/* A PROFILE'S NAME IS WHATEVER ITS WRITER TYPED, a place among it, and draws
   nothing, so iCCP is written again under one fixed name, its profile as it
   was and its CRC computed afresh (ADR 0049). */
function renamedProfile(data: Uint8Array): Uint8Array {
  const named = data.indexOf(0);
  if (named < 1 || named > 79 || data[named + 1] !== 0) throw new Error('not a profile PNG can hold');
  const typed = joined([latin1('iCCPicc'), Uint8Array.from([0, 0]), data.subarray(named + 2)]);
  return joined([u32(typed.length - 4), typed, u32(crc32(typed))]);
}

/* A PNG WITHOUT ITS METADATA, every chunk that draws it kept whole and no other.
   An eXIf holding an orientation, wherever it lies, is written back holding
   that alone, before the image data as PNG asks (ADR 0049). */
export function stripPng(bytes: Uint8Array): Uint8Array {
  const chunks = pngChunks(bytes);
  const exif = chunks.find((c) => c.type === 'eXIf');
  const orientation = exif ? orientationIn(bytes.subarray(exif.at + 8, exif.end - 4)) : null;
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let told = !orientation || orientation === 1;
  for (const { type, at, end } of chunks) {
    if (type === 'IDAT' && !told) {
      const typed = joined([Uint8Array.from([0x65, 0x58, 0x49, 0x66]), orientationTiff(orientation!)]);
      kept.push(joined([u32(typed.length - 4), typed, u32(crc32(typed))]));
      told = true;
    }
    if (type === 'iCCP') kept.push(renamedProfile(bytes.subarray(at + 8, end - 4)));
    else if (PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end));
  }
  return joined(kept);
}

/* A PART EXPO'S FETCH CAN SEND. Expo installs its own fetch as the app's
   global one, and it refuses React Native's { uri, name, type } part with
   "Unsupported FormDataPart implementation", so nothing ever left the phone.
   It reads a part's bytes() and takes the filename and Content-Type from its
   name and type (expo/src/winter/fetch/convertFormData.ts). The bytes are read
   from the copy as the request goes, before it is discarded. */
export type Part = { uri: string; name: string; type: string; bytes: () => Promise<Uint8Array> };
export type Sent = { part: Part; discard: () => void };

const TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png' };
const EXTENSIONS: Record<string, string> = { jpg: 'jpg', png: 'png' };
const HOUR = 60 * 60 * 1000;
let made = 0;

/* A request's copies live in a folder of their own in the cache, removed as
   the request ends; one left by an app killed mid-request goes at the next
   request after an hour, longer than any request runs. */
const root = () => new Directory(Paths.cache, 'sending');

/* one folder that cannot be removed now stops none of the rest */
function sweep(now: number) {
  let entries: (File | Directory)[] = [];
  try {
    const dir = root();
    if (dir.exists) entries = dir.list();
  } catch {
    /* left for the next request */
  }
  for (const entry of entries) {
    try {
      const at = Number((entry.uri.replace(/[/]+$/, '').split('/').pop() ?? '').split('-')[0]);
      if (!(at > now - HOUR)) entry.delete();
    } catch {
      /* left for the next request */
    }
  }
}

/* THE COPY OF ONE PHOTOGRAPH A REQUEST SENDS, named by its place in the
   request, "photo-1.jpg", rather than by the kept file's id and time. Throws
   when no clean copy can be made; nothing is ever sent as it was kept. */
export async function sentPhoto(uri: string, place: number, now = Date.now()): Promise<Sent> {
  sweep(now);
  const kept = new File(uri);
  const bytes = await kept.bytes();
  const dir = new Directory(root(), now + '-' + made++);
  dir.create({ intermediates: true, idempotent: true });
  const discard = () => {
    try {
      if (dir.exists) dir.delete();
    } catch {
      /* swept after an hour */
    }
  };
  try {
    const kind = kindOf(bytes);
    let clean: Uint8Array | null = null;
    try {
      clean = kind === 'jpg' ? stripJpeg(bytes) : kind === 'png' ? stripPng(bytes) : null;
    } catch {
      clean = null;
    }
    let file: File;
    let sentKind: string;
    if (clean && kind) {
      file = new File(dir, 'photo-' + place + '.' + EXTENSIONS[kind]);
      file.create();
      await file.write(clean);
      sentKind = kind;
    } else {
      const drawn = new File(await drawAgain(uri, drawnAs(bytes.subarray(0, HEAD))));
      const head = await drawn.bytes();
      sentKind = kindOf(head) ?? '';
      if (!TYPES[sentKind]) {
        drawn.delete();
        throw new Error('drawn as something OpenAI does not take');
      }
      file = new File(dir, 'photo-' + place + '.' + EXTENSIONS[sentKind]);
      await drawn.move(file);
    }
    const copy = file;
    return {
      part: { uri: copy.uri, name: 'photo-' + place + '.' + EXTENSIONS[sentKind], type: TYPES[sentKind], bytes: () => copy.bytes() },
      discard,
    };
  } catch (failed) {
    discard();
    throw failed;
  }
}
