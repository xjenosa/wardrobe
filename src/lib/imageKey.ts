import * as SecureStore from 'expo-secure-store';

/* THE PERSON'S OPENAI KEY, as Fig 23 draws it: "Stored on this device only"
   (ADR 0043). It lives in the phone's keychain or keystore through
   expo-secure-store, never in AsyncStorage, the closet or Firestore, and the
   app sends it only to OpenAI, with the pictures it asks for. Nobody else's
   key is ever built into the app.

   It is read once as the app starts (App.tsx) and held here, so a screen can
   ask whether there is one while it draws. Every call fails as a value. */
const KEY = 'wardrobe.openaiKey';

let held: string | null = null;
/* Counts each change of the key held, so what was asked under one key, or
   refused for it, is asked again under the next at once rather than after a
   relaunch. The key itself is never copied out of here to tell them apart. */
let turn = 0;

export function imageKey(): string | null {
  return held;
}

export const keyTurn = () => turn;

export async function loadImageKey(): Promise<{ ok: true; key: string | null } | { ok: false }> {
  try {
    held = (await SecureStore.getItemAsync(KEY)) || null;
    turn++;
    return { ok: true, key: held };
  } catch {
    return { ok: false };
  }
}

/* a key as pasted: spaces and line breaks around it are the clipboard's */
export const cleanKey = (typed: string) => typed.trim();

export async function saveImageKey(typed: string): Promise<{ ok: boolean }> {
  const key = cleanKey(typed);
  if (!key) return { ok: false };
  try {
    await SecureStore.setItemAsync(KEY, key);
    held = key;
    turn++;
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function forgetImageKey(): Promise<{ ok: boolean }> {
  try {
    await SecureStore.deleteItemAsync(KEY);
    held = null;
    turn++;
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/* The key as Fig 23 shows it, "sk·••••7Yb2": its first two characters and its
   last four, never more, so a screenshot of You gives nothing away. */
export function maskKey(key: string): string {
  if (key.length < 12) return '••••';
  return key.slice(0, 2) + '·••••' + key.slice(-4);
}
