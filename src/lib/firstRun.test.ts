import AsyncStorage from '@react-native-async-storage/async-storage';

import { isFirstLaunch, markFirstRunSeen } from './firstRun';

beforeEach(() => AsyncStorage.clear());
afterEach(() => jest.restoreAllMocks());

it('is a first launch until First run is left once', async () => {
  expect(await isFirstLaunch()).toBe(true);
  await markFirstRunSeen();
  expect(await isFirstLaunch()).toBe(false);
});

it('counts a flag it cannot read as seen, so nobody is held at First run', async () => {
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('io'));
  expect(await isFirstLaunch()).toBe(false);
});

it('fails nothing when the flag cannot be written', async () => {
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
  await expect(markFirstRunSeen()).resolves.toBeUndefined();
  expect(await isFirstLaunch()).toBe(true);
});
