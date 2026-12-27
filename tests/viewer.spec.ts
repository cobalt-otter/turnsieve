import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { parse, serializeReport } from '../src/core/index.js'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await expect(page.getByRole('heading', { name: /Fix checkout/ })).toBeVisible()
})

test('demo timeline, failure, retry, recovery, search, filters and shortcuts', async ({ page }) => {
  const inspector = page.locator('.details')
  await expect(inspector).toContainText('AssertionError')
  await page.getByRole('button', { name: /Retried here/ }).click()
  await expect(inspector).toContainText('Retry of failed call')
  await page.getByRole('button', { name: /Recovered on retry/ }).click()
  await expect(inspector).toContainText('PASS')
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await expect(page.locator('.span')).toHaveCount(49)
  await page.locator('.span').first().click()
  await expect(inspector).toContainText('Glob')
  const slider = page.getByRole('slider')
  await slider.press('Home')
  await expect(inspector).toContainText('Fast double clicks')
  await slider.press('ArrowRight')
  await expect(inspector).toContainText('follow the order request')
  await page.getByRole('button', { name: /Jump to error/ }).last().click()
  await expect(inspector).toContainText('Cannot find name')
  await page.keyboard.press('/')
  const search = page.getByRole('textbox')
  await expect(search).toBeFocused()
  await search.fill('Cannot find name')
  await expect(page.locator('.row')).toHaveCount(1)
  await search.press('Escape')
  await page.getByRole('combobox', { name: 'Filter events' }).selectOption('Loops')
  await expect(page.locator('.row')).toHaveCount(1)
  await page.locator('.row').click()
  await expect(inspector.getByRole('button', { name: /Matching call/ })).toHaveCount(2)
  await page.getByRole('button', { name: 'Insights' }).click()
  await expect(inspector).toContainText('150,696')
  await page.getByRole('button', { name: /Recovered on retry/ }).first().click()
  await expect(inspector).toContainText('PASS')
  await expect(page.locator('.row')).toHaveCount(55)
  await page.keyboard.press('j')
  await expect(inspector).toContainText('rejection path')
})

test('a real drop of two files selects the imported pair, comparison reverses, clearing restores demo', async ({ page }) => {
  const files = ['claude', 'codex'].map(s => readFileSync('fixtures/' + s + '-checkout.jsonl', 'utf8'))
  const transfer = await page.evaluateHandle(logs => {
    const data = new DataTransfer()
    logs.forEach((raw, i) => data.items.add(new File([raw], 'run' + i + '.jsonl')))
    return data
  }, files)
  await page.dispatchEvent('body', 'dragover', { dataTransfer: transfer })
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer })
  await expect(page.locator('h1')).toContainText('run0.jsonl')
  await page.getByRole('button', { name: 'Compare', exact: true }).click()
  await expect(page.getByLabel('Run A', { exact: true })).toHaveValue('2')
  await expect(page.getByLabel('Run B', { exact: true })).toHaveValue('3')
  await expect(page.locator('.comparison')).toContainText('−63,045')
  await page.getByRole('button', { name: 'Swap runs' }).click()
  await expect(page.locator('.comparison')).toContainText('+63,045')
  await page.getByRole('button', { name: 'Explore run A' }).click()
  await expect(page.locator('h1')).toContainText('run1.jsonl')
  await expect(page.locator('.title')).toContainText('Codex CLI')
  await page.getByRole('button', { name: 'Manage runs' }).click()
  await page.getByRole('button', { name: 'Clear 2 local runs' }).click()
  await expect(page.locator('h1 option')).toHaveCount(2)
})

test('hostile transcript stays inert and private. Preview, clipboard, download and core agree exactly', async ({ page, context }) => {
  const requests: string[] = []
  const errors: string[] = []
  page.on('request', req => { if (/^https?:/.test(req.url())) requests.push(req.url()) })
  page.on('pageerror', e => errors.push(e.message))
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(() => {
    document.addEventListener('securitypolicyviolation', () => document.body.setAttribute('data-violation', 'yes'))
  })
  const text = 'SENTINEL /Users/untrusted <img src="https://invalid.example/" onerror="alert(1)">'
  const raw = [
    { type: 'user', timestamp: 1000, message: { content: text } },
    { type: 'assistant', timestamp: 2000, message: { model: text, id: text, content: [
      { type: 'thinking', thinking: 'NEVER_VISIBLE' }, { type: 'tool_use', id: text, name: text, input: { command: text } },
    ] } },
    { type: 'user', timestamp: 3000, message: { content: [{ type: 'tool_result', tool_use_id: text, content: text, is_error: true }] } },
  ].map(x => JSON.stringify(x)).join('\n')
  await page.getByRole('button', { name: 'Import runs' }).click()
  await page.locator('input[type=file]').setInputFiles({ name: 'SENTINEL.jsonl', mimeType: 'text/plain', buffer: Buffer.from(raw) })
  await expect(page.locator('h1')).toContainText('SENTINEL')
  await expect(page.locator('.details')).toContainText('<img')
  await expect(page.locator('main img')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('NEVER_VISIBLE')
  await page.getByRole('button', { name: 'Safe report' }).click()
  const preview = page.getByTestId('report')
  const expected = serializeReport(parse(raw))
  expect(await preview.textContent()).toBe(expected)
  expect(expected).not.toMatch(/SENTINEL|Users|img|NEVER_VISIBLE/)
  await page.getByRole('button', { name: 'Copy JSON' }).click()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected)
  const waiting = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download JSON' }).click()
  const download = await waiting
  expect(download.suggestedFilename()).toBe('turnsieve-report.json')
  expect(readFileSync(await download.path(), 'utf8')).toBe(expected)
  expect(requests).toEqual([])
  expect(errors).toEqual([])
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  await expect(page.locator('body')).not.toHaveAttribute('data-violation', 'yes')
  await page.reload()
  await expect(page.locator('body')).not.toContainText('SENTINEL')
})

test('bad file keeps good sibling, warns, notes and keyboard dismissal work', async ({ page }) => {
  const file = (value: string) => ({ name: 'log.jsonl', mimeType: 'application/json', buffer: Buffer.from(value) })
  await page.locator('input[type=file]').setInputFiles([file('broken'), file('broken\n{"type":"user","message":{"content":"Hello"}}')])
  await expect(page.getByRole('alert')).toContainText('No supported records')
  await page.keyboard.press('Escape')
  await expect(page.locator('h1')).toContainText('log.jsonl')
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Malformed')
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: 'Current run' }).selectOption('0')
  await expect(page.locator('h1')).toContainText('Fix checkout')
})

test('hundreds of events are paged and remain searchable', async ({ page }) => {
  const raw = Array.from({ length: 302 }, (_, i) => JSON.stringify({
    type: 'user', timestamp: i * 1000, message: { content: 'Unique row ' + i },
  })).join('\n')
  await page.locator('input[type=file]').setInputFiles({ name: 'many.jsonl', mimeType: 'application/json', buffer: Buffer.from(raw) })
  await expect(page.locator('.row')).toHaveCount(100)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.row').first()).toContainText('Unique row 100')
  await page.getByRole('textbox').fill('unique row 301')
  await page.getByRole('textbox').press('Enter')
  await expect(page.locator('.details')).toContainText('Unique row 301')
})

test('phone layout has no page overflow and tapping an event leads to the inspector', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const widthCheck = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await widthCheck()
  await page.locator('.row').nth(1).click()
  await expect(page.locator('aside')).toBeInViewport()
  await page.getByRole('button', { name: 'Back to events' }).click()
  await page.getByRole('button', { name: 'Safe report' }).click()
  await widthCheck()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Compare', exact: true }).click()
  await widthCheck()
})

test('automated accessibility checks on explorer, report and comparison', async ({ page }) => {
  const { AxeBuilder } = await import('@axe-core/playwright')
  const scan = async () => {
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(violations.map(v => [v.id, v.nodes.slice(0, 2).map(n => [n.target, n.failureSummary])])).toEqual([])
  }
  await scan()
  await page.getByRole('button', { name: 'Safe report' }).click()
  await scan()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Compare', exact: true }).click()
  await scan()
})

test('production startup requests only local static assets under the Pages prefix', async ({ page }) => {
  const urls: string[] = []
  page.on('request', request => urls.push(request.url()))
  await page.reload()
  await page.evaluate(() => document.fonts.ready)
  await expect(page.getByRole('slider')).toBeVisible()
  expect(urls.length).toBeGreaterThan(0)
  expect(urls.filter(url => !url.startsWith(new URL('./', page.url()).href))).toEqual([])
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'none'/)
})


test('sample points to the source and hides its external link after importing a recording', async ({ page }) => {
  const source = page.getByRole('link', { name: /GitHub/ })
  await expect(source).toHaveAttribute('href', 'https://github.com/cobalt-otter/turnsieve')
  await page.locator('input[type=file]').setInputFiles('fixtures/claude-checkout.jsonl')
  await expect(page.locator('h1')).toContainText('claude-checkout.jsonl')
  await expect(page.locator('a[href^="https://"]')).toHaveCount(0)
})

for (const [provider, rows] of Object.entries(JSON.parse(readFileSync('tests/visibility.json', 'utf8')) as Record<string, object[]>)) {
  test(provider + ' hides analysis in search and inspector', async ({ page }) => {
    const raw = rows.map(r => JSON.stringify(r)).join('\n')
    await page.locator('input[type=file]').setInputFiles({
      name: 'visibility.jsonl', mimeType: 'application/json', buffer: Buffer.from(raw),
    })
    await expect(page.locator('h1')).toContainText('visibility.jsonl')
    await expect(page.locator('.details')).toContainText('visible answer')
    await expect(page.locator('body')).not.toContainText('HIDDEN_')
    await page.getByRole('textbox').fill('HIDDEN_')
    await expect(page.locator('.row')).toHaveCount(0)
    await expect(page.locator('.empty')).toContainText('No matching events')
  })
}

test('recovery link points to the successful parallel retry', async ({ page }) => {
  const call = (id: string) => ({ type: 'function_call', name: 'exec_command', call_id: id, arguments: '{"cmd":"check"}' })
  const output = (id: string, exit: number) => ({ type: 'function_call_output', call_id: id, exit_code: exit, output: 'result ' + id })
  const raw = [call('a'), output('a', 1), call('b'), call('c'), output('b', 1), output('c', 0)]
    .map((payload, timestamp) => JSON.stringify({ type: 'response_item', timestamp, payload })).join('\n')
  await page.locator('input[type=file]').setInputFiles({
    name: 'parallel.jsonl', mimeType: 'application/json', buffer: Buffer.from(raw),
  })
  await expect(page.locator('h1')).toContainText('parallel.jsonl')
  await page.getByRole('button', { name: /Recovered on retry/ }).click()
  await expect(page.locator('.details')).toContainText('result c')
  await expect(page.locator('.details .state')).toContainText('Success')
})

const reviewCases: Record<string, object[]> = JSON.parse(readFileSync('tests/synthetic-review.json','utf8'))

for (const name of ['hidden-block-end-first', 'hidden-block-end-last']) {
  test(name + ' withholds a command mirror from the inspector and search', async ({ page }) => {
    const raw = reviewCases[name].map(r => JSON.stringify(r)).join('\n')
    await page.locator('input[type=file]').setInputFiles({
      name: name + '.jsonl', mimeType: 'application/json', buffer: Buffer.from(raw),
    })
    await expect(page.locator('h1')).toContainText(name)
    await expect(page.locator('.details')).toContainText('exec_command')
    expect(await page.locator('body').textContent()).not.toContain('HIDDEN_RESULT')
    await page.getByRole('textbox').fill('HIDDEN_RESULT')
    await expect(page.locator('.empty')).toContainText('No matching events')
  })
}

test('a same-line failure links to the retry from the correct parallel call', async ({ page }) => {
  const raw = reviewCases['same-line-failure'].map(r => JSON.stringify(r)).join('\n')
  await page.locator('input[type=file]').setInputFiles({
    name: 'ordered.jsonl', mimeType: 'application/json', buffer: Buffer.from(raw),
  })
  await expect(page.locator('h1')).toContainText('ordered.jsonl')
  await expect(page.locator('.detail-title')).toContainText('#2')
  await page.getByRole('button', { name: /Recovered on retry/ }).click()
  await expect(page.locator('.detail-title')).toContainText('#3')
  await expect(page.locator('.details .state')).toContainText('Success')
})

test('timeline distinguishes measured cache, zero, missing and partially covered bins', async ({ page }) => {
  const sparse = JSON.parse(readFileSync('tests/sparse-review.json', 'utf8'))
  const token = (timestamp: number, total: number, cached?: number) => ({
    timestamp, type: 'event_msg',
    payload: { type: 'token_count', info: { last_token_usage: { total_tokens: total, cached_input_tokens: cached } } },
  })
  const cases = [
    { rows: sparse['cache-sparse'], tooltip: '100 tokens · 75 cached', fraction: 0.75 },
    { rows: [token(0, 100, 0)], tooltip: '100 tokens · 0 cached', fraction: 0 },
    { rows: [token(0, 100)], tooltip: '100 tokens · cache unknown', fraction: 0 },
    { rows: [token(0, 50, 30), token(1, 50), token(100, 1)], tooltip: '100 tokens · at least 30 cached', fraction: 0.30 },
  ]
  for (const [i, example] of cases.entries()) {
    const name = 'sparse-' + i + '.jsonl'
    const raw = example.rows.map((r: object) => JSON.stringify(r)).join('\n')
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(raw) })
    await expect(page.locator('h1')).toContainText(name)
    await page.getByRole('slider').hover({ position: { x: 4, y: 40 } })
    await expect(page.locator('.tooltip')).toContainText(example.tooltip)
    const bar = page.locator('.bar').first()
    const ratio = await bar.evaluate(b => b.querySelector('.cached')!.getBoundingClientRect().height / b.getBoundingClientRect().height)
    expect(ratio).toBeCloseTo(example.fraction, 2)
  }
})
