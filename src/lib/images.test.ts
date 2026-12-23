import * as FileSystem from 'expo-file-system';

import { forgetImageKey, saveImageKey } from './imageKey';
import { cutout, hasImageService, pictureOf, render, wornPrompt } from './images';

/* The phone's files, by URI, with their bytes: each request is sent clean
   copies of its photographs (src/lib/sentPhoto.ts), made beside the cache. */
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
      disk.files.set(this.uri, new Uint8Array());
    }
    async write(bytes: Uint8Array) {
      disk.files.set(this.uri, bytes.slice());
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
const disk = (FileSystem as unknown as { mockDisk: { files: Map<string, Uint8Array>; dirs: Set<string> } }).mockDisk;

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const holds = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
/* a JPEG as a phone keeps it, its EXIF holding a GPS IFD and its XMP the place */
const tiffWithGps = [...ascii('MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 1, 0, 1, 0, 2, 0, 0, 0, 2, ...ascii('N'), 0, 0, 0, 0, 0, 0, 0];
const app1 = (body: number[]) => [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
const CAMERA_JPEG = Uint8Array.from([
  0xff, 0xd8,
  ...app1([...ascii('Exif'), 0, 0, ...tiffWithGps]),
  ...app1([...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<exif:GPSLatitude>43,39N</exif:GPSLatitude>')]),
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34,
  0xff, 0xd9,
]);
const CAMERA_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 3, ...ascii('tEXt'), ...ascii('GPS'), 0, 0, 0, 0, 0, 0, 0, 0, ...ascii('IEND'), 0xae, 0x42, 0x60, 0x82]);
/* every photograph a test names is kept, with GPS in it */
const KEPT = [
  'file:///g1-1.jpg',
  'file:///p.jpg',
  'file:///documents/garments/g1-1.jpg',
  'file:///documents/garments/g2-1.jpg',
  'file:///documents/reference/photo-1.jpg',
];
beforeEach(() => {
  disk.files = new Map([...KEPT.map((uri) => [uri, CAMERA_JPEG] as const), ['file:///documents/garments/g1-1.png', CAMERA_PNG]]);
  disk.dirs = new Set(['file:///documents/', 'file:///documents/garments/', 'file:///documents/reference/']);
});
const inCache = () => [...disk.files.keys()].filter((uri) => uri.startsWith('file:///cache/'));
/* the clean copies are made before the request goes, so a test that gives up
   on a request in flight waits for it to be in flight first */
const inFlight = async () => {
  for (let i = 0; i < 1000 && !(global.fetch as jest.Mock).mock.calls.length; i++) await Promise.resolve();
};

/* the first bytes of a PNG and of a JPEG, in base64, padded to whole groups */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAE=';
const JPEG = '/9j/4AAQSkZJRgABAQAAAQ==';
const KEY = 'sk-test-7Yb2';
const ENDPOINT = 'https://api.openai.com/v1/images/edits';

const realFetch = global.fetch;
const realFormData = global.FormData;
afterEach(() => {
  global.fetch = realFetch;
  global.FormData = realFormData;
  jest.useRealTimers();
});

function recordForm() {
  const appended: [string, unknown][] = [];
  global.FormData = jest.fn().mockImplementation(() => ({
    append: (name: string, value: unknown) => {
      appended.push([name, value]);
    },
  })) as unknown as typeof FormData;
  return appended;
}
const field = (form: [string, unknown][], name: string) => form.filter(([n]) => n === name).map(([, v]) => v);

/* OpenAI's answer: the picture as base64 in data[0].b64_json. What each
   image[] part held as the request went is kept in `sent`, read from the
   phone's files at that moment, since the copies go once it is answered. */
let sent: Uint8Array[] = [];
const answering = (b64: string, form?: [string, unknown][]) => {
  sent = [];
  global.fetch = jest.fn().mockImplementation(async () => {
    for (const part of form ? field(form, 'image[]') : []) sent.push(disk.files.get((part as { uri: string }).uri) ?? new Uint8Array());
    return { ok: true, status: 200, text: async () => JSON.stringify({ created: 1, data: [{ b64_json: b64 }] }) };
  }) as unknown as typeof fetch;
};

describe('pictureOf()', () => {
  const answer = (b64: unknown) => ({ created: 1, data: [{ b64_json: b64 }] });

  it('takes a PNG for a cut-out and a PNG or a JPEG for the outfit worn', () => {
    expect(pictureOf(answer(PNG), ['png'])).toEqual({ data: PNG, type: 'png' });
    expect(pictureOf(answer(JPEG), ['png', 'jpeg'])).toEqual({ data: JPEG, type: 'jpeg' });
  });

  it('refuses a JPEG as a cut-out, since it has no transparent ground', () => {
    expect(pictureOf(answer(JPEG), ['png'])).toBeNull();
  });

  it('refuses what is not base64 of an image in the first picture', () => {
    expect(pictureOf(answer('data:image/png;base64,' + PNG), ['png'])).toBeNull();
    expect(pictureOf(answer('aGVsbG8gd29ybGQ='), ['png', 'jpeg'])).toBeNull();
    expect(pictureOf(answer(PNG.slice(0, -1)), ['png'])).toBeNull();
    expect(pictureOf(answer(''), ['png'])).toBeNull();
    expect(pictureOf({ data: [{ url: 'https://example.com/a.png' }] }, ['png'])).toBeNull();
    expect(pictureOf({ data: [] }, ['png'])).toBeNull();
    expect(pictureOf({ image: PNG }, ['png'])).toBeNull();
    expect(pictureOf(null, ['png'])).toBeNull();
  });
});

describe('the key', () => {
  it('asks for pictures only once a key is kept', async () => {
    await forgetImageKey();
    expect(hasImageService()).toBe(false);
    await expect(cutout('file:///g1-1.jpg')).resolves.toEqual({ ok: false, failure: 'noService' });
    await saveImageKey('  ' + KEY + '\n');
    expect(hasImageService()).toBe(true);
    recordForm();
    answering(PNG);
    await cutout('file:///g1-1.jpg');
    expect(global.fetch).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ headers: { Authorization: 'Bearer ' + KEY } }));
    await forgetImageKey();
  });
});

describe('cutout()', () => {
  it('fails as noService with no key', async () => {
    await expect(cutout('file:///g1-1.jpg', { key: null })).resolves.toEqual({ ok: false, failure: 'noService' });
  });

  it('sends the photograph to OpenAI to be cut out onto a transparent PNG, and takes the PNG back', async () => {
    const form = recordForm();
    answering(PNG);
    await expect(cutout('file:///documents/garments/g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: true, picture: { data: PNG, type: 'png' } });
    expect(global.fetch).toHaveBeenCalledWith(
      ENDPOINT,
      expect.objectContaining({ method: 'POST', headers: { Authorization: 'Bearer ' + KEY } }),
    );
    expect(field(form, 'image[]')).toEqual([{ uri: expect.stringMatching(/^file:[/][/][/]cache[/]sending[/]/), name: 'photo-1.jpg', type: 'image/jpeg', bytes: expect.any(Function) }]);
    expect(field(form, 'model')).toEqual(['gpt-image-2.6-sunburst']);
    expect(field(form, 'background')).toEqual(['transparent']);
    expect(field(form, 'output_format')).toEqual(['png']);
    expect(field(form, 'quality')).toEqual(['medium']);
    expect(field(form, 'size')).toEqual(['1024x1536']);
    expect(field(form, 'prompt')[0]).toMatch(/transparent background/);
  });

  it('fails as malformed when the answer is not a PNG', async () => {
    recordForm();
    answering(JPEG);
    await expect(cutout('file:///g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: false, failure: 'malformed' });
  });

  it('fails as malformed when the answer is not JSON', async () => {
    recordForm();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'not json' }) as unknown as typeof fetch;
    await expect(cutout('file:///g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: false, failure: 'malformed' });
  });

  it.each([401, 403])('fails as refused when OpenAI answers %i, so Today can say the key is wrong', async (status) => {
    recordForm();
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status }) as unknown as typeof fetch;
    await expect(cutout('file:///g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: false, failure: 'refused' });
  });

  it.each([400, 429, 500])('fails as status when OpenAI answers %i', async (status) => {
    recordForm();
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status }) as unknown as typeof fetch;
    await expect(cutout('file:///g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: false, failure: 'status' });
  });

  it('fails as network when the request cannot be made', async () => {
    recordForm();
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    await expect(cutout('file:///g1-1.jpg', { key: KEY })).resolves.toEqual({ ok: false, failure: 'network' });
  });

  it('fails as timeout when no answer comes in time', async () => {
    jest.useFakeTimers();
    recordForm();
    global.fetch = jest.fn().mockImplementation(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    ) as unknown as typeof fetch;
    const asked = cutout('file:///g1-1.jpg', { key: KEY, timeoutMs: 1000 });
    await inFlight();
    jest.advanceTimersByTime(1000);
    await expect(asked).resolves.toEqual({ ok: false, failure: 'timeout' });
  });
});

describe('render()', () => {
  it('fails as noService with no key', async () => {
    await expect(render('file:///p.jpg', [{ uri: 'file:///g1-1.jpg', category: 'Tops' }], { key: null })).resolves.toEqual({
      ok: false,
      failure: 'noService',
    });
  });

  it('sends the person first, then each garment in the order worn, and takes the picture back', async () => {
    const form = recordForm();
    answering(JPEG);
    await expect(
      render(
        'file:///documents/reference/photo-1.jpg',
        [
          { uri: 'file:///documents/garments/g2-1.jpg', category: 'Outerwear' },
          { uri: 'file:///documents/garments/g1-1.png', category: 'Shoes' },
        ],
        { key: KEY },
      ),
    ).resolves.toEqual({ ok: true, picture: { data: JPEG, type: 'jpeg' } });
    const sending = expect.stringMatching(/^file:[/][/][/]cache[/]sending[/]/);
    expect(field(form, 'image[]')).toEqual([
      { uri: sending, name: 'photo-1.jpg', type: 'image/jpeg', bytes: expect.any(Function) },
      { uri: sending, name: 'photo-2.jpg', type: 'image/jpeg', bytes: expect.any(Function) },
      { uri: sending, name: 'photo-3.png', type: 'image/png', bytes: expect.any(Function) },
    ]);
    expect(field(form, 'prompt')).toEqual([wornPrompt(['Outerwear', 'Shoes'])]);
    expect(field(form, 'model')).toEqual(['gpt-image-2.6-sunburst']);
    expect(field(form, 'size')).toEqual(['1024x1536']);
    expect(field(form, 'background')).toEqual(['opaque']);
    expect(field(form, 'output_format')).toEqual(['jpeg']);
    expect(field(form, 'quality')).toEqual(['high']);
  });

  /* a picture no longer wanted is let go, not paid for to the end (ADR 0042) */
  it('stops asking, as cancelled, when its caller gives up', async () => {
    recordForm();
    global.fetch = jest.fn().mockImplementation(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    ) as unknown as typeof fetch;
    const giveUp = new AbortController();
    const asked = render('file:///p.jpg', [{ uri: 'file:///g1-1.jpg', category: 'Tops' }], { key: KEY, signal: giveUp.signal });
    await inFlight();
    giveUp.abort();
    await expect(asked).resolves.toEqual({ ok: false, failure: 'cancelled' });
    await expect(render('file:///p.jpg', [{ uri: 'file:///g1-1.jpg', category: 'Tops' }], { key: KEY, signal: giveUp.signal })).resolves.toEqual({
      ok: false,
      failure: 'cancelled',
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('takes a PNG as well as a JPEG', async () => {
    recordForm();
    answering(PNG);
    await expect(render('file:///p.jpg', [{ uri: 'file:///g1-1.jpg', category: 'Tops' }], { key: KEY })).resolves.toEqual({
      ok: true,
      picture: { data: PNG, type: 'png' },
    });
  });
});

/* NO CAMERA METADATA, LOCATION ABOVE ALL, REACHES OPENAI (ADR 0048). Each
   photograph in a request goes as a clean copy, the person's included, and the
   copies go once OpenAI has answered or the request has failed. */
describe('what the photographs carry to OpenAI', () => {
  it('sends a cut-out request no GPS, nor the place in its XMP', async () => {
    expect(holds(CAMERA_JPEG, 'GPS')).toBe(true);
    const form = recordForm();
    answering(PNG, form);
    await cutout('file:///documents/garments/g1-1.jpg', { key: KEY });
    expect(sent).toHaveLength(1);
    for (const bytes of sent) {
      expect(bytes.length).toBeGreaterThan(0);
      expect(holds(bytes, 'GPS')).toBe(false);
      expect(bytes.includes(0x88)).toBe(false);
    }
  });

  it('sends an outfit request no GPS, the reference photo of the person included', async () => {
    const form = recordForm();
    answering(JPEG, form);
    await render(
      'file:///documents/reference/photo-1.jpg',
      [
        { uri: 'file:///documents/garments/g2-1.jpg', category: 'Outerwear' },
        { uri: 'file:///documents/garments/g1-1.png', category: 'Shoes' },
      ],
      { key: KEY },
    );
    expect(sent).toHaveLength(3);
    for (const bytes of sent) {
      expect(bytes.length).toBeGreaterThan(0);
      expect(holds(bytes, 'GPS')).toBe(false);
    }
  });

  it('leaves the kept photographs as they were, and no copy behind once answered', async () => {
    const form = recordForm();
    answering(PNG, form);
    await cutout('file:///documents/garments/g1-1.jpg', { key: KEY });
    expect(disk.files.get('file:///documents/garments/g1-1.jpg')).toEqual(CAMERA_JPEG);
    expect(inCache()).toEqual([]);
  });

  it('leaves no copy behind when the request fails', async () => {
    recordForm();
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    await cutout('file:///documents/garments/g1-1.jpg', { key: KEY });
    expect(inCache()).toEqual([]);
  });

  it('fails as unreadable, asking nothing, when a photograph cannot be read', async () => {
    recordForm();
    answering(JPEG);
    disk.files.delete('file:///documents/garments/g2-1.jpg');
    await expect(
      render('file:///documents/reference/photo-1.jpg', [{ uri: 'file:///documents/garments/g2-1.jpg', category: 'Tops' }], { key: KEY }),
    ).resolves.toEqual({ ok: false, failure: 'unreadable' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(inCache()).toEqual([]);
  });
});

describe('wornPrompt()', () => {
  it('numbers each garment after the person and names it by what it is, never by what it is called', () => {
    const prompt = wornPrompt(['Outerwear', 'Sweaters', 'Bottoms', 'Shoes']);
    expect(prompt).toContain('image 2 is outerwear, image 3 is a sweater, image 4 is bottoms, image 5 is shoes');
    expect(prompt).toMatch(/^The first image is a photograph of a person\./);
  });
});
