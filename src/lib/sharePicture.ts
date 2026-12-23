import { File } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';

import { removeSharedCopy, stageSharedCopy, type Named } from './sharedCopy';

/* SHARE SENDS THE PICTURE ON SCREEN AND NOTHING ELSE (ADR 0045): a copy of
   it named after the garment and drawn again without its camera metadata
   (src/lib/sharedCopy.ts), handed to the phone's share sheet with no options.
   No text, title or card travels with it, and no type is declared, since iOS
   renames a file whose declared type disagrees with its extension (a .jpg as
   .jpg.jpeg); both phones read the type from the copy's name, which its own
   bytes set.

   Nothing is said whatever happens, and the share itself sends nothing but
   the copy, through the sheet; coming back from the app it went to does what
   coming back always does. A sheet closed without sending resolves as one
   that sent, a picture gone since it was drawn sends nothing, and so does a
   share module that says it has no sheet: every phone has one and the app has
   no web build. It holds nothing between calls: the open editor keeps Share
   to one sheet at a time (ItemEditorScreen.tsx). */
/* `stillOpen` is the editor's: closed while the copy was made, no sheet opens
   over the closet and the copy goes (ADR 0047). */
export async function sharePicture(uri: string, garment: Named, stillOpen: () => boolean = () => true): Promise<void> {
  try {
    if (!new File(uri).exists) return;
    if (!(await isAvailableAsync())) return;
    const copy = await stageSharedCopy(uri, garment);
    if (!copy) return;
    if (!stillOpen()) return removeSharedCopy(copy);
    await shareAsync(copy);
  } catch {
    /* refused, closed or gone: the person sees the editor as it was */
  }
}
