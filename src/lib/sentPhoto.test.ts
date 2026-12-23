import { convertFormDataAsync } from 'expo/src/winter/fetch/convertFormData';
import * as FileSystem from 'expo-file-system';
import * as Manipulator from 'expo-image-manipulator';
import { deflateSync } from 'zlib';

import { sentPhoto, stripJpeg, stripPng } from './sentPhoto';

/* The phone's files, by URI, with their bytes, as sharedCopy.test.ts keeps them. */
jest.mock('expo-file-system', () => {
  const disk = { files: new Map<string, Uint8Array>(), dirs: new Set<string>() };
  /* written as the phones write them: one slash between parts, and a folder's
     uri ending in a slash where a file's does not */
  const join = (parts: (string | { uri: string })[]) => {
    const raw = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
    return 'file://' + raw.slice('file://'.length).replace(/[/]+/g, '/').replace(/[/]$/, '');
  };
  const folderOf = (uri: string) => uri.replace(/[/]$/, '').replace(/[^/]*$/, '');
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    async bytes() {
      const bytes = disk.files.get(this.uri);
      if (!bytes) throw new Error('nothing to read');
      return bytes.slice();
    }
    create() {
      if (!disk.dirs.has(folderOf(this.uri))) throw new Error('no such folder');
      disk.files.set(this.uri, new Uint8Array());
    }
    async write(bytes: Uint8Array) {
      disk.files.set(this.uri, bytes.slice());
    }
    async move(to: { uri: string }) {
      const bytes = disk.files.get(this.uri);
      if (!bytes) throw new Error('nothing to move');
      disk.files.set(to.uri, bytes);
      disk.files.delete(this.uri);
      this.uri = to.uri;
    }
    delete() {
      disk.files.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts) + '/';
    }
    get exists() {
      return disk.dirs.has(this.uri);
    }
    create() {
      for (let uri = this.uri; uri !== 'file:///'; uri = folderOf(uri)) disk.dirs.add(uri);
    }
    delete() {
      for (const uri of [...disk.dirs]) if (uri.startsWith(this.uri)) disk.dirs.delete(uri);
      for (const uri of [...disk.files.keys()]) if (uri.startsWith(this.uri)) disk.files.delete(uri);
    }
    list() {
      return [...disk.dirs].filter((uri) => folderOf(uri) === this.uri).map((uri) => new Directory(uri));
    }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r' }, Paths: { cache: { uri: 'file:///cache/' } }, mockDisk: disk };
});

/* The phone drawing a picture again: a fresh JPEG or PNG with no EXIF. */
jest.mock('expo-image-manipulator', () => {
  const asked: { source: string; format?: string }[] = [];
  const fresh = {
    jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, 0xff, 0xd9]),
    png: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]),
  };
  const manipulate = jest.fn((source: string) => ({
    renderAsync: async () => ({
      saveAsync: async ({ format = 'jpeg' }: { format?: 'jpeg' | 'png' }) => {
        const disk = jest.requireMock<{ mockDisk: { files: Map<string, Uint8Array>; dirs: Set<string> } }>('expo-file-system').mockDisk;
        const uri = 'file:///cache/ImageManipulator/' + asked.length + '.' + format;
        disk.files.set(uri, fresh[format]);
        asked.push({ source, format });
        return { uri, width: 1, height: 1 };
      },
      release: () => {},
    }),
    release: () => {},
  }));
  return { ImageManipulator: { manipulate }, SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' }, mockAsked: asked };
});

const disk = (FileSystem as unknown as { mockDisk: { files: Map<string, Uint8Array>; dirs: Set<string> } }).mockDisk;
const drawing = Manipulator as unknown as { mockAsked: { source: string; format?: string }[] };

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const holds = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];

/* EXIF as a camera writes it, big-endian: IFD0 with the orientation and a
   pointer to a GPS IFD holding the latitude, and the camera's make. */
const cameraTiff = (orientation: number) => [
  ...ascii('MM'), 0, 42, 0, 0, 0, 8,
  0, 3,
  0x01, 0x0f, 0, 2, 0, 0, 0, 4, ...ascii('Cam'), 0,
  0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0,
  0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 50,
  0, 0, 0, 0,
  0, 1, 0, 1, 0, 2, 0, 0, 0, 2, ...ascii('N'), 0, 0, 0, 0, 0, 0, 0,
];

/* what draws the picture, which must reach OpenAI byte for byte: tables, the
   frame, a scan whose data holds a stuffed 0xFF and a restart, and the end */
const DRAWS = [
  ...segment(0xdb, [0, ...Array(64).fill(1)]),
  ...segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
  ...segment(0xc4, [0, ...Array(16).fill(0)]),
  ...segment(0xda, [1, 1, 0, 0, 63, 0]),
  0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56,
];
const JFIF = segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = segment(0xe2, [...ascii('ICC_PROFILE'), 0, 1, 1, 9, 9]);
const ADOBE = segment(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1]);

/* A JPEG as a phone keeps it: JFIF, camera EXIF with GPS, XMP naming the place
   again, IPTC, a comment, the image, and a second picture with GPS of its own
   after the end, as a multi-picture or motion photo carries */
function cameraJpeg(orientation = 6): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8,
    ...JFIF,
    ...segment(0xe1, [...ascii('Exif'), 0, 0, ...cameraTiff(orientation)]),
    ...segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<exif:GPSLatitude>43,39N</exif:GPSLatitude>')]),
    ...ICC,
    ...segment(0xed, [...ascii('Photoshop 3.0'), 0, ...ascii('8BIM Toronto')]),
    ...segment(0xfe, ascii('taken at home')),
    ...ADOBE,
    ...DRAWS,
    0xff, 0xd9,
    0xff, 0xd8, ...segment(0xe1, [...ascii('Exif'), 0, 0, ...cameraTiff(1)]), 0xff, 0xd9,
  ]);
}

/* the orientation a JPEG's EXIF names, as a viewer reads it */
function orientationOf(bytes: Uint8Array): number | null {
  for (let at = 2; at + 4 < bytes.length && bytes[at] === 0xff; ) {
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (bytes[at + 1] === 0xe1 && holds(bytes.subarray(at + 4, at + 10), 'Exif')) {
      const tiff = bytes.subarray(at + 10);
      const count = (tiff[8] << 8) | tiff[9];
      for (let i = 0; i < count; i++) {
        const e = 10 + i * 12;
        if (((tiff[e] << 8) | tiff[e + 1]) === 0x0112) return (tiff[e + 8] << 8) | tiff[e + 9];
      }
    }
    if (bytes[at + 1] === 0xda) break;
    at += 2 + length;
  }
  return null;
}

const crcOk = (chunk: Uint8Array) => {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (const b of chunk.subarray(4, chunk.length - 4)) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  const want = Buffer.from(chunk.subarray(chunk.length - 4)).readUInt32BE(0);
  return ((c ^ 0xffffffff) >>> 0) === want;
};
const pngChunk = (type: string, data: number[]) => {
  const body = Uint8Array.from([...ascii(type), ...data]);
  const crc = Buffer.alloc(4);
  let c = 0xffffffff;
  const table = Array.from({ length: 256 }, (_, n) => {
    let v = n;
    for (let k = 0; k < 8; k++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
    return v >>> 0;
  });
  for (const b of body) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return [...length, ...body, ...crc];
};
const IHDR = pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const IDAT = pngChunk('IDAT', [0x78, 0x9c, 0x63, 0x60, 0, 0, 0, 2, 0, 1]);
const IEND = pngChunk('IEND', []);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function cameraPng(orientation = 6): Uint8Array {
  return Uint8Array.from([
    ...PNG_SIGNATURE,
    ...IHDR,
    ...pngChunk('eXIf', cameraTiff(orientation)),
    ...pngChunk('tEXt', [...ascii('Location'), 0, ...ascii('Toronto')]),
    ...pngChunk('tIME', [7, 234, 12, 12, 9, 0, 0]),
    ...IDAT,
    ...IEND,
  ]);
}

/* NO CAMERA METADATA, LOCATION ABOVE ALL, REACHES OPENAI (ADR 0048). */
describe('a JPEG stripped for OpenAI', () => {
  it('carries no GPS, no camera, no XMP, IPTC or comment, and nothing after its end', () => {
    const camera = cameraJpeg();
    expect(holds(camera, 'GPS')).toBe(true);
    const sent = stripJpeg(camera);
    for (const text of ['GPS', 'Cam', 'Toronto', 'taken at home', 'xap']) expect(holds(sent, text)).toBe(false);
    expect([...sent.subarray(sent.length - 2)]).toEqual([0xff, 0xd9]);
  });

  /* A JFXX segment holds a thumbnail that is a JPEG of its own, which can carry
     its own EXIF, GPS and all (ADR 0049). JFIF beside it stays. */
  it('drops a JFXX thumbnail and the GPS inside it, and keeps JFIF', () => {
    const thumbnail = [
      0xff, 0xd8,
      ...segment(0xe1, [...ascii('Exif'), 0, 0, ...cameraTiff(1)]),
      ...segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<exif:GPSthumb>43,39N</exif:GPSthumb>')]),
      0xff, 0xd9,
    ];
    const jfxx = segment(0xe0, [...ascii('JFXX'), 0, 0x10, ...thumbnail]);
    const camera = cameraJpeg();
    const withThumbnail = Uint8Array.from([...camera.subarray(0, 2 + JFIF.length), ...jfxx, ...camera.subarray(2 + JFIF.length)]);
    expect(holds(withThumbnail, 'GPSthumb')).toBe(true);
    const sent = stripJpeg(withThumbnail);
    for (const text of ['JFXX', 'GPSthumb', 'Cam']) expect(holds(sent, text)).toBe(false);
    expect([...sent.subarray(0, 2 + JFIF.length)]).toEqual([0xff, 0xd8, ...JFIF]);
    expect(holds(sent, String.fromCharCode(...DRAWS))).toBe(true);
  });

  it('keeps every byte that draws it, so OpenAI sees the same pixels', () => {
    const sent = stripJpeg(cameraJpeg());
    expect(holds(sent, String.fromCharCode(...DRAWS))).toBe(true);
    expect(holds(sent, String.fromCharCode(...ICC))).toBe(true);
    expect(holds(sent, String.fromCharCode(...ADOBE))).toBe(true);
    expect([...sent.subarray(0, 2 + JFIF.length)]).toEqual([0xff, 0xd8, ...JFIF]);
  });

  /* OpenAI was sent the camera's orientation before, so it is told the same
     way up now, and no cut-out comes back on its side */
  it.each([3, 6, 8])('keeps orientation %i, alone', (orientation) => {
    expect(orientationOf(stripJpeg(cameraJpeg(orientation)))).toBe(orientation);
  });

  /* EXIF allows the orientation as a LONG as well as a SHORT, in either byte
     order; a LONG in big-endian puts the value in its last two bytes (ADR 0049) */
  it.each([
    ['big-endian', [...ascii('MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 4, 0, 0, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0]],
    ['little-endian', [...ascii('II'), 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 4, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]],
  ])('keeps an orientation written as a %s LONG', (_order, tiff) => {
    const jpeg = Uint8Array.from([0xff, 0xd8, ...JFIF, ...segment(0xe1, [...ascii('Exif'), 0, 0, ...tiff]), ...DRAWS, 0xff, 0xd9]);
    expect(orientationOf(stripJpeg(jpeg))).toBe(6);
  });

  it('adds no EXIF at all to a picture already the right way up', () => {
    const sent = stripJpeg(cameraJpeg(1));
    expect(holds(sent, 'Exif')).toBe(false);
  });

  it('refuses what is not a JPEG it can walk', () => {
    expect(() => stripJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0]))).toThrow();
    expect(() => stripJpeg(Uint8Array.from(ascii('GIF89a')))).toThrow();
  });
});

describe('a PNG stripped for OpenAI', () => {
  /* AN ALLOW LIST, NOT A DENY LIST (ADR 0049): a chunk is kept only when it
     changes how the picture draws. Any other, one the app has never heard of
     included, goes with whatever text is in it. */
  it('keeps only the chunks that draw it, in their order', () => {
    const chunkTypes = (bytes: Uint8Array) => {
      const types: string[] = [];
      for (let at = 8; at + 8 <= bytes.length; ) {
        const length = Buffer.from(bytes.subarray(at, at + 4)).readUInt32BE(0);
        types.push(String.fromCharCode(...bytes.subarray(at + 4, at + 8)));
        at += 12 + length;
      }
      return types;
    };
    const drawing = ['IHDR', 'PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'cICP', 'mDCV', 'cLLI', 'IDAT', 'IEND'];
    const png = Uint8Array.from([
      ...PNG_SIGNATURE,
      ...IHDR,
      ...pngChunk('PLTE', [0, 0, 0]),
      ...pngChunk('tRNS', [0]),
      ...pngChunk('gAMA', [0, 1, 0x86, 0xa0]),
      ...pngChunk('cHRM', Array(32).fill(1)),
      ...pngChunk('sRGB', [0]),
      ...pngChunk('iCCP', [...ascii('icc'), 0, 0, 1, 2]),
      ...pngChunk('sBIT', [8, 8, 8, 8]),
      ...pngChunk('cICP', [1, 13, 0, 1]),
      ...pngChunk('mDCV', Array(24).fill(1)),
      ...pngChunk('cLLI', Array(8).fill(1)),
      ...pngChunk('pHYs', [0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]),
      ...pngChunk('bKGD', [0, 0]),
      ...pngChunk('vpAg', [...ascii('Toronto')]),
      ...pngChunk('prVt', [...ascii('home at 43,39N')]),
      ...pngChunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0]),
      ...pngChunk('fcTL', Array(26).fill(0)),
      ...IDAT,
      ...pngChunk('fcTL', Array(26).fill(0)),
      ...pngChunk('fdAT', [0, 0, 0, 2, 0x78, 0x9c]),
      ...IEND,
    ]);
    const sent = stripPng(png);
    expect(chunkTypes(sent)).toEqual(drawing);
    for (const text of ['Toronto', 'home at']) expect(holds(sent, text)).toBe(false);
  });

  /* iCCP names its profile in free text, whatever its writer chose, and the
     name draws nothing (ADR 0049) */
  it('names its colour profile icc, whatever its writer named it, the profile as it was', () => {
    const profile = [...deflateSync(Buffer.from('the profile itself'))];
    const named = pngChunk('iCCP', [...ascii('Home at 43.6532N 79.3832W'), 0, 0, ...profile]);
    const sent = stripPng(Uint8Array.from([...PNG_SIGNATURE, ...IHDR, ...named, ...IDAT, ...IEND]));
    expect(holds(sent, '43.6532N')).toBe(false);
    const at = Buffer.from(sent).indexOf('iCCP') - 4;
    const chunk = sent.subarray(at, at + 12 + Buffer.from(sent).readUInt32BE(at));
    expect(crcOk(chunk)).toBe(true);
    expect([...chunk.subarray(8, 13)]).toEqual([...ascii('icc'), 0, 0]);
    expect([...chunk.subarray(13, chunk.length - 4)]).toEqual(profile);
  });

  it('carries no GPS, no camera, no text or time, and keeps every chunk that draws it', () => {
    const camera = cameraPng();
    expect(holds(camera, 'GPS') || holds(camera, 'Toronto')).toBe(true);
    const sent = stripPng(camera);
    for (const text of ['Cam', 'Toronto', 'tEXt', 'tIME']) expect(holds(sent, text)).toBe(false);
    for (const chunk of [IHDR, IDAT, IEND]) expect(holds(sent, String.fromCharCode(...chunk))).toBe(true);
  });

  /* PNG asks for eXIf before the image data, but a file that puts it after
     still tells a reader which way up it is (ADR 0049) */
  it('keeps the orientation of an eXIf that comes after the image data', () => {
    const late = Uint8Array.from([...PNG_SIGNATURE, ...IHDR, ...IDAT, ...pngChunk('eXIf', cameraTiff(6)), ...IEND]);
    const sent = stripPng(late);
    const at = Buffer.from(sent).indexOf('eXIf') - 4;
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(Buffer.from(sent).indexOf('IDAT'));
    expect(sent[at + 8 + 19]).toBe(6);
    expect(holds(sent, 'Cam')).toBe(false);
  });

  it('keeps the orientation alone, in an eXIf whose CRC holds, before the image data', () => {
    const sent = stripPng(cameraPng(6));
    const at = Buffer.from(sent).indexOf('eXIf') - 4;
    const length = Buffer.from(sent).readUInt32BE(at);
    const chunk = sent.subarray(at, at + 12 + length);
    expect(crcOk(chunk)).toBe(true);
    expect(length).toBe(26);
    expect([...chunk.subarray(8 + 10, 8 + 12)]).toEqual([0x01, 0x12]);
    expect(chunk[8 + 19]).toBe(6);
    expect(at).toBeLessThan(Buffer.from(sent).indexOf('IDAT'));
  });
});

describe('the copy a request sends', () => {
  const KEPT = 'file:///documents/garments/g1-000000000000123.jpg';
  const T0 = Date.UTC(2026, 11, 13, 12);
  const HOUR = 60 * 60 * 1000;
  beforeEach(() => {
    disk.files = new Map([[KEPT, cameraJpeg()]]);
    disk.dirs = new Set(['file:///documents/', 'file:///documents/garments/']);
    drawing.mockAsked.length = 0;
  });

  it('is a clean copy named by its place in the request, never the kept file', async () => {
    const sent = await sentPhoto(KEPT, 1);
    expect(sent.part.uri).not.toBe(KEPT);
    expect(sent.part).toMatchObject({ name: 'photo-1.jpg', type: 'image/jpeg' });
    expect(holds(disk.files.get(sent.part.uri)!, 'GPS')).toBe(false);
    expect(disk.files.get(KEPT)).toEqual(cameraJpeg());
  });

  /* Expo's fetch, the app's global one, writes the multipart body with this
     converter, and refused the React Native { uri } part, so no photograph
     ever reached OpenAI or the tagging service */
  it('is a part the app\'s own fetch sends, as the clean copy with its filename and type', async () => {
    const sent = await sentPhoto(KEPT, 1);
    const form = (part: unknown) => ({ entries: () => [['image[]', part]] }) as unknown as FormData;
    const { body } = await convertFormDataAsync(form(sent.part), 'B');
    const text = Buffer.from(body).toString('latin1');
    expect(text).toContain('content-disposition: form-data; name="image[]"; filename="photo-1.jpg"');
    expect(text).toContain('content-type: image/jpeg');
    expect(Buffer.from(body).indexOf(Buffer.from(disk.files.get(sent.part.uri)!))).toBeGreaterThan(0);
    expect(holds(body, 'GPS')).toBe(false);
    const { uri, name, type } = sent.part;
    await expect(convertFormDataAsync(form({ uri, name, type }), 'B')).rejects.toThrow('Unsupported FormDataPart implementation');
  });

  it('is gone once the request is done with it', async () => {
    const sent = await sentPhoto(KEPT, 1);
    sent.discard();
    expect([...disk.files.keys()]).toEqual([KEPT]);
  });

  /* OpenAI takes a PNG, a JPEG or a WebP, so a HEIC is drawn again, upright */
  it('draws a HEIC again as a JPEG with nothing else', async () => {
    const heic = 'file:///documents/garments/g2-000000000000123.heic';
    disk.files.set(heic, Uint8Array.from([0, 0, 0, 0x18, ...ascii('ftypheic'), 0, 0, 0, 0]));
    const sent = await sentPhoto(heic, 2);
    expect(drawing.mockAsked).toEqual([{ source: heic, format: 'jpeg' }]);
    expect(sent.part).toMatchObject({ name: 'photo-2.jpg', type: 'image/jpeg' });
  });

  it('draws a JPEG it cannot walk again rather than send it as kept', async () => {
    disk.files.set(KEPT, Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0, ...ascii('GPS')]));
    const sent = await sentPhoto(KEPT, 1);
    expect(drawing.mockAsked).toEqual([{ source: KEPT, format: 'jpeg' }]);
    expect(holds(disk.files.get(sent.part.uri)!, 'GPS')).toBe(false);
  });

  /* a folder left by an app killed mid-request goes at the next request after
     an hour, longer than any request runs (ADR 0048); its age is read from a
     uri that ends in a slash, as a folder's does on a phone */
  it('sweeps a folder an earlier request left over an hour ago, and no newer one', async () => {
    const old = 'file:///cache/sending/' + (T0 - 2 * HOUR) + '-0/';
    const recent = 'file:///cache/sending/' + (T0 - HOUR / 2) + '-1/';
    disk.dirs = new Set([...disk.dirs, 'file:///cache/', 'file:///cache/sending/', old, recent]);
    disk.files.set(old + 'photo-1.jpg', cameraJpeg());
    disk.files.set(recent + 'photo-1.jpg', cameraJpeg());
    await sentPhoto(KEPT, 1, T0);
    expect(disk.files.has(old + 'photo-1.jpg')).toBe(false);
    expect(disk.files.has(recent + 'photo-1.jpg')).toBe(true);
  });

  /* a folder the phone will not remove now is left for the next request,
     and the others still go */
  it('sweeps the other old folders when one cannot be removed', async () => {
    const stuck = 'file:///cache/sending/' + (T0 - 3 * HOUR) + '-0/';
    const old = 'file:///cache/sending/' + (T0 - 2 * HOUR) + '-1/';
    disk.dirs = new Set([...disk.dirs, 'file:///cache/', 'file:///cache/sending/', stuck, old]);
    disk.files.set(stuck + 'photo-1.jpg', cameraJpeg());
    disk.files.set(old + 'photo-1.jpg', cameraJpeg());
    const refuse = jest.spyOn(FileSystem.Directory.prototype, 'delete').mockImplementationOnce(() => {
      throw new Error('busy');
    });
    await sentPhoto(KEPT, 1, T0);
    refuse.mockRestore();
    expect(disk.files.has(stuck + 'photo-1.jpg')).toBe(true);
    expect(disk.files.has(old + 'photo-1.jpg')).toBe(false);
  });

  it('fails, leaving nothing, when the kept file cannot be read', async () => {
    disk.files.delete(KEPT);
    await expect(sentPhoto(KEPT, 1)).rejects.toThrow();
    expect([...disk.files.keys()].filter((uri) => uri.startsWith('file:///cache/'))).toEqual([]);
  });
});
