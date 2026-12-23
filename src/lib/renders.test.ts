import * as FileSystem from 'expo-file-system';

import * as images from './images';
import { drawOutfit, forgetRenders, keepRender, loadRender, pictureKey, touchRender } from './renders';

jest.mock('expo-file-system', () => {
  const disk = { files: new Map<string, string>(), dirs: new Set<string>(), failWrite: false };
  const uriOf = (parts: (string | { uri: string })[]) => parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    create() {
      disk.files.set(this.uri, '');
    }
    async write(data: string) {
      if (disk.failWrite) throw new Error('disk full');
      disk.files.set(this.uri, data);
    }
    writeSync(data: string) {
      if (disk.failWrite) throw new Error('disk full');
      disk.files.set(this.uri, data);
    }
    textSync() {
      return disk.files.get(this.uri) ?? '';
    }
    delete() {
      disk.files.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return disk.dirs.has(this.uri);
    }
    create() {
      disk.dirs.add(this.uri);
    }
    list() {
      return [...disk.files.keys()].filter((f) => f.startsWith(this.uri + '/')).map((f) => new File(f));
    }
  }
  return { File, Directory, Paths: { document: { uri: 'file:///documents' } }, mockDisk: disk };
});

const disk = (FileSystem as unknown as { mockDisk: { files: Map<string, string>; dirs: Set<string>; failWrite: boolean } }).mockDisk;
const JPEG = '/9j/4AAQSkZJRgABAQAAAQ==';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAE=';
const renders = () => [...disk.files.keys()].filter((f) => f.startsWith('file:///documents/renders/') && !f.endsWith('/index.json'));

beforeEach(() => {
  disk.files.clear();
  disk.dirs.clear();
  disk.failWrite = false;
  jest.restoreAllMocks();
});

describe('keeping a picture', () => {
  it('keeps it under its key, with its own type, and finds it again', async () => {
    const kept = await keepRender('outfit A', { data: JPEG, type: 'jpeg' }, 1);
    expect(kept).toMatchObject({ ok: true });
    const uri = (kept as { uri: string }).uri;
    expect(uri).toMatch(/^file:\/\/\/documents\/renders\/[0-9a-z]+\.jpg$/);
    expect(disk.files.get(uri)).toBe(JPEG);
    expect(loadRender('outfit A')).toBe(uri);
    expect(loadRender('outfit B')).toBeNull();
  });

  it('keeps a PNG as a PNG', async () => {
    const kept = await keepRender('outfit A', { data: PNG, type: 'png' }, 1);
    expect((kept as { uri: string }).uri).toMatch(/\.png$/);
  });

  it('keeps eight, and deletes the one used longest ago', async () => {
    for (let i = 1; i <= 10; i++) await keepRender('outfit ' + i, { data: JPEG, type: 'jpeg' }, i);
    expect(renders()).toHaveLength(8);
    expect(loadRender('outfit 1')).toBeNull();
    expect(loadRender('outfit 2')).toBeNull();
    expect(loadRender('outfit 3')).not.toBeNull();
    expect(loadRender('outfit 10')).not.toBeNull();
  });

  /* Drawn on Today is used: the first picture made, drawn again since, is
     never the one dropped and paid for again (docs/States.md). */
  it('keeps a picture drawn since over newer ones that were not', async () => {
    for (let i = 1; i <= 8; i++) await keepRender('outfit ' + i, { data: JPEG, type: 'jpeg' }, i);
    touchRender('outfit 1', 9);
    await keepRender('outfit 9', { data: JPEG, type: 'jpeg' }, 10);
    expect(loadRender('outfit 1')).not.toBeNull();
    expect(loadRender('outfit 2')).toBeNull();
    expect(renders()).toHaveLength(8);
  });

  it('counts a picture drawOutfit finds as used', async () => {
    for (let i = 1; i <= 8; i++) await keepRender('outfit ' + i, { data: JPEG, type: 'jpeg' }, i);
    jest.spyOn(Date, 'now').mockReturnValue(9);
    await drawOutfit('outfit 1', 'file:///p.jpg', []);
    jest.mocked(Date.now).mockRestore();
    await keepRender('outfit 9', { data: JPEG, type: 'jpeg' }, 10);
    expect(loadRender('outfit 1')).not.toBeNull();
    expect(loadRender('outfit 2')).toBeNull();
  });

  /* A picture is what the index names: an index that is not one names none,
     and a file it does not name is cleared the next time one is kept. */
  it('reads an index that is not one as nothing kept, and clears what it does not name', async () => {
    await keepRender('outfit A', { data: JPEG, type: 'jpeg' }, 1);
    disk.files.set('file:///documents/renders/index.json', 'not json');
    expect(loadRender('outfit A')).toBeNull();
    disk.files.set('file:///documents/renders/000000000000001-old.jpg', JPEG);
    await keepRender('outfit B', { data: JPEG, type: 'jpeg' }, 2);
    expect(renders()).toEqual([loadRender('outfit B')]);
  });

  /* None of them can be drawn again (ADR 0042). */
  it('removes every picture drawn from a photograph removed, and no other', async () => {
    const person = 'file:///documents/reference/photo-000000000000001.jpg';
    await keepRender('outfit A', { data: JPEG, type: 'jpeg' }, 1, [person, 'file:///documents/garments/g1-000000000000001.jpg']);
    await keepRender('outfit B', { data: JPEG, type: 'jpeg' }, 2, [person, 'file:///documents/garments/g2-000000000000001.jpg']);
    forgetRenders(['file:///elsewhere/garments/g1-000000000000001.jpg']);
    expect(loadRender('outfit A')).toBeNull();
    expect(loadRender('outfit B')).not.toBeNull();
    expect(renders()).toHaveLength(1);
    forgetRenders([person]);
    expect(loadRender('outfit B')).toBeNull();
    expect(renders()).toHaveLength(0);
  });

  it('keeps what drawOutfit drew from, so its photographs take it with them', async () => {
    jest.spyOn(images, 'render').mockResolvedValue({ ok: true, picture: { data: JPEG, type: 'jpeg' } });
    await drawOutfit('outfit E', 'file:///documents/reference/photo-000000000000001.jpg', [{ uri: 'file:///documents/garments/g3-1.jpg', category: 'Bottoms' }]);
    forgetRenders(['file:///documents/garments/g3-1.jpg']);
    expect(loadRender('outfit E')).toBeNull();
  });

  it('leaves no half-written file when the write fails', async () => {
    disk.failWrite = true;
    await expect(keepRender('outfit A', { data: JPEG, type: 'jpeg' }, 1)).resolves.toEqual({ ok: false });
    expect(renders()).toHaveLength(0);
  });
});

/* A picture is filed under the names of the photographs it was drawn from,
   never their folders, and the category each garment's prompt names. */
describe('pictureKey()', () => {
  const outfit = (folder: string, shoes = 'Shoes' as const) => [
    { uri: folder + '/garments/g2-000000000000002.jpg', category: 'Outerwear' as const },
    { uri: folder + '/garments/g1-000000000000001.jpg', category: shoes },
  ];
  const before = 'file:///var/mobile/Containers/Data/Application/AAAA/Documents';
  const after = 'file:///var/mobile/Containers/Data/Application/BBBB/Documents';

  it('is the same once the phone has moved the app’s documents', () => {
    expect(pictureKey(before + '/reference/photo-000000000000001.jpg', outfit(before))).toBe(
      pictureKey(after + '/reference/photo-000000000000001.jpg', outfit(after)),
    );
  });

  it('changes with a new photograph of the person or of a garment', () => {
    const key = pictureKey(before + '/reference/photo-000000000000001.jpg', outfit(before));
    expect(pictureKey(before + '/reference/photo-000000000000009.jpg', outfit(before))).not.toBe(key);
    const reshot = [outfit(before)[0], { ...outfit(before)[1], uri: before + '/garments/g1-000000000000009.jpg' }];
    expect(pictureKey(before + '/reference/photo-000000000000001.jpg', reshot)).not.toBe(key);
  });

  /* the prompt names each garment by its category (ADR 0043) */
  it('changes with a garment’s category, which its prompt names', () => {
    const key = pictureKey(before + '/reference/photo-000000000000001.jpg', outfit(before));
    expect(pictureKey(before + '/reference/photo-000000000000001.jpg', outfit(before, 'Accessories' as 'Shoes'))).not.toBe(key);
  });
});

describe('drawOutfit()', () => {
  const outfit = [
    { uri: 'file:///g2.jpg', category: 'Outerwear' as const },
    { uri: 'file:///g1.jpg', category: 'Shoes' as const },
  ];
  it('asks the service once, in the order given, and keeps the picture', async () => {
    const asked = jest.spyOn(images, 'render').mockResolvedValue({ ok: true, picture: { data: JPEG, type: 'jpeg' } });
    const made = await drawOutfit('outfit A', 'file:///p.jpg', outfit);
    expect(asked).toHaveBeenCalledWith('file:///p.jpg', outfit, { signal: undefined });
    expect(made).toEqual({ ok: true, uri: loadRender('outfit A') });
    await drawOutfit('outfit A', 'file:///p.jpg', outfit);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('hands its caller giving up on to the request', async () => {
    const asked = jest.spyOn(images, 'render').mockResolvedValue({ ok: false, failure: 'cancelled' });
    const giveUp = new AbortController();
    await expect(drawOutfit('outfit F', 'file:///p.jpg', outfit, giveUp.signal)).resolves.toEqual({ ok: false, failure: 'cancelled' });
    expect(asked).toHaveBeenCalledWith('file:///p.jpg', outfit, { signal: giveUp.signal });
    expect(renders()).toHaveLength(0);
  });

  it('shares one ask between two calls for the same picture', async () => {
    let answer: (v: images.ImageResult) => void = () => {};
    const asked = jest.spyOn(images, 'render').mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const first = drawOutfit('outfit B', 'file:///p.jpg', outfit);
    const second = drawOutfit('outfit B', 'file:///p.jpg', outfit);
    answer({ ok: true, picture: { data: JPEG, type: 'jpeg' } });
    const [a, b] = await Promise.all([first, second]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('keeps nothing when OpenAI fails, says why, and asks again next time', async () => {
    const asked = jest.spyOn(images, 'render').mockResolvedValue({ ok: false, failure: 'refused' });
    await expect(drawOutfit('outfit C', 'file:///p.jpg', outfit)).resolves.toEqual({ ok: false, failure: 'refused' });
    expect(renders()).toHaveLength(0);
    await drawOutfit('outfit C', 'file:///p.jpg', outfit);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('says notKept when the picture came but could not be kept', async () => {
    jest.spyOn(images, 'render').mockResolvedValue({ ok: true, picture: { data: JPEG, type: 'jpeg' } });
    disk.failWrite = true;
    await expect(drawOutfit('outfit D', 'file:///p.jpg', outfit)).resolves.toEqual({ ok: false, failure: 'notKept' });
  });
});
