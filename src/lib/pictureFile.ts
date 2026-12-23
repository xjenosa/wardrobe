import { File, FileMode } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

/* A PICTURE FILE, READ FOR WHAT IT IS AND DRAWN AGAIN WITHOUT ITS METADATA.
   The shared copy (src/lib/sharedCopy.ts, ADR 0046) is made with these. */

export type Kind = 'png' | 'jpg' | 'webp' | 'gif' | 'tiff' | 'bmp' | 'heic' | 'heif' | 'avif';

const HEIC = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'];
const HEIF = ['mif1', 'msf1', 'heif'];
const AVIF = ['avif', 'avis'];

/* WHAT A FILE IS, FROM ITS FIRST BYTES. A kept name can lie: Android's library
   picker re-encodes a picture as JPEG and keeps the source's .webp, .gif or
   .bmp, so a name is never read for this. */
export function kindOf(head: Uint8Array): Kind | null {
  const bytesAt = (at: number, ...bytes: number[]) => bytes.every((b, i) => head[at + i] === b);
  const textAt = (at: number, length: number) => String.fromCharCode(...head.slice(at, at + length));
  if (bytesAt(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (bytesAt(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (textAt(0, 4) === 'RIFF' && textAt(8, 4) === 'WEBP') return 'webp';
  if (textAt(0, 4) === 'GIF8') return 'gif';
  if (bytesAt(0, 0x49, 0x49, 0x2a, 0x00) || bytesAt(0, 0x4d, 0x4d, 0x00, 0x2a)) return 'tiff';
  if (textAt(0, 2) === 'BM') return 'bmp';
  if (textAt(4, 4) === 'ftyp') {
    const brand = textAt(8, 4);
    if (HEIC.includes(brand)) return 'heic';
    if (HEIF.includes(brand)) return 'heif';
    if (AVIF.includes(brand)) return 'avif';
  }
  return null;
}

/* far enough in for a HEIF's meta box, which comes before its image data */
export const HEAD = 64 * 1024;

export function headOf(file: File, length = 16): Uint8Array {
  const handle = file.open(FileMode.ReadOnly);
  try {
    return handle.readBytesSync(length);
  } finally {
    handle.close();
  }
}

/* A HEIF's alpha layer is an auxiliary image its meta box names by one of
   these, the first as Apple writes it. */
const ALPHA = ['urn:mpeg:hevc:2015:auxid:1', 'urn:mpeg:mpegB:cicp:systems:auxiliary:alpha'];

/* searched byte by byte, since 64 KB is too many arguments to spread into a string */
function holds(head: Uint8Array, text: string): boolean {
  const first = text.charCodeAt(0);
  for (let at = head.indexOf(first); at !== -1 && at + text.length <= head.length; at = head.indexOf(first, at + 1)) {
    let i = 1;
    while (i < text.length && head[at + i] === text.charCodeAt(i)) i++;
    if (i === text.length) return true;
  }
  return false;
}

function hasAlphaLayer(head: Uint8Array): boolean {
  return ALPHA.some((name) => holds(head, name));
}

/* WHAT A PICTURE IS DRAWN AGAIN AS. A photograph with nothing see-through, a
   JPEG or a HEIC or HEIF with no alpha layer, as a JPEG. Anything that can
   hold a see-through part, a PNG, WebP, GIF, TIFF, BMP or AVIF, or a HEIF with
   an alpha layer, as a lossless PNG, since a JPEG has no see-through and both
   phones' encoders would fill it. A kind the app does not know as a PNG too:
   only the phone knows whether it can draw it, and a PNG loses nothing. */
export function drawnAs(head: Uint8Array): 'png' | 'jpeg' {
  const kind = kindOf(head);
  if (kind === 'jpg') return 'jpeg';
  if ((kind === 'heic' || kind === 'heif') && !hasAlphaLayer(head)) return 'jpeg';
  return 'png';
}

/* A JPEG is saved again at 0.92 (ADR 0046). The kept photographs are JPEGs at
   0.8, the camera's and the picker's quality here, so a save at 1 only keeps
   that first loss exactly, at several times the size; at 0.92 the second loss
   is too small to see. A PNG is lossless whatever it is asked. */
export const JPEG_QUALITY = 0.92;

/* DRAWN AGAIN FROM ITS PIXELS, which carries none of the picture's EXIF, GPS
   included: Android saves through Bitmap.compress and iOS through UIImage's
   own data, each a fresh file with the orientation drawn into the pixels. */
export async function drawAgain(uri: string, format: 'png' | 'jpeg'): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  try {
    const image = await context.renderAsync();
    try {
      const saved = format === 'png' ? { format: SaveFormat.PNG, compress: 1 } : { format: SaveFormat.JPEG, compress: JPEG_QUALITY };
      return (await image.saveAsync(saved)).uri;
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}
