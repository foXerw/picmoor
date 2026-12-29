import { empty, formats, pattern } from './config.mjs'

export const $ = (selector) => document.querySelector(selector)
export const load = async () => (await chrome.storage.local.get('settings')).settings || empty

const icons = {
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  box: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5l9 4.5 9-4.5M12 12v9M7.5 5.3l9 4.5',
  globe:
    'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM2.5 12h19M12 2.5c-5 5-5 14 0 19 5-5 5-14 0-19Z',
  lock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v3',
  book: 'M12 6c-3-2-6-2-10-1v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-4-1-7-1-10 1Zm0 0v14',
  info: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 16v-5M12 7.7v.2',
  settings:
    'M9.5 4 10 2h4l.5 2 2.2 1.3 2.2-.5 2 3.5-1.5 1.6v4.2l1.5 1.6-2 3.5-2.2-.5-2.2 1.3-.5 2h-4l-.5-2-2.2-1.3-2.2.5-2-3.5 1.5-1.6V9.9L3.1 8.3l2-3.5 2.2.5zM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0Z',
  github:
    'M8 21v-2c-4 1-4-2-6-2M8 21v-4c0-1 .3-1.5 1-2-4-.5-6-2-6-6q0-2 1.5-3.5C4 4 4 3 4.5 2c1.5 0 3 1 4 1.5a13 13 0 0 1 7 0c1-.5 2.5-1.5 4-1.5.5 1 .5 2 0 3.5Q21 7 21 9c0 4-2 5.5-6 6 .7.5 1 1 1 2v4',
}
export function element(tag, text, style) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (style) node.className = style
  return node
}
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', icons[name])
  svg.append(path)
  return svg
}
for (const node of document.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon))

export function fillRule(profiles, rule) {
  const root = $('#rule-fields')
  root.innerHTML = `
    <label>上传图床<select name="profile" required></select></label>
    <label>插入格式<select name="format"></select></label>
    <label class="switch">粘贴图片时自动上传<input type="checkbox" name="enabled" role="switch"></label>
    <small>启用后，粘贴的图片可能在文章发布前公开。</small>`
  const select = root.querySelector('[name=profile]')
  for (const p of profiles) select.add(new Option(p.name, p.id))
  if (rule) select.value = rule.profile
  const format = root.querySelector('[name=format]')
  for (const [id, label] of Object.entries(formats)) format.add(new Option(label, id))
  format.value = rule?.format || 'auto'
  root.querySelector('[name=enabled]').checked = rule?.enabled ?? true
}

export async function save(state, type, id, data) {
  const origins = []
  if (type === 'profile') origins.push(pattern(data.endpoint))
  if (type === 'rule' && data.enabled) {
    const profile = state.profiles.find((p) => p.id === data.profile)
    origins.push(pattern(data.site), pattern(profile.endpoint))
  }
  // Request optional origins synchronously from the user's click.
  if (origins.length && !(await chrome.permissions.request({ origins: [...new Set(origins)] }))) {
    throw new Error('未获得访问权限，配置未保存。')
  }
  const action = { type, id, data, revision: state.revision }
  const result = await chrome.runtime.sendMessage({ type: 'save', action })
  if (result.error) throw new Error(result.error)
}
