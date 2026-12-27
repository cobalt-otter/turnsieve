// Build a self-contained, file://-friendly edition from the same application entry.
// Runtime code and fonts live in this file. The page cannot contact a server.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => readFile(join(root, file), 'utf8')
const manifest = JSON.parse(await read('package.json'))
const result = await build({
  root,
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  base: './',
  build: {
    target: 'es2022',
    write: false,
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 4 * 1024 * 1024,
    rolldownOptions: { output: { codeSplitting: false } },
    license: { fileName: 'licenses.md' },
  },
})

const get = (name) => {
  const entries = result.output.filter((item) => item.fileName.endsWith(name))
  assert.equal(entries.length, 1, 'Expected a single bundle for ' + name)
  const item = entries[0]
  return String(item.type === 'chunk' ? item.code : item.source).replace(/\r\n?/g, '\n')
}
const assets = result.output.map((item) => item.fileName).sort()
assert.equal(assets.length, 5, 'Unbundled assets: ' + assets.join(', '))
const js = get('.js').replace(/<\/script/gi, (match) => '<\\/' + match.slice(2))
const css = get('.css')
assert(!/<\/style/i.test(css))
for (const match of css.matchAll(/url\(\s*["']?([^"')]+)/g)) {
  assert(match[1].startsWith('data:'), 'External CSS asset in offline edition')
}
const digest = createHash('sha256').update(js).digest('base64')
const policy = [
  "default-src 'none'",
  "script-src 'sha256-" + digest + "'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'worker-src blob: data:',
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

// Keep notices in the HTML itself, even when users move it to a different folder.
const text = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const notices = [
  manifest.name + ' ' + manifest.version + '\nhttps://github.com/cobalt-otter/' + manifest.name,
  await read('LICENSE'),

  get('licenses.md'),
]
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).sort()) {
  if (name.startsWith('@fontsource')) {
    notices.push(name + '\n' + (await read('node_modules/' + name + '/LICENSE')))
  }
}
const favicon = 'data:image/svg+xml;base64,' + Buffer.from(get('.svg')).toString('base64')
const shell = get('index.html')
  .replace(/href="[^"]+\.svg"/, () => 'href="' + favicon + '"')
  .replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/, '')
  .replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/, '')
  .replace(/<head>/, () => '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace('</head>', () => '<style>' + css + '</style>\n</head>')
assert(!/<script\b/i.test(shell), 'Unexpected script in HTML shell')
assert(!/<link\b[^>]*\bhref="(?!data:)/i.test(shell), 'External resource in HTML')
const html = shell.replace(
  '</body>',
  () =>
    '<template id="open-source-licenses"><pre>' +
    text(notices.join('\n\n')) +
    '</pre></template>\n' +
    '<script type="module">' +
    js +
    '</script>\n</body>',
)
assert(html.includes('<script type="module">' + js))
const outDir = join(root, 'portable')
const filename = manifest.name + '-' + manifest.version + '.html'
await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, filename), html)
console.log('Created portable/' + filename + ' (' + Buffer.byteLength(html) + ' bytes)')
