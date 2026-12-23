import * as FileSystem from 'expo-file-system';

import { keepGarmentCutout, loadGarmentCutout, makeCutouts, removeGarmentCutout } from './garmentCutout';
import { saveImageKey } from './imageKey';
import * as images from './images';

jest.mock('expo-file-system', () => {
  const disk = { files: new Map<string, string>(), dirs: new Set<string>(), failWrite: false, duringWrite: () => {} };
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
      disk.duringWrite();
      disk.files.set(this.uri, data);
    }
    async move(to: { uri: string }) {
      const data = disk.files.get(this.uri);
      if (data === undefined) throw new Error('nothing to move');
      disk.files.delete(this.uri);
      disk.files.set(to.uri, data);
      this.uri = to.uri;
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

const disk = (FileSystem as unknown as { mockDisk: { files: Map<string, string>; dirs: Set<string>; failWrite: boolean; duringWrite: () => void } }).mockDisk;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAE=';

beforeEach(() => {
  disk.files.clear();
  disk.dirs.clear();
  disk.failWrite = false;
  disk.duringWrite = () => {};
  jest.restoreAllMocks();
});

describe('keeping a cut-out', () => {
  it('keeps it as a PNG named after the photograph it was cut from', async () => {
    const kept = await keepGarmentCutout('file:///documents/garments/g7-000000000000123.jpg', PNG);
    expect(kept).toEqual({ ok: true, uri: 'file:///documents/cutouts/g7-000000000000123.png' });
    expect(disk.files.get('file:///documents/cutouts/g7-000000000000123.png')).toBe(PNG);
    expect(loadGarmentCutout('file:///documents/garments/g7-000000000000123.jpg')).toBe('file:///documents/cutouts/g7-000000000000123.png');
  });

  it('finds none for a newer photograph of the same garment', async () => {
    await keepGarmentCutout('file:///documents/garments/g7-000000000000123.jpg', PNG);
    expect(loadGarmentCutout('file:///documents/garments/g7-000000000000456.jpg')).toBeNull();
  });

  it('finds none without a photograph or with nothing kept', () => {
    expect(loadGarmentCutout(null)).toBeNull();
    expect(loadGarmentCutout('file:///documents/garments/g7-1.jpg')).toBeNull();
  });

  /* The editor finds a cut-out by its name alone, so a name that existed
     before its bytes were written would be shared empty (ADR 0045). */
  it('is never found empty or half-written while it is being kept', async () => {
    const photo = 'file:///documents/garments/g7-1.jpg';
    const seen: (string | null)[] = [];
    disk.duringWrite = () => void seen.push(loadGarmentCutout(photo));
    await keepGarmentCutout(photo, PNG);
    expect(seen).toEqual([null]);
    expect(loadGarmentCutout(photo)).toBe('file:///documents/cutouts/g7-1.png');
    expect([...disk.files]).toEqual([['file:///documents/cutouts/g7-1.png', PNG]]);
  });

  it('leaves no half-written file when the write fails', async () => {
    disk.failWrite = true;
    await expect(keepGarmentCutout('file:///documents/garments/g7-1.jpg', PNG)).resolves.toEqual({ ok: false });
    expect(loadGarmentCutout('file:///documents/garments/g7-1.jpg')).toBeNull();
    expect(disk.files.size).toBe(0);
  });

  it('removes every cut-out of a garment by its id, and only that garment', async () => {
    await keepGarmentCutout('file:///documents/garments/g7-1.jpg', PNG);
    await keepGarmentCutout('file:///documents/garments/g70-1.jpg', PNG);
    expect(removeGarmentCutout('g7')).toEqual({ ok: true });
    expect(loadGarmentCutout('file:///documents/garments/g7-1.jpg')).toBeNull();
    expect(loadGarmentCutout('file:///documents/garments/g70-1.jpg')).not.toBeNull();
  });
});

describe('makeCutouts()', () => {
  const withService = () => jest.spyOn(images, 'hasImageService').mockReturnValue(true);

  it('asks nothing with no OpenAI key', async () => {
    jest.spyOn(images, 'hasImageService').mockReturnValue(false);
    const asked = jest.spyOn(images, 'cutout');
    await makeCutouts({ g1: 'file:///documents/garments/g1-a.jpg' });
    expect(asked).not.toHaveBeenCalled();
  });

  it('cuts each photograph with no cut-out, keeps it, and says which garment has one', async () => {
    withService();
    const asked = jest.spyOn(images, 'cutout').mockResolvedValue({ ok: true, picture: { data: PNG, type: 'png' } });
    await keepGarmentCutout('file:///documents/garments/g2-b.jpg', PNG);
    const made: [string, string][] = [];
    await makeCutouts({ g1: 'file:///documents/garments/g1-b.jpg', g2: 'file:///documents/garments/g2-b.jpg', g3: null }, (id, uri) =>
      made.push([id, uri]),
    );
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith('file:///documents/garments/g1-b.jpg');
    expect(made).toEqual([['g1', 'file:///documents/cutouts/g1-b.png']]);
  });

  it('asks for a photograph once per launch, even when the answer failed', async () => {
    withService();
    const asked = jest.spyOn(images, 'cutout').mockResolvedValue({ ok: false, failure: 'network' });
    await makeCutouts({ g4: 'file:///documents/garments/g4-c.jpg' });
    await makeCutouts({ g4: 'file:///documents/garments/g4-c.jpg' });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(loadGarmentCutout('file:///documents/garments/g4-c.jpg')).toBeNull();
  });

  /* A key fixed in You is used at once (ADR 0043): what it refused under the
     old one is asked again in the same launch. */
  it('asks again in the same launch once the key in You has changed', async () => {
    withService();
    const asked = jest.spyOn(images, 'cutout').mockResolvedValue({ ok: false, failure: 'refused' });
    await makeCutouts({ g6: 'file:///documents/garments/g6-e.jpg' });
    await makeCutouts({ g6: 'file:///documents/garments/g6-e.jpg' });
    expect(asked).toHaveBeenCalledTimes(1);
    await saveImageKey('sk-test-another-1234');
    await makeCutouts({ g6: 'file:///documents/garments/g6-e.jpg' });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  /* OpenAI answered and charged for it: a later launch, or a new key, does
     not ask again for the same photograph, and a new photograph is asked. */
  it.each([
    ['an answer that is not a PNG cut-out', () => jest.spyOn(images, 'cutout').mockResolvedValue({ ok: false, failure: 'malformed' })],
    [
      'a cut-out the phone could not keep',
      () => {
        disk.failWrite = true;
        return jest.spyOn(images, 'cutout').mockResolvedValue({ ok: true, picture: { data: PNG, type: 'png' } });
      },
    ],
  ])('never asks again for a photograph after %s', async (_case, answering) => {
    withService();
    const asked = answering();
    const photo = 'file:///documents/garments/g7-' + (disk.failWrite ? 'f' : 'g') + '.jpg';
    await makeCutouts({ g7: photo });
    disk.failWrite = false;
    await saveImageKey('sk-test-afresh-' + photo.slice(-5, -4));
    await makeCutouts({ g7: photo });
    expect(asked).toHaveBeenCalledTimes(1);
    await makeCutouts({ g7: 'file:///documents/garments/g7-h' + photo.slice(-5, -4) + '.jpg' });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('asks again on a later launch after a failure that cost nothing, such as the network', async () => {
    withService();
    const asked = jest.spyOn(images, 'cutout').mockResolvedValue({ ok: false, failure: 'network' });
    await makeCutouts({ g8: 'file:///documents/garments/g8-i.jpg' });
    await saveImageKey('sk-test-afresh-network');
    await makeCutouts({ g8: 'file:///documents/garments/g8-i.jpg' });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('removes the mark with the garment, as its cut-out', async () => {
    withService();
    jest.spyOn(images, 'cutout').mockResolvedValue({ ok: false, failure: 'malformed' });
    await makeCutouts({ g9: 'file:///documents/garments/g9-j.jpg' });
    expect(disk.files.has('file:///documents/cutouts/g9-j.tried')).toBe(true);
    removeGarmentCutout('g9');
    expect(disk.files.has('file:///documents/cutouts/g9-j.tried')).toBe(false);
  });

  it('does not send a photograph twice when two calls overlap', async () => {
    withService();
    let answer: (v: images.ImageResult) => void = () => {};
    const asked = jest.spyOn(images, 'cutout').mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const first = makeCutouts({ g5: 'file:///documents/garments/g5-d.jpg' });
    const second = makeCutouts({ g5: 'file:///documents/garments/g5-d.jpg' });
    answer({ ok: true, picture: { data: PNG, type: 'png' } });
    await Promise.all([first, second]);
    expect(asked).toHaveBeenCalledTimes(1);
  });
});
