import { change, check, empty, match, pattern } from './config.mjs'
import { upload } from './upload.mjs'

const local = chrome.storage.local
const locked = local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
const read = async () => {
  await locked
  return (await local.get('settings')).settings || empty
}
const allowed = (address) => chrome.permissions.contains({ origins: [pattern(address)] })
const scriptId = 'picmoor-paste'
const files = ['routes.js', 'paste.js']

// Keep registrations across worker restarts. Existing pages also need a refresh
// when a rule changes, including pages that no longer have an active rule.
async function reconcile(state) {
  const [installed] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] })
  const matches = new Set()
  for (const rule of state.rules) {
    if (rule.enabled && (await allowed(rule.site))) matches.add(pattern(rule.site))
  }
  if (matches.size) {
    const script = { id: scriptId, js: files, matches: [...matches], runAt: 'document_start' }
    if (installed) await chrome.scripting.updateContentScripts([script])
    else await chrome.scripting.registerContentScripts([script])
  } else if (installed) {
    await chrome.scripting.unregisterContentScripts({ ids: [scriptId] })
  }
  const affected = [...new Set([...matches, ...(installed?.matches || [])])]
  if (!affected.length) return
  const tabs = await chrome.tabs.query({ url: affected })
  await Promise.allSettled(
    tabs.map((tab) =>
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files,
        injectImmediately: true,
      }),
    ),
  )
}

let changes = Promise.resolve()
function serialize(task) {
  const result = changes.then(task)
  changes = result.catch(() => {})
  return result
}
const refresh = () => serialize(async () => reconcile(await read()))
chrome.runtime.onInstalled.addListener(refresh)
chrome.runtime.onStartup.addListener(refresh)
chrome.permissions.onRemoved.addListener(refresh)
chrome.permissions.onAdded.addListener(refresh)

function neededOrigins(settings) {
  return new Set([
    ...settings.profiles.map((profile) => pattern(profile.endpoint)),
    ...settings.rules.filter((rule) => rule.enabled).map((rule) => pattern(rule.site)),
  ])
}

async function save(action) {
  const state = await read()
  check(state.revision === action.revision, '配置已变更，请刷新后重试。')
  const next = change(state, action)
  await local.set({ settings: next })
  try {
    await reconcile(next)
  } catch {
    await local.set({ settings: state })
    await reconcile(state)
    throw new Error('注册网站失败，请检查网站访问权限。')
  }
  // Chrome grants a host across ports and paths. Keep it while any other
  // profile or active rule still needs it.
  const keep = neededOrigins(next)
  const origins = [...neededOrigins(state)].filter((origin) => !keep.has(origin))
  if (origins.length) await chrome.permissions.remove({ origins }).catch(() => false)
  return { revision: next.revision }
}

async function handle(message, sender) {
  if (message.type === 'save') {
    check(
      ['popup.html', 'options.html'].some((file) => sender.url === chrome.runtime.getURL(file)),
      '仅限扩展设置页操作。',
    )
    return serialize(() => save(message.action))
  }
  check(
    sender.tab && sender.frameId === 0 && sender.origin === new URL(sender.url).origin,
    '不支持此页面。',
  )
  const state = await read()
  check(await allowed(sender.url), '请重新授权此网站。')
  if (message.type === 'rules') {
    // Only send non-secret metadata for this origin to the isolated script.
    const rules = state.rules.filter((r) => new URL(r.site).origin === sender.origin)
    return { rules, revision: state.revision }
  }
  check(
    message.type === 'paste' && state.revision === message.revision,
    '网站配置已变更，请刷新后重新粘贴。',
  )
  // sender.url can remain at the original document URL after pushState.
  // Recheck the browser's current top-level tab URL, never a page-supplied URL.
  const tab = await chrome.tabs.get(sender.tab.id)
  check(
    tab.url && new URL(tab.url).origin === sender.origin && !tab.pendingUrl,
    '页面正在切换，请重新粘贴。',
  )
  const rule = match(state.rules, tab.url)
  check(rule?.enabled && rule.site === message.site, '当前页面没有匹配的上传规则。')
  const profile = state.profiles.find((p) => p.id === rule.profile)
  check(profile && (await allowed(profile.endpoint)), '请到扩展设置中重新授权图床。')
  return { url: await upload(profile, message.image) }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(respond, (err) => respond({ error: err.message }))
  return true
})
