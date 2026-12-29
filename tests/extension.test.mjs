import test from 'node:test'
import assert from 'node:assert/strict'
import { change, empty, match, pattern, profileConfig, siteRule } from '../extension/config.mjs'
import { imageURL, upload } from '../extension/upload.mjs'

const base = {
  kind: 'picmoor',
  name: '图库',
  endpoint: 'https://pictures.example',
  token: 'upload-test',
}
const custom = {
  ...base,
  kind: 'custom',
  file: 'photo',
  field: 'data.0.link',
  auth: 'header',
  header: 'X-Api-Key',
  extra: '{"album":"blog"}',
}
const image = { type: 'image/png', data: 'YWJj' }
const rule = (site, enabled = true) => siteRule({ site, profile: 'one', enabled, format: 'auto' })

test('rules require a full origin and match only path segments, longest first', () => {
  const rules = [
    rule('https://Example.com/blog/'),
    rule('https://example.com'),
    rule('https://example.com/blog/private', false),
  ]
  assert.equal(match(rules, 'https://example.com/blog/new?x=1#top'), rules[0])
  assert.equal(match(rules, 'https://example.com/blog'), rules[0])
  assert.equal(match(rules, 'https://example.com/blogger'), rules[1])
  assert.equal(match(rules, 'https://example.com/blog/private/docs'), rules[2])
  for (const host of [
    'http://example.com',
    'https://example.com.evil.org',
    'https://www.example.com',
    'https://example.com:2222',
  ]) {
    assert.equal(match(rules, host), undefined)
  }
  for (const bad of [
    '*',
    'https://*.example.com',
    'http://example.com',
    'https://foo.com?a=1',
    'https://foo.com/#x',
    'https://a:b@example.com',
  ])
    assert.throws(() => rule(bad))
  assert.equal(pattern('http://localhost:12345/api'), 'http://localhost/*')
})

test('configuration keeps saved bindings stable and prevents orphaned rules', () => {
  let state = change(empty, { type: 'profile', data: base })
  const id = state.profiles[0].id
  assert.equal(state.profiles[0].endpoint, 'https://pictures.example/api/upload')
  const data = { ...rule('https://abc.net'), profile: id }
  state = change(state, { type: 'rule', data })
  assert.throws(() => change(state, { type: 'deleteProfile', id }))
  assert.throws(() => change(state, { type: 'rule', data }))
  assert.throws(() =>
    change(state, {
      type: 'rule',
      data: { ...data, profile: 'unknown', site: 'https://other.example' },
    }),
  )
  assert.throws(() =>
    change(state, { type: 'profile', id: 'missing', data: { ...base, name: 'different' } }),
  )
  state = change(state, { type: 'profile', id, data: { ...base, name: 'updated' } })
  assert.equal(state.profiles[0].id, state.rules[0].profile)
  state = change(state, { type: 'deleteRule', id: data.site })
  assert.equal(change(state, { type: 'deleteProfile', id }).profiles.length, 0)
  assert.equal(empty.profiles.length, 0)
})

test('config rejects unsafe endpoints, malformed fields and token confusion', () => {
  for (const patch of [
    { endpoint: 'http://files.net' },
    { endpoint: 'https://a:b@test.com' },
    { header: 'Cookie' },
    { token: 'github_pat_secret' },
    { field: '[payload]' },
    { file: '' },
    { extra: '{"photo":"body"}' },
    { extra: '[]' },
    { extra: 'bad json' },
  ]) {
    assert.throws(() => profileConfig({ ...custom, ...patch }))
  }
  assert.equal(profileConfig({ ...custom, auth: 'none' }).token, '')
  assert.throws(() => profileConfig({ ...base, token: '' }))
})

test('only safe absolute URLs are returned, Markdown syntax remains inside the link', () => {
  for (const url of [
    'data:image/png,foo',
    'javascript:alert(1)',
    '//test.org/image',
    'http://unsafe.org/',
    'https://a:b@example.com',
    'https://a.com/secret',
    'https://a.com/\ntext',
    42,
  ]) {
    assert.throws(() => imageURL(url, 'secret'))
  }
  assert.equal(imageURL('https://img.example/a(1).jpg'), 'https://img.example/a%281%29.jpg')
})

test('multipart uploads support auth modes and nested fields without leaking filenames', async (t) => {
  let auth
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://pictures.example/')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.deepEqual(Object.fromEntries(options.headers), auth)
    assert.equal(options.body.get('album'), 'blog')
    const file = options.body.get('photo')
    assert.match(file.name, /^[0-9a-f]{64}\.png$/)
    assert.equal(await file.text(), 'abc')
    return Response.json({ data: [{ link: 'https://example.org/shot.png' }] })
  })
  for (const [mode, headers] of Object.entries({
    none: {},
    header: { 'x-api-key': base.token },
    token: { 'x-auth-token': base.token },
    bearer: { authorization: 'Bearer ' + base.token },
  })) {
    auth = headers
    assert.equal(
      await upload(profileConfig({ ...custom, auth: mode }), image),
      'https://example.org/shot.png',
    )
  }
})

test('invalid responses never become image links', async (t) => {
  let response
  t.mock.method(globalThis, 'fetch', async () => response)
  for (response of [
    new Response('not json'),
    Response.json({ url: 'javascript:evil' }),
    Response.json({ other: 'x' }),
    Response.json({ url: 'https://example.org/fake.png' }, { status: 403 }),
  ]) {
    await assert.rejects(upload(profileConfig(base), image))
  }
  await assert.rejects(upload(profileConfig(base), { ...image, type: 'image/svg+xml' }))
})

test('GitHub creates without overwrite, reuses identical content and rejects a private repo', async (t) => {
  const profile = profileConfig({
    kind: 'github',
    name: 'repo',
    repo: 'writer/images',
    dir: 'posts/2026',
    token: 'github_pat_' + 'x'.repeat(32),
  })
  const head = 'a'.repeat(40),
    created = 'b'.repeat(40)
  let existing,
    writes = 0,
    privateRepo = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.startsWith('https://api.github.com/'))
    assert.equal(options.headers.Authorization, 'Bearer ' + profile.token)
    if (url.endsWith('/user')) return Response.json({ id: 12 })
    if (url.endsWith('/repos/writer/images'))
      return Response.json({
        owner: { id: 12, type: 'User' },
        full_name: profile.repo,
        visibility: 'public',
        private: privateRepo,
        fork: false,
        permissions: { push: true },
        default_branch: 'main',
      })
    if (url.endsWith('/branches/main')) return Response.json({ commit: { sha: head } })
    assert.ok(url.includes('/contents/posts/2026/'))
    if (options.method === 'PUT') {
      writes++
      const body = JSON.parse(options.body)
      assert.equal(body.sha, undefined)
      assert.equal(body.content, image.data)
      assert.equal(body.branch, 'main')
      return Response.json({ commit: { sha: created } })
    }
    return existing ? new Response(existing) : new Response(null, { status: 404 })
  })
  assert.ok(
    (await upload(profile, image)).startsWith(
      'https://raw.githubusercontent.com/writer/images/' + created + '/posts/2026/',
    ),
  )
  existing = 'abc'
  assert.ok((await upload(profile, image)).includes('/' + head + '/'))
  existing = 'different'
  await assert.rejects(upload(profile, image), /同名/)
  privateRepo = true
  await assert.rejects(upload(profile, image), /公开/)
  assert.equal(writes, 1)
})
