import { check, webURL } from './config.mjs'

const suffixes = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}
const messages = {
  401: '上传令牌无效',
  403: '请检查权限和允许来源',
  404: '找不到接口或仓库',
  409: '写入冲突，请检查图床',
  413: '超过图床大小限制',
  415: '图床拒绝此格式',
  422: '请检查仓库分支或文件冲突',
  429: '上传过于频繁',
  507: '图床容量不足',
}

async function request(url, options, allowMissing = false) {
  let response
  try {
    response = await fetch(url, {
      ...options,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(25000),
    })
  } catch {
    throw new Error('网络错误、重定向或超时，请核对图床后重试。')
  }
  if (allowMissing && response.status === 404) return null
  check(
    response.ok,
    (messages[response.status] || '图床请求失败') + ' (HTTP ' + response.status + ')',
  )
  return response
}

async function json(response) {
  try {
    return await response.json()
  } catch {
    throw new Error('图床没有返回有效的 JSON。')
  }
}

export function imageURL(value, token) {
  check(typeof value === 'string' && value.length <= 8192, '未找到图片链接，请检查返回地址字段。')
  const url = webURL(value)
  check(!token || !url.href.includes(token), '返回链接包含上传令牌，已拒绝插入。')
  // Keep provider-controlled punctuation inside a Markdown link destination.
  return url.href.replace(/[()'\[\]`]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

async function multipart(profile, bytes, filename, type) {
  const headers = new Headers()
  if (profile.auth === 'bearer') headers.set('Authorization', 'Bearer ' + profile.token)
  if (profile.auth === 'token') headers.set('X-Auth-Token', profile.token)
  if (profile.auth === 'header') headers.set(profile.header, profile.token)
  const body = new FormData()
  for (const [key, value] of Object.entries(profile.extra || {})) body.append(key, value)
  body.append(profile.file, new Blob([bytes], { type }), filename)
  let value = await json(await request(profile.endpoint, { method: 'POST', body, headers }))
  for (const key of profile.field.split('.')) {
    check(
      value && typeof value === 'object' && Object.hasOwn(value, key),
      '找不到 ' + profile.field + '，请核对返回地址字段。',
    )
    value = value[key]
  }
  return imageURL(value, profile.token)
}

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Use the same content-addressed paths as the PicMoor gallery. A PUT without
// a sha only creates files; it cannot overwrite another writer's content.
async function github(profile, data, hash, filename) {
  const { token, repo, dir } = profile
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }
  const api = 'https://api.github.com/'
  const root = api + 'repos/' + repo
  const user = await json(await request(api + 'user', { headers }))
  const info = await json(await request(root, { headers }))
  check(
    Number.isSafeInteger(user.id) &&
      user.id === info.owner?.id &&
      info.owner.type === 'User' &&
      info.full_name?.toLowerCase() === repo.toLowerCase() &&
      info.visibility === 'public' &&
      info.private === false &&
      info.fork === false &&
      !info.archived &&
      !info.disabled &&
      info.permissions?.push,
    '请选择本人拥有、可写且非派生的公开图片仓库。',
  )
  const branch = info.default_branch
  check(branch, '请先初始化仓库。')
  const path = dir + '/' + filename
  const dest = root + '/contents/' + path
  const head = await json(
    await request(root + '/branches/' + encodeURIComponent(branch), { headers }),
  )
  let commit = head.commit?.sha
  const valid = (value) => /^[a-f0-9]{40}$/.test(value)
  check(valid(commit), '默认分支无效。')
  const old = await request(
    dest + '?ref=' + commit,
    {
      headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
    },
    true,
  )
  if (old) {
    check((await digest(await old.arrayBuffer())) === hash, '同名文件内容不同，未覆盖。')
  } else {
    const created = await json(
      await request(dest, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Add PicMoor image', branch, content: data }),
      }),
    )
    commit = created.commit?.sha
    check(valid(commit), '无法确认提交结果，请核对仓库。')
  }
  return 'https://raw.githubusercontent.com/' + repo + '/' + commit + '/' + path
}

export async function upload(profile, { type, data }) {
  check(
    Object.hasOwn(suffixes, type) && typeof data === 'string' && data.length <= 13981016,
    '请使用 10 MiB 以内的 PNG、JPEG、GIF 或 WebP 图片。',
  )
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  check(bytes.length > 0 && bytes.length <= 10485760, '图片为空或超过 10 MiB。')
  const hash = await digest(bytes)
  const name = hash + '.' + suffixes[type]
  return profile.kind === 'github'
    ? github(profile, data, hash, name)
    : multipart(profile, bytes, name, type)
}
