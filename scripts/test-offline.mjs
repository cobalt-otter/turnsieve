// Check the actual HTML as a download in an otherwise empty, offline directory.
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const folder = await mkdtemp(join(tmpdir(), pkg.name + '-'))
const browser = await chromium.launch()
try {
  const path = join(folder, 'download with spaces.html')
  await copyFile('portable/' + pkg.name + '-' + pkg.version + '.html', path)
  const page = await browser.newPage({ offline: true, acceptDownloads: true })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const url = pathToFileURL(path).href
  page.on('request', (req) => {
    if (req.url() !== url && !/^(data|blob):/.test(req.url())) errors.push('Unexpected request')
  })
  await page.goto(url)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.locator('input[type=file]').setInputFiles('fixtures/codex-checkout.jsonl')
  await page.waitForFunction(() => document.querySelector('h1')?.innerText.includes('codex-checkout.jsonl'))
  await button('Safe report').click()
  const preview = await page.getByTestId('report').textContent()
  const pending = page.waitForEvent('download')
  await button('Download JSON').click()
  const contents = await readFile(await (await pending).path(), 'utf8')
  assert.equal(contents, preview)
  assert(!contents.includes('codex-checkout'))
  assert(JSON.parse(contents).totals.calls > 0)
  await button('Close').click()
  const cases = JSON.parse(await readFile('tests/visibility.json', 'utf8'))
  const review = JSON.parse(await readFile('tests/synthetic-review.json', 'utf8'))
  for (const key of ['hidden-block-end-first', 'hidden-block-end-last']) cases[key] = review[key]
  for (const [provider, rows] of Object.entries(cases)) {
    const name = provider + '.jsonl'
    const buffer = Buffer.from(rows.map(r => JSON.stringify(r)).join('\n'))
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/json', buffer })
    await page.waitForFunction(file => document.querySelector('h1')?.innerText.includes(file), name)
    const expected = provider.startsWith('hidden-block') ? /exec_command/ : /visible answer/
    assert.match(await page.locator('.details').innerText(), expected)
    assert.doesNotMatch(await page.locator('#root').textContent(), /HIDDEN_/)
    await page.getByRole('textbox').fill('HIDDEN_')
    await page.getByText('No matching events', { exact: false }).waitFor()
    assert.equal(await page.locator('.row').count(), 0)
  }
  const sparse = JSON.parse(await readFile('tests/sparse-review.json', 'utf8'))
  const cacheRows = sparse['cache-sparse'].map(row => JSON.stringify(row)).join('\n')
  await page.locator('input[type=file]').setInputFiles({
    name: 'cache-sparse.jsonl', mimeType: 'application/json', buffer: Buffer.from(cacheRows),
  })
  await page.waitForFunction(() => document.querySelector('h1')?.innerText.includes('cache-sparse.jsonl'))
  await page.getByRole('slider').hover({ position: { x: 4, y: 40 } })
  assert.match(await page.locator('.tooltip').innerText(), /100 tokens · 75 cached/)
  await button('Safe report').click()
  const { totals } = JSON.parse(await page.getByTestId('report').textContent())
  assert.equal(totals.cacheReadTokens, 75)
  assert.equal(totals.inputTokens, null)
  assert.deepEqual(errors, [])
  console.log('PASS standalone HTML on a disconnected file origin')
} finally {
  await browser.close()
  await rm(folder, { recursive: true, force: true })
}
