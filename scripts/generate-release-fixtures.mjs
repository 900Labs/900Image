import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const outputDirectory = resolve(process.argv[2] || 'release-fixtures');
const manifestUrl = new URL('../fixtures/release-fixtures.json', import.meta.url);
const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
const fixtures = manifest.fixtures.map((fixture) => ({
  name: fixture.name,
  bytes: Buffer.from(fixture.base64, 'base64'),
}));

await mkdir(outputDirectory, { recursive: true });

for (const fixture of fixtures) {
  await writeFile(resolve(outputDirectory, fixture.name), fixture.bytes);
  const digest = createHash('sha256').update(fixture.bytes).digest('hex');
  console.log(`${fixture.name}  ${fixture.bytes.byteLength} bytes  sha256:${digest}`);
}

console.log(`Wrote release fixtures to ${outputDirectory}`);
