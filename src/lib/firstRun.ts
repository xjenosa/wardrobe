import AsyncStorage from '@react-native-async-storage/async-storage';

/* WHETHER THIS PHONE HAS BEEN THROUGH FIRST RUN (ADR 0041). Set once First run
   is left, by a photo or by Skip, so a launch that ends inside it asks again.
   A flag that cannot be read counts as seen: a phone that cannot read its own
   storage is better on Today than held at a door it cannot be shown past. */
const KEY = 'wardrobe.firstRun';

export async function isFirstLaunch(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(KEY)) === null;
  } catch {
    return false;
  }
}

export async function markFirstRunSeen(): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, 'seen');
  } catch {
    /* the next launch asks again, which costs one Skip */
  }
}
