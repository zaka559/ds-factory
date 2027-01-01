// Stands in for ds-designer. Words in a page decide the answer: "PROBLEM: text" and "HINT: text" are findings,
// "PHOTO: name" is a place for a photo that is missing,
// and "CRASH" means that the tool itself cannot work. control.json sets "dsDesigner" (what info says).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const control = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.FAKE_FACTORY_DIR, 'control.json'), 'utf8')).dsDesigner ?? {};
  } catch {
    return {};
  }
})();
const say = (answer, code = 0) => {
  process.stdout.write(`${JSON.stringify({ format: 1, ...answer })}\n`);
  process.exitCode = code;
};
const [command, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest.splice(rest.indexOf(name), 2)[1] : undefined);

if (command === 'info') {
  if (control.absent) {
    process.stderr.write('not found\n');
    process.exitCode = 1;
  } else say({ version: control.version ?? '0.6.1', missing: control.missing ?? [] });
} else if (command === 'check') {
  const parts = option('--parts'), pictures = option('--pictures');
  const [folder, ...pages] = rest.filter((a) => a !== '--json');
  const plan = JSON.parse(fs.readFileSync(path.join(folder, 'design.json'), 'utf8'));
  const answer = { ok: true, problems: [], hints: [], missing: [], pictures: [] };
  let crash = false;
  for (const file of pages) {
    const page = plan.pages.find((p) => p.file === file);
    const html = fs.existsSync(path.join(folder, file)) ? fs.readFileSync(path.join(folder, file), 'utf8') : undefined;
    if (!page || html?.includes('CRASH')) crash = true;
    else if (html === undefined) answer.problems.push({ page: file, text: 'is missing' });
    else {
      for (const size of page.rough ? page.sizes.slice(0, 1) : page.sizes) {
        const name = `${file.replace('.html', '').replaceAll('/', '-')}-${size}${parts ? '-1' : ''}.png`;
        const target = path.resolve(parts ?? pictures, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, PNG);
        answer.pictures.push({ page: file, size, path: target });
      }
      for (const [, text] of html.matchAll(/PROBLEM: (.*)/g)) answer.problems.push({ page: file, size: 'phone', text });
      for (const [, name] of html.matchAll(/PHOTO: (.*)/g)) answer.missing.push({ page: file, name, text: 'a photo', width: 1200, height: 800 });
      for (const [, text] of html.matchAll(/HINT: (.*)/g)) answer.hints.push({ page: file, size: 'phone', text });
    }
  }
  if (crash) say({ error: 'No browser was found.' }, 2);
  else say({ ...answer, ok: answer.problems.length === 0 }, answer.problems.length ? 1 : 0);
} else if (command === 'serve') {
  const folder = rest[0];
  if (!fs.existsSync(folder)) say({ error: `The folder "${folder}" does not exist.` }, 2);
  else {
    const server = http.createServer((req, res) => {
      const file = path.join(folder, req.url);
      // Only a page with this word is shown for real, for the pictures of a movement.
      const html = file.endsWith('.html') && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (html.includes('REAL')) res.writeHead(200, { 'content-type': 'text/html' }).end(html);
      else res.end(`live ${path.basename(path.resolve(folder))} ${req.url}`);
    });
    server.listen(0, '127.0.0.1', () => say({ address: `http://127.0.0.1:${server.address().port}/` }));
    process.stdin.on('end', () => process.exit(0)).resume();
  }
}
