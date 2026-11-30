export type ThemeName = 'light' | 'dark';

export interface ShareState {
  sample: string;
  hz: number;
  theme: ThemeName;
  zoom: number;
  x: number;
  y: number;
  source?: string;
  /** Block to open on load; read from links, never written. */
  block?: string;
}

export const HZ_MAX = 200000;
export const ZOOM_MIN = 0.08;
export const ZOOM_MAX = 48;
export const POS_LIMIT = 5000;
export const SOURCE_LIMIT = 16000;

export function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64(text: string): string | undefined {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

export function encodeHash(state: ShareState): string {
  const params = new URLSearchParams();
  params.set('s', state.sample);
  params.set('hz', String(Math.round(clampNumber(state.hz, 1, HZ_MAX, 24))));
  params.set('t', state.theme === 'dark' ? 'd' : 'l');
  params.set('z', clampNumber(state.zoom, ZOOM_MIN, ZOOM_MAX, 1).toFixed(3));
  params.set('x', clampNumber(state.x, -POS_LIMIT, POS_LIMIT, 0).toFixed(1));
  params.set('y', clampNumber(state.y, -POS_LIMIT, POS_LIMIT, 0).toFixed(1));
  if (state.source !== undefined && state.source.length > 0 && state.source.length <= SOURCE_LIMIT) {
    params.set('src', encodeBase64(state.source));
  }
  return params.toString();
}

export function decodeHash(hash: string): Partial<ShareState> {
  const text = hash.replace(/^#/, '');
  if (text.length === 0 || text.length > 48000) return {};
  const params = new URLSearchParams(text);
  const out: Partial<ShareState> = {};
  const sample = params.get('s');
  if (sample !== null && /^[a-z0-9_-]{1,32}$/.test(sample)) out.sample = sample;
  const hz = params.get('hz');
  if (hz !== null) {
    const value = Number(hz);
    if (Number.isFinite(value)) out.hz = clampNumber(value, 1, HZ_MAX, 24);
  }
  const theme = params.get('t');
  if (theme === 'd') out.theme = 'dark';
  else if (theme === 'l') out.theme = 'light';
  const zoom = params.get('z');
  if (zoom !== null) {
    const value = Number(zoom);
    if (Number.isFinite(value)) out.zoom = clampNumber(value, ZOOM_MIN, ZOOM_MAX, 1);
  }
  const x = params.get('x');
  if (x !== null) {
    const value = Number(x);
    if (Number.isFinite(value)) out.x = clampNumber(value, -POS_LIMIT, POS_LIMIT, 0);
  }
  const y = params.get('y');
  if (y !== null) {
    const value = Number(y);
    if (Number.isFinite(value)) out.y = clampNumber(value, -POS_LIMIT, POS_LIMIT, 0);
  }
  const block = params.get('b');
  if (block !== null && /^[A-Za-z0-9-]{1,32}$/.test(block)) out.block = block;
  const src = params.get('src');
  if (src !== null && src.length <= SOURCE_LIMIT * 2) {
    const decoded = decodeBase64(src);
    if (decoded !== undefined && decoded.length <= SOURCE_LIMIT) out.source = decoded;
  }
  return out;
}
