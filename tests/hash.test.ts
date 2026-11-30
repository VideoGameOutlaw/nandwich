import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HZ_MAX,
  SOURCE_LIMIT,
  ZOOM_MAX,
  decodeHash,
  encodeHash,
  type ShareState,
} from '../src/ui/hash.ts';

const base: ShareState = {
  sample: 'fibonacci',
  hz: 24,
  theme: 'light',
  zoom: 0.532,
  x: 840,
  y: 520,
};

test('hash round-trips a compact state', () => {
  const hash = encodeHash(base);
  const decoded = decodeHash(`#${hash}`);
  assert.equal(decoded.sample, 'fibonacci');
  assert.equal(decoded.hz, 24);
  assert.equal(decoded.theme, 'light');
  assert.equal(decoded.zoom, 0.532);
  assert.equal(decoded.x, 840);
  assert.equal(decoded.y, 520);
  assert.equal(decoded.source, undefined);
});

test('custom source round-trips as UTF-8', () => {
  const source = '; héllo\nLI R0, 1\nHLT\n';
  const decoded = decodeHash(`#${encodeHash({ ...base, source })}`);
  assert.equal(decoded.source, source);
});

test('invalid and out-of-range values are clamped or ignored', () => {
  const decoded = decodeHash('#s=BAD!&hz=-9&t=z&z=9999&x=1e99&y=nope&src=%%%');
  assert.equal(decoded.sample, undefined);
  assert.equal(decoded.hz, 1);
  assert.equal(decoded.theme, undefined);
  assert.equal(decoded.zoom, ZOOM_MAX);
  assert.equal(decoded.x, 5000);
  assert.equal(decoded.y, undefined);
  assert.equal(decoded.source, undefined);
});

test('speed and camera values are clamped on encode', () => {
  const decoded = decodeHash(
    `#${encodeHash({ ...base, hz: 1e12, zoom: 1e9, x: -1e9, y: 1e9 })}`,
  );
  assert.equal(decoded.hz, HZ_MAX);
  assert.equal(decoded.zoom, ZOOM_MAX);
  assert.equal(decoded.x, -5000);
  assert.equal(decoded.y, 5000);
});

test('oversized source is not embedded', () => {
  const source = 'x'.repeat(SOURCE_LIMIT + 1);
  const decoded = decodeHash(`#${encodeHash({ ...base, source })}`);
  assert.equal(decoded.source, undefined);
});

test('empty and hostile hashes are ignored', () => {
  assert.deepEqual(decodeHash(''), {});
  assert.deepEqual(decodeHash('#'), {});
  assert.deepEqual(decodeHash(`#${'a'.repeat(50000)}`), {});
});

test('a block deep link is read but hostile ids are dropped', () => {
  assert.equal(decodeHash('#b=cla-lo').block, 'cla-lo');
  assert.equal(decodeHash('#b=<script>').block, undefined);
});
