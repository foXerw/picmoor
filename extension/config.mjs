import './routes.js'
export const { match } = globalThis.PicMoorRoutes
export const formats = { auto: '自动识别', markdown: 'Markdown', url: '纯链接' }
export const kinds = { picmoor: 'PicMoor', github: 'GitHub', custom: '自定义 API' }
export const empty = { profiles: [], rules: [], revision: 0 }

export function check(value, message) {
  if (!value) throw new Error(message)
}

export function webURL(value) {
  const error = '请使用完整的 HTTPS 地址。本机调试可用 http://localhost 或 http://127.0.0.1。'
  check(
    typeof value === 'string' && /^https?:\/\//i.test(value) && !/[\\\x00-\x1f\x7f]/.test(value),
    error,
  )
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(error)
  }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  check(
    (url.protocol === 'https:' || local) &&
      !url.username &&
      !url.password &&
      !url.hostname.includes('*') &&
      !url.hostname.includes(':'),
    error,
  )
  return url
}

export function pattern(address) {
  const url = webURL(address)
  return url.protocol + '//' + url.hostname + '/*'
}

export function siteRule({ site, profile, format, enabled }) {
  const url = webURL(site.trim())
  check(!/[?#*]/.test(site), '网站规则请填域名或目录，去掉查询参数、锚点和通配符。')
  check(Object.hasOwn(formats, format) && profile, '请选择图床及插入格式。')
  return { site: url.origin + url.pathname.replace(/\/$/, ''), profile, format, enabled: !!enabled }
}

export function profileConfig(input) {
  const { kind, id } = input
  const name = input.name.trim()
  const token = kind === 'custom' && input.auth === 'none' ? '' : input.token.trim()
  check(Object.hasOwn(kinds, kind) && name && name.length <= 48, '请填写图床名称，最多 48 个字符。')
  check(
    !token || (/^[\x20-\x7e]{1,2048}$/.test(token) && !name.includes(token)),
    '请检查令牌格式，勿将令牌放在名称中。',
  )
  const base = { id, name, kind, token }
  if (kind === 'github') {
    const repo = input.repo
      .trim()
      .replace(/^https:\/\/github\.com\//i, '')
      .replace(/\/$/, '')
      .replace(/\.git$/, '')
    const dir = input.dir.trim().replace(/\/+$/, '')
    check(/^[\w-]+\/[\w-][\w.-]*$/.test(repo), '请填写 用户名/仓库名。')
    check(
      dir.length <= 110 && dir.split('/').every((p) => /^[\w-]+$/.test(p)),
      '目录仅支持英文、数字、短横线、下划线和 /。',
    )
    check(/^github_pat_[a-zA-Z0-9_]{20,250}$/.test(token), '请使用 GitHub 细粒度令牌。')
    check(!repo.includes(token) && !dir.includes(token), '仓库和目录不得包含令牌。')
    return { ...base, repo, dir, endpoint: 'https://api.github.com' }
  }
  const address = input.endpoint.trim()
  const url = webURL(address)
  check(
    !address.includes('#') && (!token || !address.includes(token)),
    '请去掉地址中的锚点和令牌。',
  )
  check(!/^(github_pat_|gh[pousr]_)/.test(token), 'GitHub 令牌仅限 GitHub 图床。')
  if (kind === 'picmoor') {
    check(token && !address.includes('?'), '需要独立上传令牌和不含参数的服务地址。')
    const root = url.href.replace(/\/+$/, '').replace(/\/api\/upload$/, '')
    return { ...base, endpoint: root + '/api/upload', file: 'file', field: 'url', auth: 'token' }
  }
  const { auth } = input
  const file = input.file.trim(),
    field = input.field.trim()
  check(/^[\w.\[\]-]{1,100}$/.test(file), '请检查文件字段名。')
  check(/^[\w-]+(?:\.[\w-]+)*$/.test(field), '返回地址字段形如 data.url 或 data.0.src。')
  check(['none', 'token', 'bearer', 'header'].includes(auth), '请选择鉴权方式。')
  check(auth === 'none' || token, '请填写上传令牌。')
  const header = auth === 'header' ? input.header.trim() : ''
  if (auth === 'header') {
    check(
      /^[a-z][\w-]{0,79}$/i.test(header) &&
        !/^(?:sec-|proxy-|access-control-|content-|cookie$|host$|origin$|referer$|connection$|user-agent$)/i.test(
          header,
        ),
      '请使用合法的鉴权请求头，如 X-API-Key。',
    )
  }
  let extra
  try {
    extra = JSON.parse(input.extra || '{}')
  } catch {
    throw new Error('额外表单参数需要正确的 JSON 对象。')
  }
  check(
    extra &&
      typeof extra === 'object' &&
      !Array.isArray(extra) &&
      Object.entries(extra).every(
        ([key, value]) => /^[\w.\[\]-]+$/.test(key) && key !== file && typeof value === 'string',
      ),
    '额外参数应为字符串键值对，且与文件字段不同。',
  )
  return { ...base, endpoint: url.href, auth, header, file, field, extra }
}

export function change(state, action) {
  const next = structuredClone(state)
  const { profiles, rules } = next
  const { type, id, data } = action
  if (id) {
    const exists =
      type === 'profile' || type === 'deleteProfile'
        ? profiles.some((p) => p.id === id)
        : rules.some((r) => r.site === id)
    check(exists, '配置已变更，请刷新后重试。')
  }
  if (type === 'profile') {
    const profile = profileConfig({ ...data, id: id || crypto.randomUUID() })
    check(!profiles.some((p) => p.id !== id && p.name === profile.name), '已有同名图床。')
    if (id)
      profiles.splice(
        profiles.findIndex((p) => p.id === id),
        1,
        profile,
      )
    else profiles.push(profile)
  } else if (type === 'deleteProfile') {
    check(!rules.some((r) => r.profile === id), '请先修改或移除使用此图床的网站规则。')
    next.profiles = profiles.filter((p) => p.id !== id)
  } else if (type === 'rule') {
    const rule = siteRule(data)
    check(
      profiles.some((p) => p.id === rule.profile),
      '图床不存在，请重新选择。',
    )
    check(
      !rules.some((r) => r.site !== id && r.site === rule.site),
      '此网站已有规则，请编辑原规则。',
    )
    if (id)
      rules.splice(
        rules.findIndex((r) => r.site === id),
        1,
        rule,
      )
    else rules.push(rule)
  } else if (type === 'deleteRule') {
    next.rules = rules.filter((r) => r.site !== id)
  } else throw new Error('未知操作。')
  next.revision++
  return next
}
