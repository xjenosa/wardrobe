import * as SecureStore from 'expo-secure-store';

import { cleanKey, forgetImageKey, imageKey, loadImageKey, maskKey, saveImageKey } from './imageKey';

const keychain = SecureStore as unknown as { mockFail: () => void; mockClear: () => void };
const KEY = 'sk-test-abcdefgh7Yb2';

beforeEach(async () => {
  keychain.mockClear();
  await loadImageKey();
});

it('has no key until one is saved', async () => {
  await expect(loadImageKey()).resolves.toEqual({ ok: true, key: null });
  expect(imageKey()).toBeNull();
});

it('keeps a pasted key in the keychain, without the spaces around it, and reads it back', async () => {
  await expect(saveImageKey('  ' + KEY + '\n')).resolves.toEqual({ ok: true });
  expect(imageKey()).toBe(KEY);
  expect(SecureStore.setItemAsync).toHaveBeenLastCalledWith('wardrobe.openaiKey', KEY);
  await expect(loadImageKey()).resolves.toEqual({ ok: true, key: KEY });
});

it('saves nothing for an empty key', async () => {
  await expect(saveImageKey('   ')).resolves.toEqual({ ok: false });
  expect(imageKey()).toBeNull();
});

it('keeps the key it had when the keychain refuses a new one', async () => {
  await saveImageKey(KEY);
  keychain.mockFail();
  await expect(saveImageKey('sk-test-other-1234')).resolves.toEqual({ ok: false });
  expect(imageKey()).toBe(KEY);
});

it('forgets the key, and keeps it when the keychain refuses', async () => {
  await saveImageKey(KEY);
  keychain.mockFail();
  await expect(forgetImageKey()).resolves.toEqual({ ok: false });
  expect(imageKey()).toBe(KEY);
  await expect(forgetImageKey()).resolves.toEqual({ ok: true });
  expect(imageKey()).toBeNull();
  await expect(loadImageKey()).resolves.toEqual({ ok: true, key: null });
});

it('reads a keychain that cannot be read as a failure', async () => {
  keychain.mockFail();
  await expect(loadImageKey()).resolves.toEqual({ ok: false });
});

it('masks a key as Fig 23 does, its first two characters and last four', () => {
  expect(maskKey(KEY)).toBe('sk·••••7Yb2');
  expect(maskKey('short')).toBe('••••');
  expect(cleanKey(' a\n')).toBe('a');
});
