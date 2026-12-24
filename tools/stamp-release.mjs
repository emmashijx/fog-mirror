import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Version the whole dependency chain together, including the main-thread
// fallback and the classic worker's dynamic import. Keep vendor URLs stable.
export async function stampRelease(directory) {
  const files = ['index.html', 'style.css', 'app.js', 'tracking-worker.js', 'vision.js'];
  const hash = createHash('sha256');
  const contents = {};
  for (const name of files) {
    const text = await readFile(join(directory, name), 'utf8');
    contents[name] = text;
    hash.update(name).update('\0').update(text).update('\0');
  }
  const revision = hash.digest('hex').slice(0, 12);
  for (const [name, links] of Object.entries({
    'index.html': ['app.js', 'style.css'],
    'app.js': ['tracking-worker.js', 'vision.js'],
    'tracking-worker.js': ['vision.js'],
  })) {
    let text = contents[name];
    for (const link of links) {
      const url = './' + link;
      if (!text.includes(url)) throw Error('Missing dependency ' + link + ' in ' + name);
      text = text.replaceAll(url, url + '?v=' + revision);
    }
    if (name === 'app.js' && !text.includes('__FOG_BUILD__')) throw Error('Missing runtime build label');
    await writeFile(join(directory, name), text.replaceAll('__FOG_BUILD__', revision));
  }
  return revision;
}
