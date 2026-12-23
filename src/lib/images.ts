import { imageKey } from './imageKey';
import { sentPhoto, type Part, type Sent } from './sentPhoto';
import type { Category } from './words';

/* PICTURES COME FROM OPENAI, WITH THE PERSON'S OWN KEY (ADR 0043). The app sends
   photographs to OpenAI's image edits and gets pictures back: a garment cut out
   of its photograph, and the person wearing an outfit. The key is the one typed
   into You (src/lib/imageKey.ts); with none, nothing is asked and every screen
   is as it was. There is no fixture: a stand-in picture of the person's own
   garment or of the person would be a wrong answer that works (ADR 0021,
   ADR 0028). Nothing here picks what to wear (AGENTS.md, rule 1). */
/* 'unreadable' is a photograph no clean copy could be made of: nothing is
   asked, and the next launch tries again (ADR 0048) */
export type ImageFailure = 'network' | 'timeout' | 'status' | 'malformed' | 'noService' | 'refused' | 'cancelled' | 'unreadable';

export type PictureType = 'png' | 'jpeg';
/* the picture as the answer carries it: base64, with no data: prefix */
export type Picture = { data: string; type: PictureType };

export type ImageResult = { ok: true; picture: Picture } | { ok: false; failure: ImageFailure };

/* THE REQUEST, from OpenAI's image edit reference: multipart, each photograph
   an `image[]` part, the picture back as base64 in data[0].b64_json. The model
   is the one OpenAI names for precise edits. Quality is medium for a cut-out,
   which a tile draws small, and high for the outfit worn, which fills Today. */
const ENDPOINT = 'https://api.openai.com/v1/images/edits';
const MODEL = 'gpt-image-2.6-sunburst';
/* portrait, the shape of a closet tile and of a person standing */
const SIZE = '1024x1536';

/* An image model takes a while: up to a minute or two at high quality. */
const CUTOUT_TIMEOUT_MS = 120000;
const RENDER_TIMEOUT_MS = 180000;

export const hasImageService = () => Boolean(imageKey());

const CUT =
  'Cut this garment out of the photograph. Keep the garment exactly as it is: its shape, colour, pattern, ' +
  'texture, fabric and every detail. Remove everything that is not the garment, such as a person wearing it, ' +
  'a hanger, a hand or the room around it. Show the whole garment alone, centred, upright and facing forward, ' +
  'on a fully transparent background, with no shadow.';

/* what each garment is, in the prompt's words, from the closet's own category */
const kindOf: Record<Category, string> = {
  Tops: 'a top',
  Sweaters: 'a sweater',
  Outerwear: 'outerwear',
  Bottoms: 'bottoms',
  Shoes: 'shoes',
  Accessories: 'an accessory',
};

/* The garments are named by what they are and never by what the person calls
   them, the same rule /pick keeps (ADR 0019). */
export function wornPrompt(categories: Category[]): string {
  const pieces = categories.map((c, i) => 'image ' + (i + 2) + ' is ' + kindOf[c]).join(', ');
  return (
    'The first image is a photograph of a person. Each image after it is one garment: ' +
    pieces +
    '. Show this same person wearing all of these garments together as one outfit. Keep the person’s face, ' +
    'hair, skin tone and body exactly as they are, and keep every garment’s colour, pattern and shape exactly ' +
    'as photographed. Show the whole person from head to feet, standing and facing the camera, on a plain ' +
    'light background, as a natural photograph.'
  );
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/* what every PNG and every JPEG starts with, written in base64 */
const STARTS: Record<PictureType, string> = { png: 'iVBORw0KGgo', jpeg: '/9j/' };

/* A cut-out has to be a PNG, the one of the two that keeps a transparent
   ground. The outfit worn may be either. */
export function pictureOf(v: unknown, types: PictureType[]): Picture | null {
  if (typeof v !== 'object' || v === null) return null;
  const data = (v as { data?: unknown }).data;
  const first = Array.isArray(data) ? (data[0] as { b64_json?: unknown } | undefined) : undefined;
  const b64 = first?.b64_json;
  if (typeof b64 !== 'string' || b64.length % 4 !== 0 || !BASE64.test(b64)) return null;
  const type = types.find((t) => b64.startsWith(STARTS[t]));
  return type ? { data: b64, type } : null;
}

/* EVERY PHOTOGRAPH GOES AS A CLEAN COPY (ADR 0048), with no camera metadata,
   location above all, made as the request is and removed once it is answered
   or has failed. The kept photographs, and every cache filed under their
   names, are untouched. One that no clean copy can be made of sends nothing. */
async function sending(uris: string[], ask: (parts: Part[]) => Promise<ImageResult>): Promise<ImageResult> {
  const made = await Promise.allSettled(uris.map((uri, i) => sentPhoto(uri, i + 1)));
  const sent = made.flatMap((m) => (m.status === 'fulfilled' ? [m.value] : [])) as Sent[];
  try {
    if (sent.length < uris.length) return { ok: false, failure: 'unreadable' };
    return await ask(sent.map((s) => s.part));
  } finally {
    for (const s of sent) s.discard();
  }
}

export async function cutout(
  photoUri: string,
  { key = imageKey(), timeoutMs = CUTOUT_TIMEOUT_MS }: { key?: string | null; timeoutMs?: number } = {},
): Promise<ImageResult> {
  if (!key) return { ok: false, failure: 'noService' };
  return sending([photoUri], ([photo]) => {
    const body = new FormData();
    body.append('model', MODEL);
    body.append('prompt', CUT);
    body.append('image[]', photo as unknown as Blob);
    body.append('background', 'transparent');
    body.append('output_format', 'png');
    body.append('quality', 'medium');
    body.append('size', SIZE);
    return ask(key, body, timeoutMs, ['png']);
  });
}

/* The person goes first, then each garment in the order the answer wears it,
   its photograph as kept, never its cut-out: the model gets what the person
   took. */
/* `signal` is the caller giving up, a picture no longer wanted: 'cancelled'. */
export async function render(
  personUri: string,
  garments: { uri: string; category: Category }[],
  { key = imageKey(), timeoutMs = RENDER_TIMEOUT_MS, signal }: { key?: string | null; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ImageResult> {
  if (!key) return { ok: false, failure: 'noService' };
  if (signal?.aborted) return { ok: false, failure: 'cancelled' };
  return sending([personUri, ...garments.map((g) => g.uri)], (photos) => {
    const body = new FormData();
    body.append('model', MODEL);
    body.append('prompt', wornPrompt(garments.map((g) => g.category)));
    for (const photo of photos) body.append('image[]', photo as unknown as Blob);
    body.append('background', 'opaque');
    body.append('output_format', 'jpeg');
    body.append('quality', 'high');
    body.append('size', SIZE);
    return ask(key, body, timeoutMs, ['png', 'jpeg'], signal);
  });
}

async function ask(key: string, body: FormData, timeoutMs: number, types: PictureType[], signal?: AbortSignal): Promise<ImageResult> {
  if (signal?.aborted) return { ok: false, failure: 'cancelled' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  const cut = (): ImageResult => ({ ok: false, failure: signal?.aborted ? 'cancelled' : controller.signal.aborted ? 'timeout' : 'network' });
  try {
    let response: Response;
    try {
      /* no Content-Type: fetch writes the multipart boundary itself */
      response = await fetch(ENDPOINT, { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body, signal: controller.signal });
    } catch {
      return cut();
    }
    /* 401 is a key OpenAI does not know, 403 one it will not let draw */
    if (response.status === 401 || response.status === 403) return { ok: false, failure: 'refused' };
    if (!response.ok) return { ok: false, failure: 'status' };
    let text: string;
    try {
      text = await response.text();
    } catch {
      return cut();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, failure: 'malformed' };
    }
    const picture = pictureOf(parsed, types);
    return picture ? { ok: true, picture } : { ok: false, failure: 'malformed' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
