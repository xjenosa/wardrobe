import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApps, initializeApp } from 'firebase/app';
/* tsconfig.json points @firebase/auth at its React Native types: the package's
   own type map serves the browser types first, and only the React Native
   build, the one Metro loads, has getReactNativePersistence. */
import { getReactNativePersistence, initializeAuth, signInAnonymously, type Auth } from 'firebase/auth';
import { collection, deleteField, doc, getDocsFromServer, getFirestore, writeBatch, type Firestore } from 'firebase/firestore';

/* EVERY FIREBASE CALL IS IN THIS FILE (ADR 0033). The tests swap it for the
   in-memory stand-in in __mocks__/cloud.ts (jest.setup.ts), so no test loads
   the SDK and the store's tests decide when Firestore fails. */

/* Expo builds an EXPO_PUBLIC_ value into the app only where it is read by its
   full name, so each is spelled out. Public by construction, like the pick
   address: what keeps one phone out of another's closet is firestore.rules. */
const env = {
  EXPO_PUBLIC_FIREBASE_API_KEY: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  EXPO_PUBLIC_FIREBASE_APP_ID: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

export type CloudDoc = { id: string; data: Record<string, unknown> };

/* What one change to the closet does to one garment's document. `remove` names
   the fields the garment no longer has, since an update leaves out a field
   rather than clearing it. */
export type GarmentWrite =
  | { op: 'set'; id: string; data: Record<string, unknown> }
  | { op: 'update'; id: string; data: Record<string, unknown>; remove: string[] }
  | { op: 'delete'; id: string };

/* FIRESTORE THAT CANNOT BE REACHED, told from Firestore that refuses (ADR
   0033). A read or a write fails with Unreachable when there is no network,
   Firestore is unavailable, the ten seconds below run out, or the sign-in it
   waits for failed for want of a network, and the store keeps a change on the
   phone for later only then. Anything else, a refusal and missing settings
   among them, fails as it came, so the store never reads an error's words.
   Firebase's own codes, not its messages, say which. */
export class Unreachable extends Error {}

const unreachableCodes = new Set(['unavailable', 'auth/network-request-failed']);

function classified(error: unknown): unknown {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && unreachableCodes.has(code) ? new Unreachable(code) : error;
}

/* Firestore never gives up on a write: it waits until the server takes it.
   Past this, counted from the call and so taking in the sign-in it waits for,
   the call fails as Unreachable. A write that ran out of time stays queued in
   the SDK and may still land on reconnecting, which does no harm: the store
   keeps that change on the phone and sends it again, and the SDK sends its
   writes in the order they were made and counts the ones still queued in what
   it reads, so the store's next batch is worked out over it and lands after
   it. */
const PATIENCE_MS = 10_000;

function inTime<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Unreachable('Firestore did not answer in time')), PATIENCE_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(classified(error));
      },
    );
  });
}

type Session = { db: Firestore; uid: string };
let auth: Auth | undefined;
let session: Promise<Session> | null = null;
let warned = false;

async function open(): Promise<Session> {
  const missing = Object.entries(env)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) {
    if (!warned) console.warn('The closet needs Firebase settings in .env (README.md), and these are missing: ' + missing.join(', '));
    warned = true;
    throw new Error('Firebase settings missing');
  }
  const app =
    getApps()[0] ??
    initializeApp({
      apiKey: env.EXPO_PUBLIC_FIREBASE_API_KEY,
      authDomain: env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
      projectId: env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
      appId: env.EXPO_PUBLIC_FIREBASE_APP_ID,
    });
  auth ??= initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
  await auth.authStateReady();
  const user = auth.currentUser ?? (await signInAnonymously(auth)).user;
  return { db: getFirestore(app), uid: user.uid };
}

/* ONE ANONYMOUS ACCOUNT PER PHONE, kept in AsyncStorage so a relaunch finds the
   same one, and no sign-in screen (none is drawn). App.tsx starts it while the
   typeface loads; every read and write waits for it, and one that fails is
   forgotten so the next call tries again. */
function signedIn(): Promise<Session> {
  session ??= open().catch((error: unknown) => {
    session = null;
    throw error;
  });
  return session;
}

export function startCloud(): Promise<string> {
  return signedIn().then((s) => s.uid);
}

/* One document per garment, at users/{uid}/garments/{garment id}. */
const garmentsOf = (s: Session) => collection(s.db, 'users', s.uid, 'garments');

/* Every document, in no order, so the store sees and can replace even one it
   cannot read. FROM THE SERVER OR NOT AT ALL: with no network getDocs answers
   from the SDK's own cache, which after a launch is empty, and the store would
   show an empty closet and keep it as the copy on the phone. */
export async function readGarments(): Promise<CloudDoc[]> {
  const snapshot = await inTime(signedIn().then((s) => getDocsFromServer(garmentsOf(s))));
  return snapshot.docs.map((d) => ({ id: d.id, data: d.data() }));
}

/* All the writes of one change in one batch, so they land together or not at
   all. */
export function commitGarments(writes: GarmentWrite[]): Promise<void> {
  return inTime(
    signedIn().then((s) => {
      const batch = writeBatch(s.db);
      for (const w of writes) {
        const ref = doc(garmentsOf(s), w.id);
        if (w.op === 'set') batch.set(ref, w.data);
        else if (w.op === 'update') batch.update(ref, { ...w.data, ...Object.fromEntries(w.remove.map((field) => [field, deleteField()])) });
        else batch.delete(ref);
      }
      return batch.commit();
    }),
  );
}
