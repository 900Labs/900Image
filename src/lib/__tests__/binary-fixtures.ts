import fixtureManifest from '../../../fixtures/release-fixtures.json';

export interface RasterFixture {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: Uint8Array;
}

export const RASTER_FIXTURES: RasterFixture[] = fixtureManifest.fixtures.flatMap((fixture) => {
  if (!isRasterMimeType(fixture.mimeType)) return [];
  return [{
    name: fixture.name,
    mimeType: fixture.mimeType,
    bytes: decodeBase64(fixture.base64),
  }];
});

export function minimalFlatPsd(): Uint8Array {
  const fixture = fixtureManifest.fixtures.find(({ name }) => name === 'red-2x2.psd');
  if (!fixture) throw new Error('PSD release fixture is missing.');
  return decodeBase64(fixture.base64);
}

export function fixtureFile(fixture: RasterFixture): File {
  return new File([bytesToArrayBuffer(fixture.bytes)], fixture.name, { type: fixture.mimeType });
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${mimeType};base64,${btoa(binary)}`;
}

export function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function isRasterMimeType(value: string): value is RasterFixture['mimeType'] {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp';
}
