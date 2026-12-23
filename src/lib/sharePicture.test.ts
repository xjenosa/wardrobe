import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Alert } from 'react-native';

import * as sharedCopy from './sharedCopy';
import { sharePicture } from './sharePicture';

/* The phone's files, by URI, and a folder picker that should never open. The
   copy a share sends is sharedCopy.ts's, which has its own tests; here it
   stands in by name. */
jest.mock('expo-file-system', () => {
  const disk = { files: new Set<string>() };
  class File {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists() {
      return disk.files.has(this.uri);
    }
  }
  class Directory {
    static pickDirectoryAsync = jest.fn(async () => new Directory());
  }
  return { File, Directory, mockDisk: disk };
});

const disk = (FileSystem as unknown as { mockDisk: { files: Set<string> } }).mockDisk;
const pickFolder = FileSystem.Directory.pickDirectoryAsync as unknown as jest.Mock;
const share = Sharing.shareAsync as jest.Mock;
const hasSheet = Sharing.isAvailableAsync as jest.Mock;

const CUT = 'file:///documents/cutouts/g1-000000000000123.png';
const PHOTO = 'file:///documents/garments/g1-000000000000123.jpg';
const coat = { name: 'Navy overcoat', category: 'Outerwear' };
const copyOf = (uri: string) => 'file:///cache/shared/Navy overcoat' + (uri.endsWith('.png') ? '.png' : '.jpg');

const realFetch = global.fetch;
let fetched: jest.Mock;
let staged: jest.SpyInstance;

beforeEach(() => {
  jest.restoreAllMocks();
  disk.files = new Set([CUT, PHOTO]);
  share.mockReset().mockResolvedValue(undefined);
  hasSheet.mockReset().mockResolvedValue(true);
  pickFolder.mockClear();
  staged = jest.spyOn(sharedCopy, 'stageSharedCopy').mockImplementation(async (uri) => copyOf(uri));
  fetched = jest.fn();
  global.fetch = fetched as unknown as typeof fetch;
});

afterAll(() => {
  global.fetch = realFetch;
});

describe('with a share sheet', () => {
  it('hands the sheet the copy of the picture, and nothing with it', async () => {
    await sharePicture(PHOTO, coat);
    expect(staged).toHaveBeenCalledWith(PHOTO, coat);
    expect(share.mock.calls).toEqual([[copyOf(PHOTO)]]);
  });

  it('never hands the sheet the kept file', async () => {
    await sharePicture(CUT, coat);
    expect(share).not.toHaveBeenCalledWith(CUT);
    expect(share.mock.calls).toEqual([[copyOf(CUT)]]);
  });

  it('itself asks no server anything', async () => {
    await sharePicture(CUT, coat);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('says nothing when the sheet is closed without sending', async () => {
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
  });

  it('says nothing when the sheet refuses', async () => {
    const asked = jest.spyOn(Alert, 'alert');
    share.mockRejectedValueOnce(new Error('another share is open'));
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });

  it('sends nothing and says nothing when no copy can be made', async () => {
    const asked = jest.spyOn(Alert, 'alert');
    staged.mockResolvedValueOnce(null);
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
    staged.mockRejectedValueOnce(new Error('disk full'));
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
    expect(share).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });

  /* the editor closed while the copy was made: no sheet over the closet, and
     the copy goes, since nobody will read it (ADR 0047) */
  it('opens no sheet once the editor has closed, and removes the copy', async () => {
    const removed = jest.spyOn(sharedCopy, 'removeSharedCopy').mockImplementation(() => {});
    await sharePicture(CUT, coat, () => false);
    expect(share).not.toHaveBeenCalled();
    expect(removed).toHaveBeenCalledWith(copyOf(CUT));
  });

  /* The one-sheet guard is the open editor's (ADR 0045), so a sheet that never
     closes cannot hold Share for any other editor. */
  it('holds nothing between calls, even while a sheet stays open', async () => {
    share.mockImplementationOnce(() => new Promise<void>(() => {}));
    void sharePicture(CUT, coat);
    await sharePicture(PHOTO, coat);
    expect(share.mock.calls).toEqual([[copyOf(CUT)], [copyOf(PHOTO)]]);
  });
});

describe('a picture that cannot be read', () => {
  it('sends nothing and says nothing', async () => {
    disk.files.delete(CUT);
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
    expect(staged).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  });
});

/* Every phone has the sheet and the app has no web build, so a share module
   that says it has none is answered with nothing, not a second way out. */
describe('with no share sheet', () => {
  it('does nothing: no sheet, no folder, no copy and nothing said', async () => {
    const asked = jest.spyOn(Alert, 'alert');
    hasSheet.mockResolvedValue(false);
    await expect(sharePicture(CUT, coat)).resolves.toBeUndefined();
    expect(share).not.toHaveBeenCalled();
    expect(staged).not.toHaveBeenCalled();
    expect(pickFolder).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });
});
