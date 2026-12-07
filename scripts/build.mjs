import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const source = 'web';
const output = 'dist';
const files = (await readdir(source, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => relative(source, join(entry.parentPath, entry.name)))
  .sort();

const digest = createHash('sha256');
for (const file of files) {
  const bytes = await readFile(join(source, file));
  digest.update(JSON.stringify([file, bytes.length])).update(bytes);
}
const release = version + '-' + digest.digest('hex').slice(0, 12);
const prefix = './releases/' + release + '/';
const html = (await readFile(join(source, 'index.html'), 'utf8'))
  .replace('<!-- build-version -->', '<small class="build-version">v' + version + '</small>');

await rm(output, { recursive: true, force: true });
// Keep the original URLs available to tabs already open on an older build.
await cp(source, output, { recursive: true });
await mkdir(join(output, 'releases'), { recursive: true });
await cp(source, join(output, 'releases', release), { recursive: true });
await writeFile(join(output, 'index.html'), html.replace(/((?:src|href)=")\.\//g, '$1' + prefix));
await writeFile(join(output, 'releases', release, 'index.html'), html);
console.log('Riverline web release', release);
