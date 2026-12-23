import * as FileSystem from 'expo-file-system';
import * as Manipulator from 'expo-image-manipulator';

import { kindOf } from './pictureFile';
import { fileNameFor, graphemesOf, removeSharedCopy, stageSharedCopy, sweepSharedCopies } from './sharedCopy';

/* The phone's files, by URI, with their bytes. A copy lands only in a folder
   that exists, as on a phone. URIs are made by expo-file-system's own join, as
   File and Directory make them: parsed as a URL, so ".", ".." and their
   percent-encoded forms are resolved, each name added percent-encoded, and a
   folder's ending in a slash where a file's does not (FileSystemDirectory.kt,
   FileSystemPath.swift). The package's exports block a deep import, so its
   join is reached by path. */
jest.mock('expo-file-system', () => {
  /* `resolved` stands for a files module that resolves a folder somewhere other
     than its text names, which a test sets */
  const disk = { files: new Map<string, Uint8Array>(), dirs: new Set<string>(), resolved: new Map<string, string>() };
  const { PathUtilities } = jest.requireActual<{ PathUtilities: { join: (...parts: (string | { uri: string })[]) => string } }>(
    '../../node_modules/expo-file-system/build/pathUtilities',
  );
  const join = (parts: (string | { uri: string })[]) => PathUtilities.join(...parts);
  const folderOf = (uri: string) => uri.replace(/[/]$/, '').replace(/[^/]*$/, '');
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    async copy(to: { uri: string }) {
      const bytes = disk.files.get(this.uri);
      if (!bytes) throw new Error('nothing to copy');
      if (!disk.dirs.has(folderOf(to.uri))) throw new Error('no such folder');
      disk.files.set(to.uri, bytes.slice());
    }
    async move(to: { uri: string }) {
      await this.copy(to);
      disk.files.delete(this.uri);
      this.uri = to.uri;
    }
    delete() {
      disk.files.delete(this.uri);
    }
    open() {
      const bytes = disk.files.get(this.uri);
      if (!bytes) throw new Error('nothing to open');
      return { readBytesSync: (length: number) => bytes.slice(0, length), close: () => {} };
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      const named = join(parts).replace(/[/]*$/, '/');
      this.uri = disk.resolved.get(named) ?? named;
    }
    get exists() {
      return disk.dirs.has(this.uri);
    }
    /* with intermediates, as the code asks: every folder on the way is made */
    create() {
      for (let uri = this.uri; uri.startsWith('file:///') && uri !== 'file:///'; uri = folderOf(uri)) disk.dirs.add(uri);
    }
    delete() {
      for (const uri of [...disk.dirs]) if (uri.startsWith(this.uri)) disk.dirs.delete(uri);
      for (const uri of [...disk.files.keys()]) if (uri.startsWith(this.uri)) disk.files.delete(uri);
    }
    list() {
      return [
        ...[...disk.dirs].filter((uri) => folderOf(uri) === this.uri).map((uri) => new Directory(uri)),
        ...[...disk.files.keys()].filter((uri) => folderOf(uri) === this.uri).map((uri) => new File(uri)),
      ];
    }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r' }, Paths: { cache: { uri: 'file:///cache/' }, document: { uri: 'file:///documents/' } }, mockDisk: disk };
});

/* The image manipulator draws a picture again from its pixels and saves it in
   its own cache folder, as the phone's encoder does: a fresh file, with none
   of the source's EXIF. `drawn` says what it writes, `fail` makes it throw. */
jest.mock('expo-image-manipulator', () => {
  const asked: { source: string; format?: string; compress?: number }[] = [];
  const state = { drawn: null as Uint8Array | null, fail: false };
  const fresh = {
    jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, 0xff, 0xd9]),
    png: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]),
  };
  const manipulate = jest.fn((source: string) => ({
    renderAsync: async () => {
      if (state.fail) throw new Error('could not decode');
      return {
        saveAsync: async ({ format = 'jpeg', compress }: { format?: 'jpeg' | 'png'; compress?: number }) => {
          const disk = jest.requireMock<{ mockDisk: { files: Map<string, Uint8Array>; dirs: Set<string> } }>('expo-file-system').mockDisk;
          const uri = 'file:///cache/ImageManipulator/' + asked.length + '.' + format;
          disk.dirs.add('file:///cache/ImageManipulator/');
          disk.files.set(uri, state.drawn ?? fresh[format]);
          asked.push({ source, format, compress });
          return { uri, width: 1, height: 1 };
        },
        release: () => {},
      };
    },
    release: () => {},
  }));
  return { ImageManipulator: { manipulate }, SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' }, mockAsked: asked, mockState: state };
});

const disk = (FileSystem as unknown as { mockDisk: { files: Map<string, Uint8Array>; dirs: Set<string>; resolved: Map<string, string> } }).mockDisk;
const drawing = Manipulator as unknown as {
  mockAsked: { source: string; format?: string; compress?: number }[];
  mockState: { drawn: Uint8Array | null; fail: boolean };
};

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/* A JPEG as a phone's camera keeps it: an Exif segment whose first IFD points
   at a GPS IFD holding the latitude's hemisphere, then the image. */
function cameraJpeg(): Uint8Array {
  const tiff = [
    ...ascii('MM'), 0, 42, 0, 0, 0, 8,
    0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0,
    0, 1, 0, 1, 0, 2, 0, 0, 0, 2, ...ascii('N'), 0, 0, 0, 0, 0, 0, 0,
  ];
  const exif = [...ascii('Exif'), 0, 0, ...tiff];
  const length = exif.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...exif, 0xff, 0xda, 0, 2, 0xff, 0xd9]);
}

/* whether a JPEG's Exif names a GPS IFD (tag 0x8825), read as the TIFF says */
function carriesGps(bytes: Uint8Array): boolean {
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const body = bytes.slice(at + 4, at + 2 + length);
    if (marker === 0xe1 && String.fromCharCode(...body.slice(0, 4)) === 'Exif') {
      const tiff = body.slice(6);
      const big = tiff[0] === 0x4d;
      const read = (o: number, n: number) => {
        let v = 0;
        for (let i = 0; i < n; i++) v = big ? (v << 8) | tiff[o + i] : v | (tiff[o + i] << (8 * i));
        return v;
      };
      const ifd = read(4, 4);
      for (let i = 0; i < read(ifd, 2); i++) if (read(ifd + 2 + i * 12, 2) === 0x8825) return true;
    }
    if (marker === 0xda) break;
    at += 2 + length;
  }
  return false;
}

const PHOTO = 'file:///documents/garments/g1-000000000000123.jpg';
const CUT = 'file:///documents/cutouts/g1-000000000000123.png';
const CAMERA = cameraJpeg();
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
const HEIC = Uint8Array.from([0, 0, 0, 0x18, ...ascii('ftypheic'), 0, 0, 0, 0]);
const HEIF = Uint8Array.from([0, 0, 0, 0x18, ...ascii('ftypmif1'), 0, 0, 0, 0]);
const WEBP = Uint8Array.from([...ascii('RIFF'), 0x24, 0, 0, 0, ...ascii('WEBPVP8 ')]);
const GIF = Uint8Array.from(ascii('GIF89a'));
const TIFF = Uint8Array.from([...ascii('II'), 42, 0, 8, 0, 0, 0]);
const TIFF_MM = Uint8Array.from([...ascii('MM'), 0, 42, 0, 0, 0, 8]);
const BMP = Uint8Array.from([...ascii('BM'), 0x36, 0, 0, 0]);
const AVIF = Uint8Array.from([0, 0, 0, 0x18, ...ascii('ftypavif'), 0, 0, 0, 0]);
/* an alpha layer is an auxiliary image its meta box names, as Apple writes it */
const HEIC_ALPHA = Uint8Array.from([...HEIC, ...ascii('meta'), 0, 0, ...ascii('auxC'), ...ascii('urn:mpeg:hevc:2015:auxid:1'), 0]);
const HEIF_ALPHA = Uint8Array.from([...HEIF, ...ascii('auxC'), ...ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha'), 0]);
const UNKNOWN = Uint8Array.from(ascii('????kind'));
const coat = { name: 'Navy overcoat', category: 'Outerwear' };
const inCache = () => [...disk.files.keys()].filter((uri) => uri.startsWith('file:///cache/'));
/* a file's name as the phone shows it, its uri decoded */
const nameOf = (uri: string | null) => (uri ? decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1)) : uri);
const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 12, 9);

beforeEach(() => {
  disk.files = new Map([
    [PHOTO, CAMERA],
    [CUT, PNG],
  ]);
  disk.dirs = new Set(['file:///cache/', 'file:///documents/', 'file:///documents/garments/', 'file:///documents/cutouts/']);
  disk.resolved.clear();
  drawing.mockAsked.length = 0;
  drawing.mockState.drawn = null;
  drawing.mockState.fail = false;
});

/* THE FILE A PERSON RECEIVES IS NAMED AS THEY NAMED THE GARMENT (ADR 0045),
   never as the app keeps it, which tells its id and when it was photographed. */
describe('the copy a share sends', () => {
  it('is named after the garment', async () => {
    expect(nameOf(await stageSharedCopy(PHOTO, coat))).toBe('Navy overcoat.jpg');
  });

  /* expo-sharing's Android FileProvider serves the cache (sharing_provider_paths.xml) */
  it('is made in the cache, which the share sheet can be handed', async () => {
    const copy = await stageSharedCopy(PHOTO, coat);
    expect(copy?.startsWith('file:///cache/')).toBe(true);
  });

  it('leaves the kept files as they were', async () => {
    await stageSharedCopy(PHOTO, coat);
    await stageSharedCopy(CUT, coat);
    expect(disk.files.get(PHOTO)).toEqual(CAMERA);
    expect(disk.files.get(CUT)).toEqual(PNG);
  });

  it('leaves nothing else of its making behind', async () => {
    const copy = await stageSharedCopy(PHOTO, coat);
    expect(inCache()).toEqual([copy]);
  });
});

/* A COPY IS NEVER DELETED WHILE AN APP IT WENT TO MAY STILL READ IT (ADR 0047).
   Quick Share, Bluetooth or an upload can read it long after the sheet closes,
   so each share's copy has a folder of its own, and only a day-old one goes. */
describe('how long a copy is kept', () => {
  it('keeps each share in a folder of its own, two of one name included', async () => {
    const first = await stageSharedCopy(PHOTO, coat, T0);
    const second = await stageSharedCopy(CUT, coat, T0);
    const third = await stageSharedCopy(PHOTO, coat, T0 + HOUR);
    expect(new Set([first, second, third]).size).toBe(3);
    expect(inCache().sort()).toEqual([first, second, third].sort());
    expect(first?.startsWith('file:///cache/shared/')).toBe(true);
  });

  it('keeps a copy through every share made within a day of it', async () => {
    const first = await stageSharedCopy(PHOTO, coat, T0);
    await stageSharedCopy(CUT, coat, T0 + 23 * HOUR);
    expect(disk.files.has(first!)).toBe(true);
  });

  it('sweeps a copy away at the first share more than a day after it', async () => {
    const first = await stageSharedCopy(PHOTO, coat, T0);
    const later = await stageSharedCopy(CUT, coat, T0 + 25 * HOUR);
    expect(inCache()).toEqual([later]);
    expect(first).not.toBe(later);
  });

  it('sweeps only day-old copies as the app opens', () => {
    sweepSharedCopies(T0);
    const old = 'file:///cache/shared/' + (T0 - 25 * HOUR) + '-0/';
    const fresh = 'file:///cache/shared/' + (T0 - 2 * HOUR) + '-1/';
    disk.dirs = new Set([...disk.dirs, 'file:///cache/shared/', old, fresh]);
    disk.files.set(old + 'Navy%20overcoat.jpg', CAMERA);
    disk.files.set(fresh + 'Camel%20scarf.png', PNG);
    sweepSharedCopies(T0);
    expect(inCache()).toEqual([fresh + 'Camel%20scarf.png']);
  });

  /* a folder the phone will not remove now is left for the next sweep, and
     the others still go (ADR 0047) */
  it('sweeps the other day-old copies when one cannot be removed', () => {
    const stuck = 'file:///cache/shared/' + (T0 - 26 * HOUR) + '-0/';
    const old = 'file:///cache/shared/' + (T0 - 25 * HOUR) + '-1/';
    disk.dirs = new Set([...disk.dirs, 'file:///cache/shared/', stuck, old]);
    disk.files.set(stuck + 'Navy%20overcoat.jpg', CAMERA);
    disk.files.set(old + 'Camel%20scarf.png', PNG);
    const refuse = jest.spyOn(FileSystem.Directory.prototype, 'delete').mockImplementationOnce(() => {
      throw new Error('busy');
    });
    sweepSharedCopies(T0);
    refuse.mockRestore();
    expect(inCache()).toEqual([stuck + 'Navy%20overcoat.jpg']);
  });

  /* a copy whose sheet never opened, the editor closed while it was made,
     is nobody's to read (ADR 0047) */
  it('removes a copy whose sheet never opened, and no other', async () => {
    const first = await stageSharedCopy(PHOTO, coat, T0);
    const second = await stageSharedCopy(CUT, coat, T0);
    removeSharedCopy(first!);
    expect(inCache()).toEqual([second]);
    expect([...disk.dirs].filter((uri) => uri.startsWith('file:///cache/shared/') && uri !== 'file:///cache/shared/')).toHaveLength(1);
  });

  it('removes nothing outside the shared folder', () => {
    removeSharedCopy(PHOTO);
    expect(disk.files.get(PHOTO)).toEqual(CAMERA);
    expect(disk.dirs.has('file:///documents/garments/')).toBe(true);
  });

  /* expo-file-system reads a uri as a URL, after any check on its text, so
     ".", ".." and their encoded forms are resolved only then (ADR 0047) */
  it.each([
    ['climbs out by ..', 'file:///cache/shared/../x.jpg'],
    ['climbs out by an encoded ..', 'file:///cache/shared/%2E%2E/x.jpg'],
    ['climbs out by an encoded .. in lower case', 'file:///cache/shared/%2e%2e/x.jpg'],
    ['names the shared folder by .', 'file:///cache/shared/./x.jpg'],
  ])('removes nothing for a copy whose uri %s', async (_how, uri) => {
    const kept = (await stageSharedCopy(PHOTO, coat, T0))!;
    disk.files.set('file:///cache/other.jpg', CAMERA);
    removeSharedCopy(uri);
    expect(disk.files.has(kept)).toBe(true);
    expect(disk.files.has('file:///cache/other.jpg')).toBe(true);
    expect(disk.dirs.has('file:///cache/shared/')).toBe(true);
  });

  it.each([
    ['beside the shared folder, its name starting the same', (copy: string) => copy.replace('/shared/', '/sharedX/')],
    ['loose in the shared folder', () => 'file:///cache/shared/x.jpg'],
    ['of another scheme', (copy: string) => copy.replace('file://', 'content://')],
    ['on a host', (copy: string) => copy.replace('file:///', 'file://host/')],
    ['with a doubled slash', (copy: string) => copy.replace('/shared/', '/shared//')],
    ['with an encoded slash', (copy: string) => copy.replace('/shared/', '/shared%2F')],
  ])('removes nothing for a copy %s', async (_where, uriFor) => {
    const kept = (await stageSharedCopy(PHOTO, coat, T0))!;
    removeSharedCopy(uriFor(kept));
    expect(disk.files.has(kept)).toBe(true);
    expect(disk.dirs.has('file:///cache/shared/')).toBe(true);
  });

  /* only a folder a share made, the moment and a count, is ever removed */
  it('removes nothing in a folder of the shared folder that no share named', () => {
    disk.dirs = new Set([...disk.dirs, 'file:///cache/shared/', 'file:///cache/shared/keep/']);
    disk.files.set('file:///cache/shared/keep/x.jpg', CAMERA);
    removeSharedCopy('file:///cache/shared/keep/x.jpg');
    expect(disk.files.has('file:///cache/shared/keep/x.jpg')).toBe(true);
  });

  /* the folder is held to the one its text names once the files module has
     resolved it, whatever the module does with it */
  it('removes nothing when the files module resolves the folder anywhere else', async () => {
    const kept = (await stageSharedCopy(PHOTO, coat, T0))!;
    disk.resolved.set(kept.slice(0, kept.lastIndexOf('/') + 1), 'file:///cache/');
    removeSharedCopy(kept);
    expect(disk.files.has(kept)).toBe(true);
    expect(disk.dirs.has('file:///cache/shared/')).toBe(true);
  });

  it('removes nothing in a folder beside it whose name starts the same', () => {
    disk.dirs = new Set([...disk.dirs, 'file:///cache/sharedX/', 'file:///cache/sharedX/' + T0 + '-0/']);
    const beside = 'file:///cache/sharedX/' + T0 + '-0/Navy%20overcoat.jpg';
    disk.files.set(beside, CAMERA);
    removeSharedCopy(beside);
    expect(disk.files.has(beside)).toBe(true);
  });

  it('never removes the shared folder itself, nor the other copies in it', async () => {
    const kept = await stageSharedCopy(PHOTO, coat, T0);
    disk.files.set('file:///cache/shared/loose.jpg', CAMERA);
    removeSharedCopy('file:///cache/shared/loose.jpg');
    expect(disk.dirs.has('file:///cache/shared/')).toBe(true);
    expect(disk.files.has(kept!)).toBe(true);
  });

  /* the copies kept before each share had a folder, loose in the shared folder,
     carry no time and are from an older build */
  it('sweeps a copy left loose by an older build', () => {
    disk.dirs = new Set([...disk.dirs, 'file:///cache/shared/']);
    disk.files.set('file:///cache/shared/Navy%20overcoat.jpg', CAMERA);
    sweepSharedCopies(T0);
    expect(inCache()).toEqual([]);
  });

});

describe('a copy that cannot be made', () => {
  it('is not made from a picture that is not there', async () => {
    disk.files.delete(PHOTO);
    await expect(stageSharedCopy(PHOTO, coat)).resolves.toBeNull();
  });

  it('is not made, and leaves nothing, when the picture cannot be drawn', async () => {
    drawing.mockState.fail = true;
    await expect(stageSharedCopy(PHOTO, coat)).rejects.toThrow();
    expect(inCache()).toEqual([]);
  });
});

/* NO LOCATION OR OTHER CAMERA METADATA LEAVES THE PHONE (ADR 0045). The copy
   is drawn again from the picture's pixels, which carries none of its EXIF. */
describe('what the copy carries', () => {
  it('carries no GPS from a photograph that has it', async () => {
    expect(carriesGps(CAMERA)).toBe(true);
    const copy = await stageSharedCopy(PHOTO, coat);
    expect(carriesGps(disk.files.get(copy!)!)).toBe(false);
  });

  /* The kept photograph is already a JPEG at 0.8. Saved again at 1 the copy
     would be several times its size for nothing to see; at 0.92 the second
     save loses too little to see (ADR 0046). */
  it('is drawn from the kept picture as a JPEG at 0.92', async () => {
    await stageSharedCopy(PHOTO, coat);
    expect(drawing.mockAsked).toEqual([{ source: PHOTO, format: 'jpeg', compress: 0.92 }]);
  });

  it('keeps a cut-out a lossless PNG, so its see-through background stays', async () => {
    expect(nameOf(await stageSharedCopy(CUT, coat))).toBe('Navy overcoat.png');
    expect(drawing.mockAsked).toEqual([{ source: CUT, format: 'png', compress: 1 }]);
  });

  /* EVERY PICTURE THE PHONE CAN DRAW SHARES (ADR 0046). One that can hold a
     see-through part is drawn again as a lossless PNG, so the part stays
     see-through; a photograph with none, a JPEG or a HEIC or HEIF with no
     alpha layer, as a JPEG. A kind the app does not know is asked of the phone
     all the same, as a PNG, since only the phone knows what it can draw. */
  it.each([
    ['a HEIC with no alpha layer', 'jpeg', HEIC],
    ['a HEIF with no alpha layer', 'jpeg', HEIF],
    ['a HEIC with an alpha layer', 'png', HEIC_ALPHA],
    ['a HEIF with an alpha layer', 'png', HEIF_ALPHA],
    ['a WebP', 'png', WEBP],
    ['a GIF', 'png', GIF],
    ['a TIFF', 'png', TIFF],
    ['a big-endian TIFF', 'png', TIFF_MM],
    ['a BMP', 'png', BMP],
    ['an AVIF', 'png', AVIF],
    ['a kind the app does not know', 'png', UNKNOWN],
  ] as const)('shares %s, drawn as a %s', async (_kind, format, bytes) => {
    const kept = 'file:///documents/garments/g1-000000000000999.img';
    disk.files.set(kept, bytes);
    expect(await stageSharedCopy(kept, coat)).not.toBeNull();
    expect(drawing.mockAsked).toEqual([{ source: kept, format, compress: format === 'jpeg' ? 0.92 : 1 }]);
  });
});

/* A kept file's name can lie: Android's library picker re-encodes a picture
   as JPEG and keeps the source's .webp, .gif or .bmp. The copy's extension is
   read from the copy's own first bytes (ADR 0045). */
describe("the copy's extension", () => {
  it.each([
    ['JPEG', CAMERA, 'jpg'],
    ['PNG', PNG, 'png'],
    ['HEIC', HEIC, 'heic'],
    ['HEIF', HEIF, 'heif'],
    ['WebP', WEBP, 'webp'],
  ] as const)('is read from the copy holding %s, whatever the kept name says', async (_kind, bytes, ext) => {
    const kept = 'file:///documents/garments/g1-000000000000999.bmp';
    disk.files.set(kept, CAMERA);
    drawing.mockState.drawn = bytes;
    expect(nameOf(await stageSharedCopy(kept, coat))).toBe('Navy overcoat.' + ext);
  });

  it('keeps no copy drawn as none of those', async () => {
    drawing.mockState.drawn = UNKNOWN;
    await expect(stageSharedCopy(PHOTO, coat)).resolves.toBeNull();
    expect(inCache()).toEqual([]);
  });

  it.each([
    ['jpg', CAMERA],
    ['png', PNG],
    ['webp', WEBP],
    ['gif', GIF],
    ['tiff', TIFF],
    ['tiff', TIFF_MM],
    ['bmp', BMP],
    ['heic', HEIC],
    ['heif', HEIF],
    ['avif', AVIF],
  ] as const)('reads %s from its first bytes alone', (kind, bytes) => {
    expect(kindOf(bytes)).toBe(kind);
  });

  it('reads no kind from bytes it does not know', () => {
    expect(kindOf(UNKNOWN)).toBeNull();
    expect(kindOf(Uint8Array.from([]))).toBeNull();
  });
});

describe("the copy's name", () => {
  it.each([
    ['Navy overcoat', 'Navy overcoat'],
    ['  Navy   overcoat  ', 'Navy overcoat'],
    ['Coat/Jacket: "best"?', 'Coat Jacket best'],
    ['back\\slash <and> pipe|star*', 'back slash and pipe star'],
    ['..hidden.', 'hidden'],
    ['Mum’s café coat', 'Mum’s café coat'],
  ])('makes %j into %j', (name, file) => {
    expect(fileNameFor({ name, category: 'Outerwear' })).toBe(file);
  });

  it.each(['', '   ', '/:*?', '...'])('falls back to the category for %j', (name) => {
    expect(fileNameFor({ name, category: 'Outerwear' })).toBe('Outerwear');
  });

  it('keeps a long name to 80 characters', () => {
    expect(fileNameFor({ name: 'a'.repeat(200), category: 'Tops' })).toHaveLength(80);
  });

  /* Windows keeps these names for devices, and a file so named that lands on a
     Windows computer cannot be opened or saved there (ADR 0046) */
  it.each([
    ['CON', 'CON_'],
    ['con', 'con_'],
    ['Prn', 'Prn_'],
    ['AUX', 'AUX_'],
    ['nul', 'nul_'],
    ['COM1', 'COM1_'],
    ['lpt9', 'lpt9_'],
    ['COM0', 'COM0_'],
    ['con.tar', 'con_.tar'],
    ['CONIN$', 'CONIN$_'],
    ['conout$', 'conout$_'],
    ['CONOUT$.txt', 'CONOUT$_.txt'],
    ['CONIN', 'CONIN'],
    ['Conout$ jacket', 'Conout$ jacket'],
    ['Console coat', 'Console coat'],
    ['COM10', 'COM10'],
    ['Auxiliary scarf', 'Auxiliary scarf'],
  ])('gives the device name %j a suffix, as %j', (name, file) => {
    expect(fileNameFor({ name, category: 'Outerwear' })).toBe(file);
  });

  /* an emoji is two UTF-16 units, and a name cut between them would end in
     half a character no phone or computer can show (ADR 0046) */
  it('cuts a long name on a whole character, never through one', () => {
    const smile = '😀';
    const name = fileNameFor({ name: 'a'.repeat(79) + smile + 'b'.repeat(10), category: 'Tops' });
    expect(name).toBe('a'.repeat(79) + smile);
    expect(() => encodeURIComponent(name)).not.toThrow();
  });

  /* What a person sees as one character can be several code points: a flag is
     two, a family joined by zero-width joiners is five, a skin tone or a
     keycap adds one or two. A cut between them leaves half a flag or a lone
     joiner (ADR 0046). */
  const flag = '\u{1F1E8}\u{1F1E6}';
  const family = '\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}';
  const thumb = '\u{1F44D}\u{1F3FD}';
  const keycap = '1\u{FE0F}\u{20E3}';
  const accent = 'e\u{301}';
  const england = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';

  it.each([
    ['a flag', flag],
    ['a family joined by zero-width joiners', family],
    ['a thumb with a skin tone', thumb],
    ['a keycap', keycap],
    ['a letter with a combining accent', accent],
    ["England's flag of tags", england],
  ])('cuts a long name before or after %s, never through it', (_what, character) => {
    const name = fileNameFor({ name: 'a'.repeat(79) + character + 'b'.repeat(10), category: 'Tops' });
    expect(name).toBe('a'.repeat(79) + character);
  });

  /* A file name holds 255 bytes on both phones, and an emoji can be eighteen:
     80 of them would make a copy no phone can write (ADR 0046) */
  it('keeps a name of wide characters to 200 bytes, cut on a whole one', () => {
    const name = fileNameFor({ name: family.repeat(80), category: 'Tops' });
    expect(Buffer.byteLength(name, 'utf8')).toBeLessThanOrEqual(200);
    expect(name.length).toBeGreaterThan(0);
    expect(graphemesOf(name).every((c) => c === family)).toBe(true);
  });

  /* Hermes has no Intl.Segmenter, so the app finds characters by its own rule;
     Node's Segmenter, which follows Unicode's, is the yardstick here */
  it.each([
    ['names of every kind', 'Navy overcoat ' + flag + ' ' + family + thumb + keycap + accent + england + ' Café ' + flag + flag],
    ['two flags side by side', flag + flag + flag],
    ['joiners and tones together', '\u{1F469}\u{1F3FD}\u{200D}\u{1F4BB}' + thumb + family],
  ])('finds the characters Unicode finds in %s', (_what, text) => {
    const unicode = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
    expect(graphemesOf(text)).toEqual(unicode);
  });
});
