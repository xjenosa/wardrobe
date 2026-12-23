/* cloud.ts ITSELF, which every other test replaces with __mocks__/cloud.ts
   (jest.setup.ts). No test loads the Firebase SDK (ADR 0033), so here the SDK
   is a stand-in too, one that behaves as the SDK does where the store relies
   on it: with no network, getDocs answers from the SDK's own cache, which after
   a launch is empty, and getDocsFromServer fails. Like the SDK, it fails with an
   error whose code says why. */
jest.unmock('./cloud');

type Data = Record<string, unknown>;
const mockSdk = {
  online: true,
  docs: new Map<string, Data>(),
  /* how long each call takes to answer, Infinity for never */
  signInMs: 0,
  answerMs: 0,
  /* the anonymous account the SDK keeps in the storage it was handed, which
     outlives a launch, and what it was handed */
  kept: null as { uid: string } | null,
  storage: undefined as unknown,
  signIns: 0,
  lastRead: '',
  started: false,
  /* the code Firestore refuses or fails a read or a write with, '' for none */
  failure: '',
};
const mockFailure = (code: string) => Object.assign(new Error(code), { code });
const mockAfter = <T>(ms: number, answer: () => T): Promise<T> =>
  new Promise((resolve, reject) => {
    if (ms === Infinity) return;
    setTimeout(() => {
      try {
        resolve(answer());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });

jest.mock('firebase/app', () => ({
  getApps: () => [],
  initializeApp: () => {
    mockSdk.started = true;
    return {};
  },
}));
/* As the SDK does, the kept account is current only once authStateReady has
   read it back from storage. */
jest.mock('firebase/auth', () => ({
  getReactNativePersistence: (storage: unknown) => ({ storage }),
  initializeAuth: (_app: unknown, deps: { persistence: { storage: unknown } }) => {
    mockSdk.storage = deps.persistence.storage;
    const auth = {
      currentUser: null as { uid: string } | null,
      authStateReady: async () => {
        auth.currentUser = mockSdk.kept;
      },
    };
    return auth;
  },
  signInAnonymously: () =>
    mockAfter(mockSdk.signInMs, () => {
      if (!mockSdk.online) throw mockFailure('auth/network-request-failed');
      mockSdk.signIns += 1;
      mockSdk.kept = { uid: 'phone-' + mockSdk.signIns };
      return { user: mockSdk.kept };
    }),
}));
jest.mock('firebase/firestore', () => {
  const snapshot = (fromCache: boolean) => ({
    docs: fromCache ? [] : [...mockSdk.docs].map(([id, data]) => ({ id, data: () => data })),
    metadata: { fromCache },
  });
  return {
    getFirestore: () => ({}),
    collection: (_db: unknown, ...path: string[]) => path.join('/'),
    doc: (collection: string, id: string) => collection + '/' + id,
    deleteField: () => 'deleted',
    getDocs: () => mockAfter(mockSdk.answerMs, () => snapshot(!mockSdk.online)),
    getDocsFromServer: (garments: string) =>
      mockAfter(mockSdk.answerMs, () => {
        mockSdk.lastRead = garments;
        if (!mockSdk.online) throw mockFailure('unavailable');
        if (mockSdk.failure) throw mockFailure(mockSdk.failure);
        return snapshot(false);
      }),
    writeBatch: () => ({
      set() {},
      update() {},
      delete() {},
      commit: () =>
        mockAfter(mockSdk.answerMs, () => {
          if (mockSdk.failure) throw mockFailure(mockSdk.failure);
        }),
    }),
  };
});

const settings = {
  EXPO_PUBLIC_FIREBASE_API_KEY: 'key',
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: 'wardrobe.example',
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'wardrobe',
  EXPO_PUBLIC_FIREBASE_APP_ID: 'app',
};

/* cloud.ts reads its settings and keeps its account as it loads, so each test
   loads its own, with every setting or with the ones it names left out. */
function load(...missing: (keyof typeof settings)[]): typeof import('./cloud') {
  Object.assign(process.env, settings);
  for (const name of missing) delete process.env[name];
  let cloud!: typeof import('./cloud');
  jest.isolateModules(() => {
    cloud = jest.requireActual<typeof import('./cloud')>('./cloud');
  });
  return cloud;
}

beforeEach(() => {
  Object.assign(mockSdk, { online: true, signInMs: 0, answerMs: 0, kept: null, storage: undefined, signIns: 0, lastRead: '', started: false, failure: '' });
  mockSdk.docs.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  for (const name of Object.keys(settings)) delete process.env[name];
});

describe('readGarments()', () => {
  it('reads every garment document', async () => {
    mockSdk.docs.set('g1', { name: 'Navy overcoat', addedAt: 1 });
    await expect(load().readGarments()).resolves.toEqual([{ id: 'g1', data: { name: 'Navy overcoat', addedAt: 1 } }]);
  });

  /* An answer from the empty cache would read as a closet that owns nothing,
     the one thing the Closet must never say when it could not read (States.md),
     and the store would keep it as the copy on the phone. */
  it('fails with no network, rather than answering from the empty cache', async () => {
    mockSdk.docs.set('g1', { name: 'Navy overcoat', addedAt: 1 });
    mockSdk.online = false;
    await expect(load().readGarments()).rejects.toThrow();
  });
});

/* Firestore never gives up on its own, so ten seconds is all a call gets
   (ADR 0033), counted from when it is made. */
describe('ten seconds', () => {
  const track = (work: Promise<unknown>) => {
    const call = { outcome: 'waiting' };
    work.then(
      () => (call.outcome = 'answered'),
      () => (call.outcome = 'failed'),
    );
    return call;
  };

  it.each([
    ['a read', (cloud: typeof import('./cloud')) => cloud.readGarments()],
    ['a write', (cloud: typeof import('./cloud')) => cloud.commitGarments([{ op: 'delete', id: 'g1' }])],
  ])('is all %s that never answers gets', async (_what, make) => {
    jest.useFakeTimers();
    mockSdk.answerMs = Infinity;
    const call = track(make(load()));
    await jest.advanceTimersByTimeAsync(9_999);
    expect(call.outcome).toBe('waiting');
    await jest.advanceTimersByTimeAsync(1);
    expect(call.outcome).toBe('failed');
  });

  it('takes in the sign-in the call waits for', async () => {
    jest.useFakeTimers();
    mockSdk.signInMs = 6_000;
    mockSdk.answerMs = 6_000;
    const call = track(load().readGarments());
    await jest.advanceTimersByTimeAsync(10_000);
    expect(call.outcome).toBe('failed');
  });

  it('is enough for a sign-in and a call that answer within it', async () => {
    jest.useFakeTimers();
    mockSdk.signInMs = 4_000;
    mockSdk.answerMs = 4_000;
    const call = track(load().readGarments());
    await jest.advanceTimersByTimeAsync(8_000);
    expect(call.outcome).toBe('answered');
  });
});

/* FIRESTORE THAT CANNOT BE REACHED IS TOLD FROM FIRESTORE THAT REFUSES (ADR
   0033): the store keeps a change on the phone for later only in the first
   case, and tells which by the error's type, never by its words. */
describe('a call that fails', () => {
  type Cloud = typeof import('./cloud');
  const read = (cloud: Cloud) => cloud.readGarments();
  const write = (cloud: Cloud) => cloud.commitGarments([{ op: 'delete', id: 'g1' }]);

  it.each([
    ['a read', read],
    ['a write', write],
  ])('fails as unreachable when %s finds Firestore unavailable', async (_what, make) => {
    mockSdk.kept = { uid: 'phone-7' };
    mockSdk.failure = 'unavailable';
    const cloud = load();
    await expect(make(cloud)).rejects.toBeInstanceOf(cloud.Unreachable);
  });

  it('fails as unreachable when a read finds no network', async () => {
    mockSdk.kept = { uid: 'phone-7' };
    mockSdk.online = false;
    const cloud = load();
    await expect(cloud.readGarments()).rejects.toBeInstanceOf(cloud.Unreachable);
  });

  it.each([
    ['a read', read],
    ['a write', write],
  ])('fails as unreachable when %s waits on a sign-in that found no network', async (_what, make) => {
    mockSdk.online = false;
    const cloud = load();
    await expect(make(cloud)).rejects.toBeInstanceOf(cloud.Unreachable);
  });

  it.each([
    ['a read', read],
    ['a write', write],
  ])('fails as unreachable when %s runs out of time', async (_what, make) => {
    jest.useFakeTimers();
    mockSdk.answerMs = Infinity;
    const cloud = load();
    const call = make(cloud).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(call).resolves.toBeInstanceOf(cloud.Unreachable);
  });

  it.each([
    ['a read', 'permission-denied', read],
    ['a write', 'permission-denied', write],
    ['a write', 'invalid-argument', write],
    ['a write', 'not-found', write],
  ])('fails as it came, not as unreachable, when %s is refused with %s', async (_what, code, make) => {
    mockSdk.kept = { uid: 'phone-7' };
    mockSdk.failure = code;
    const cloud = load();
    const error = await make(cloud).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(cloud.Unreachable);
    expect(error).toEqual(expect.objectContaining({ code }));
  });

  it.each([
    ['a read', read],
    ['a write', write],
  ])('fails, not as unreachable, when %s has a Firebase setting missing', async (_what, make) => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cloud = load('EXPO_PUBLIC_FIREBASE_PROJECT_ID');
    const error = await make(cloud).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(cloud.Unreachable);
  });
});

/* ONE ANONYMOUS ACCOUNT PER PHONE (ADR 0033): a new account is a new, empty
   closet, so a launch that signed in again would lose every garment. */
describe("the phone's account", () => {
  it("is kept in the phone's storage", async () => {
    await load().readGarments();
    expect(mockSdk.storage).toEqual(expect.objectContaining({ getItem: expect.any(Function), setItem: expect.any(Function) }));
  });

  it('is the one the phone already has, on a later launch', async () => {
    mockSdk.kept = { uid: 'phone-7' };
    await load().readGarments();
    expect(mockSdk.signIns).toBe(0);
    expect(mockSdk.lastRead).toBe('users/phone-7/garments');
  });

  it('is signed in once on a first launch, and kept for the next', async () => {
    const first = load();
    await Promise.all([first.startCloud(), first.readGarments()]);
    await first.readGarments();
    await load().readGarments();
    expect(mockSdk.signIns).toBe(1);
    expect(mockSdk.lastRead).toBe('users/phone-1/garments');
  });

  it('is asked for again by the next call after a sign-in that failed', async () => {
    mockSdk.online = false;
    const cloud = load();
    await expect(cloud.startCloud()).rejects.toThrow();
    mockSdk.online = true;
    await expect(cloud.readGarments()).resolves.toEqual([]);
    expect(mockSdk.signIns).toBe(1);
  });
});

/* With a setting missing the closet cannot be read and nothing is saved, never
   a fall back to the phone, and the terminal says which (ADR 0033, README.md). */
describe('with a Firebase setting missing', () => {
  it('fails every call and starts nothing', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cloud = load('EXPO_PUBLIC_FIREBASE_APP_ID');
    await expect(cloud.readGarments()).rejects.toThrow();
    await expect(cloud.commitGarments([{ op: 'delete', id: 'g1' }])).rejects.toThrow();
    expect(mockSdk.started).toBe(false);
    expect(mockSdk.signIns).toBe(0);
  });

  it('names what is missing in the terminal, once', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cloud = load('EXPO_PUBLIC_FIREBASE_API_KEY', 'EXPO_PUBLIC_FIREBASE_APP_ID');
    await expect(cloud.readGarments()).rejects.toThrow();
    await expect(cloud.readGarments()).rejects.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('EXPO_PUBLIC_FIREBASE_API_KEY, EXPO_PUBLIC_FIREBASE_APP_ID');
  });
});
