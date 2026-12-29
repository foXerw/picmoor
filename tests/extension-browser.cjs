// Run after building the Go server. Uses isolated Chrome for Testing and local
// fixtures only. No external image host or real credentials are needed.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright')

async function listen(handler) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
const origin = (s) => 'http://127.0.0.1:' + s.address().port
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function paste(page, selector, value) {
  await page.bringToFront()
  await page.focus(selector)
  await page.evaluate(async (text) => {
    if (text) return navigator.clipboard.writeText(text)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 12
    canvas.getContext('2d').fillRect(0, 0, 6, 6)
    const image = await new Promise((resolve) => canvas.toBlob(resolve))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
  }, value)
  await page.keyboard.press('Control+v')
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'picmoor-browser-'))
  const extension = path.join(work, 'extension')
  fs.cpSync(path.resolve(__dirname, '../extension'), extension, { recursive: true })
  // Headless test runners have no UI for accepting the optional host prompt.
  // Pregrant only loopback in the disposable copy. Keep production JS unchanged.
  const manifestPath = path.join(extension, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath))
  assert.equal(manifest.host_permissions, undefined)
  manifest.host_permissions = ['http://127.0.0.1/*']
  fs.writeFileSync(manifestPath, JSON.stringify(manifest))
  const ctx = await chromium.launchPersistentContext(path.join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    viewport: { width: 1160, height: 760 },
  })
  ctx.setDefaultTimeout(6000)
  const servers = []
  let go
  try {
    const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
    const ext = 'chrome-extension://' + new URL(worker.url()).host
    const errors = []
    ctx.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
    const editor = (req, res) => {
      res.setHeader('Content-Type', 'text/html;charset=UTF-8')
      if (process.env.ONEPOST_HTML && req.url === '/onepost/') {
        return res.end(fs.readFileSync(process.env.ONEPOST_HTML))
      }
      res.end('<textarea>前后</textarea><input type="text"><div contenteditable="true"></div>')
    }
    const a = await listen(editor),
      b = await listen(editor),
      unused = await listen(editor)
    servers.push(a, b, unused)
    const requests = []
    let fail = false
    const api = await listen(async (req, res) => {
      const body = []
      for await (const chunk of req) body.push(chunk)
      requests.push({
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(body).toString('latin1'),
      })
      await sleep(300)
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          data: {
            items: [{ link: fail ? 'javascript:alert(1)' : 'https://img.example.com/post(2).png' }],
          },
        }),
      )
    })
    servers.push(api)
    const temp = await listen(editor)
    const local = origin(temp)
    temp.close()
    const config = path.join(work, 'config.yaml')
    fs.writeFileSync(
      config,
      JSON.stringify({
        listen: new URL(local).host,
        baseURL: local,
        storageDir: path.join(work, 'images'),
        token: 'admin-only',
        uploadToken: 'test-uploader',
        allowedOrigins: [ext],
      }),
    )
    go = spawn(
      process.env.IMG_SERVER || path.resolve(__dirname, '../server/imgserver'),
      ['-config', config],
      { stdio: 'inherit' },
    )
    for (let i = 0; i < 30; i++) {
      if (
        await fetch(local + '/healthz').then(
          (r) => r.ok,
          () => false,
        )
      )
        break
      await sleep(100)
    }
    assert.equal(
      (
        await fetch(local + '/api/upload/info', {
          headers: { Origin: ext, 'X-Auth-Token': 'test-uploader' },
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await fetch(local + '/api/upload/info', {
          headers: { Origin: 'https://example.org', 'X-Auth-Token': 'test-uploader' },
        })
      ).status,
      403,
    )
    const p = await ctx.newPage()
    await p.goto(ext + '/options.html')
    const provider = p.locator('#provider-form')
    const rule = p.locator('#rule-form')
    const save = async (form) => {
      await form.locator('.primary').click()
      try {
        await form.waitFor({ state: 'hidden' })
      } catch (e) {
        console.log('Settings:', await form.locator('.error').innerText())
        throw e
      }
    }
    await p.click('[data-kind=picmoor]')
    await provider.locator('[name=name]').fill('个人图库')
    await provider.locator('[name=endpoint]').fill(local)
    await provider.locator('[name=token]').fill('test-uploader')
    await save(provider)
    await p.click('#new-profile')
    await provider.locator('[value=custom]').check()
    await provider.locator('[name=name]').fill('博客图床')
    await provider.locator('[name=endpoint]').fill(origin(api) + '/publish')
    await provider.locator('[name=file]').fill('picture')
    await provider.locator('[name=field]').fill('data.items.0.link')
    await provider.locator('[name=token]').fill('sample-token')
    await provider.locator('summary').click()
    await provider.locator('[name=extra]').fill('{"album":"blog"}')
    await save(provider)
    await p.click('nav [data-page=rules]')
    const addRule = async (site, profile, format, enabled = true) => {
      await p.click('#new-rule')
      await rule.locator('[name=site]').fill(site)
      await rule.locator('[name=profile]').selectOption({ label: profile })
      await rule.locator('[name=format]').selectOption(format)
      await rule.locator('[name=enabled]').setChecked(enabled)
      await save(rule)
    }
    const first = await ctx.newPage(),
      second = await ctx.newPage()
    for (const s of [a, b, unused])
      await ctx.grantPermissions(['clipboard-write', 'clipboard-read'], { origin: origin(s) })
    await first.goto(origin(a) + '/write')
    await p.bringToFront()
    await addRule(origin(a), '个人图库', 'auto')
    await addRule(origin(b), '博客图床', 'markdown')
    await addRule(origin(b) + '/private', '博客图床', 'url', false)
    await second.goto(origin(b) + '/write')
    await second.waitForTimeout(100)
    await first.locator('textarea').evaluate((el) => el.setSelectionRange(1, 1))
    await paste(first, 'textarea')
    await first.waitForFunction(() => document.querySelector('textarea').value.includes('![]('))
    const inserted = await first.inputValue('textarea')
    assert.ok(
      inserted.startsWith('前![](' + local + '/objects/') && inserted.endsWith('.png)后'),
      inserted,
    )
    assert.equal((await fetch(inserted.slice(5, -2))).status, 200)
    assert.equal(requests.length, 0)
    await first.locator('div').focus()
    await paste(first, 'div')
    await first.waitForSelector('div[contenteditable] img')
    assert.equal(await first.getAttribute('div img', 'src'), inserted.slice(5, -2))
    console.log('PASS self-hosted server, live tab, rich text, image download and route isolation')
    const url = 'https://img.example.com/post%282%29.png'
    await second.locator('textarea').evaluate((el) => el.setSelectionRange(1, 1))
    await paste(second, 'textarea')
    await second.waitForFunction(() => document.querySelector('textarea').value.includes('传图中'))
    await second.keyboard.insertText('继续')
    await second.waitForFunction(() => document.querySelector('textarea').value.includes('![]('))
    assert.equal(await second.inputValue('textarea'), '前![](' + url + ')继续后')
    await second.keyboard.insertText('写')
    assert.equal(await second.inputValue('textarea'), '前![](' + url + ')继续写后')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].headers.authorization, 'Bearer sample-token')
    assert.equal(requests[0].headers.origin, ext)
    assert.equal(requests[0].url, '/publish')
    assert.match(requests[0].body, /name="picture"; filename="[a-f0-9]{64}\.png"/)
    assert.match(requests[0].body, /name="album"\r\n\r\nblog/)
    assert.equal(requests[0].headers.cookie, undefined)
    assert.equal(requests[0].headers.referer, undefined)
    console.log('PASS custom API, header and form parameters, nested response, caret while typing')
    fail = true
    await second.locator('textarea').fill('恢复选中内容')
    await second.locator('textarea').selectText()
    await paste(second, 'textarea')
    await second.waitForFunction(() => document.querySelector('textarea').value.includes('传图中'))
    await second.waitForFunction(() => document.querySelector('textarea').value === '恢复选中内容')
    assert.equal(requests.length, 2)
    fail = false
    await second.locator('textarea').fill('')
    await paste(second, 'textarea', '纯文字')
    assert.equal(await second.inputValue('textarea'), '纯文字')
    await second.evaluate(() => {
      const data = new DataTransfer()
      data.items.add(new File(['test'], 'bad.png', { type: 'image/png' }))
      document
        .querySelector('textarea')
        .dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data }))
    })
    await second.evaluate(() => history.pushState({}, '', '/private/note'))
    await paste(second, 'textarea')
    await first.goto(origin(unused))
    await first.waitForTimeout(100)
    await paste(first, 'textarea')
    await first.waitForTimeout(400)
    assert.equal(requests.length, 2)
    assert.equal(await second.inputValue('textarea'), '纯文字')
    assert.equal(await first.inputValue('textarea'), '前后')
    assert.deepEqual(errors, [])
    console.log(
      'PASS unsafe URL, failed selection restore, normal text, synthetic events, paused directory, unmatched origin',
    )
    await p.bringToFront()
    await p.reload()
    await p.click('nav [data-page=rules]')
    assert.equal(await p.locator('#rule-list .item').count(), 3)
    await p.locator('#rule-list .item').nth(1).getByText('编辑').click()
    await rule.locator('[name=format]').selectOption('url')
    await save(rule)
    await second.goto(origin(b) + '/write')
    await second.waitForTimeout(100)
    await second.fill('textarea', '')
    await paste(second, 'textarea')
    await second.waitForFunction((url) => document.querySelector('textarea').value === url, url)
    assert.equal(requests.length, 3)
    assert.deepEqual(errors, [])
    console.log('PASS persisted and edited rule, raw URL output')
    // Open the same popup document in a background tab so its activeTab query
    // resolves to the editor in the foreground.
    const popup = await ctx.newPage()
    await second.bringToFront()
    await popup.goto(ext + '/popup.html')
    await popup.waitForSelector('#popup-form', { state: 'attached' })
    await popup.waitForFunction(() => !document.querySelector('#popup-form').hidden)
    assert.equal(await popup.innerText('#address'), new URL(origin(b)).host)
    assert.equal(await popup.inputValue('select[name=format]'), 'url')
    await popup.bringToFront()
    await popup.selectOption('select[name=site]', origin(b) + '/write')
    await popup.selectOption('select[name=profile]', { label: '个人图库' })
    await popup.selectOption('select[name=format]', 'auto')
    await popup.click('#save')
    await popup.waitForFunction(() =>
      document.querySelector('#save').textContent.includes('已保存'),
    )
    await second.fill('input', '')
    await paste(second, 'input')
    await second.waitForFunction(
      (url) => document.querySelector('input').value.startsWith(url),
      local,
    )
    assert.equal(requests.length, 3)
    assert.deepEqual(errors, [])
    console.log('PASS toolbar scope override for an already open editor')
    await second.fill('textarea', '')
    await second.evaluate(() => history.pushState({}, '', '/other'))
    await paste(second, 'textarea')
    await second.waitForFunction(() => document.querySelector('textarea').value.includes('传图中'))
    await second.fill('textarea', '我已删除占位符')
    await sleep(550)
    assert.equal(await second.inputValue('textarea'), '我已删除占位符')
    assert.equal(requests.length, 4)
    console.log('PASS same-page route change and marker deletion')

    if (process.env.ONEPOST_HTML) {
      await p.bringToFront()
      await addRule(origin(b) + '/onepost', '博客图床', 'auto')
      await second.goto(origin(b) + '/onepost/')
      await second.waitForFunction(() => !!document.querySelector('#source')?.onpaste)
      await second.fill('#source', '开头')
      await second.locator('#source').evaluate((el) => el.setSelectionRange(2, 2))
      await paste(second, '#source')
      await second.waitForFunction(
        (url) => document.querySelector('#source').value === '开头![](' + url + ')',
        url,
      )
      assert.equal(requests.length, 5)
      assert.deepEqual(errors, [])
      console.log('PASS OnePost standalone editor, single upload with no draft placeholder')
    }
  } finally {
    await ctx.close()
    go?.kill()
    for (const s of servers) s.close()
    fs.rmSync(work, { recursive: true, force: true })
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
