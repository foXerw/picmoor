import { $, fillRule, load, save } from './ui.mjs'
import { match, siteRule, webURL } from './config.mjs'

$('#manage').onclick = $('#setup').onclick = () => chrome.runtime.openOptionsPage()
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
const state = await load()
const form = $('#popup-form')
let url
try {
  url = webURL(tab.url)
} catch {
  /* Browser UI and other unsupported pages */
}
$('#address').textContent = url?.host || '当前页面不可用'
if (!url || !state.profiles.length) {
  $('#start').hidden = false
  if (!url && state.profiles.length) {
    $('#start h2').textContent = '请打开写作网站'
    $('#start p').textContent = '浏览器内部页面和本地文件不支持粘贴上传。'
    $('#setup').textContent = '管理网站规则'
  }
} else {
  let active = match(state.rules, url)
  const scope = form.elements.site
  const choices = new Set([url.origin])
  let site = url.origin
  for (const part of url.pathname.split('/').slice(1).filter(Boolean)) {
    site += '/' + part
    choices.add(site)
  }
  if (active) choices.add(active.site)
  for (const value of choices) {
    scope.add(new Option(value === url.origin ? '整个网站' : new URL(value).pathname, value))
  }
  scope.value = active?.site || url.origin
  const render = () => {
    const rule = state.rules.find((r) => r.site === scope.value)
    fillRule(state.profiles, rule || active)
    $('#badge').textContent = rule?.enabled ? '已启用' : rule ? '已暂停' : '新规则'
    $('#badge').classList.toggle('on', !!rule?.enabled)
    $('#save').textContent = '保存网站规则'
    $('.error').textContent = ''
  }
  scope.onchange = render
  form.oninput = () => {
    $('#save').textContent = '保存网站规则'
  }
  render()
  form.hidden = false
  form.onsubmit = async (event) => {
    event.preventDefault()
    $('#save').disabled = true
    try {
      const data = siteRule(Object.fromEntries(new FormData(form)))
      const id = state.rules.find((r) => r.site === data.site)?.site
      await save(state, 'rule', id, data)
      Object.assign(state, await load())
      active = match(state.rules, url)
      render()
      $('#save').textContent = '✓  已保存'
    } catch (error) {
      $('.error').textContent = error.message
    } finally {
      $('#save').disabled = false
    }
  }
}
