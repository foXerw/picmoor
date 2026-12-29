import { $, element, icon, fillRule, load, save } from './ui.mjs'
import { check, formats, kinds, profileConfig, siteRule } from './config.mjs'

let state = await load()
const provider = $('#provider-form'),
  ruleForm = $('#rule-form')
const fields = provider.elements
let page = 'profiles',
  editing,
  timer

function status(message) {
  clearTimeout(timer)
  $('#status').textContent = message
  $('#status').hidden = false
  timer = setTimeout(() => {
    $('#status').hidden = true
  }, 3200)
}

function action(label, fn) {
  const button = element('button', label, 'subtle')
  button.onclick = fn
  return button
}

function item(label, detail, logo, tag, onEdit, onDelete) {
  const row = element('div', '', 'item')
  const body = element('div', '', 'detail')
  body.append(element('strong', label), element('p', detail))
  const buttons = element('div', '', 'buttons')
  buttons.append(action('编辑', onEdit), action('删除', onDelete))
  row.append(logo, body, tag, buttons)
  return row
}

async function remove(type, id, name) {
  if (!confirm('确定删除「' + name + '」？已上传的图片将保留。')) return
  try {
    await save(state, type, id)
    state = await load()
    render()
    status('已删除')
  } catch (error) {
    status(error.message)
  }
}

function render() {
  for (const section of document.querySelectorAll('main section'))
    section.hidden = section.id !== page
  for (const btn of document.querySelectorAll('nav button'))
    btn.classList.toggle('active', btn.dataset.page === page)
  const { profiles, rules } = state
  $('#choose').hidden = !!profiles.length
  $('#next').hidden = !profiles.length || !!rules.length
  $('#need-profile').hidden = !!profiles.length
  $('#new-rule').disabled = !profiles.length
  $('#no-rules').hidden = !!rules.length
  $('#provider-list').replaceChildren(
    ...profiles.map((p) => {
      const count = rules.filter((r) => r.profile === p.id).length
      const logo = element('i')
      if (p.kind === 'picmoor') {
        const img = new Image()
        img.src = 'icons/48.png'
        img.alt = ''
        logo.append(img)
      } else logo.append(icon(p.kind === 'custom' ? 'code' : 'github'))
      return item(
        p.name,
        kinds[p.kind] + ' · ' + (p.repo || new URL(p.endpoint).host),
        logo,
        element('span', count + ' 条规则', 'badge'),
        () => editProfile(p.kind, p),
        () => remove('deleteProfile', p.id, p.name),
      )
    }),
  )
  $('#rule-list').replaceChildren(
    ...rules.map((r) => {
      const title = profiles.find((p) => p.id === r.profile).name + ' · ' + formats[r.format]
      return item(
        r.site,
        title,
        icon('globe'),
        element('span', r.enabled ? '已启用' : '已暂停', r.enabled ? 'badge on' : 'badge'),
        () => editRule(r),
        () => remove('deleteRule', r.site, r.site),
      )
    }),
  )
}

function updateFields() {
  const kind = fields.kind.value,
    github = kind === 'github',
    custom = kind === 'custom'
  $('#http-fields').hidden = github
  $('#picmoor-fields').hidden = github || custom
  $('#github-fields').hidden = !github
  $('#custom-fields').hidden = $('#extra-fields').hidden = !custom
  $('#header-name').hidden = fields.auth.value !== 'header'
  $('#token-field').hidden = custom && fields.auth.value === 'none'
  $('#token-label').textContent = github ? 'GitHub 细粒度令牌' : '上传令牌'
  fields.token.placeholder = github ? 'github_pat_…' : '请使用专用上传令牌'
  $('#endpoint-label').textContent = custom ? '上传接口 · POST multipart/form-data' : '服务地址'
  fields.endpoint.placeholder = custom
    ? 'https://img.example.com/upload'
    : 'https://img.example.com'
}

function editProfile(kind, profile) {
  provider.reset()
  editing = profile?.id
  $('#provider-title').textContent = profile ? '编辑图床' : '添加图床'
  fields.kind.value = kind
  for (const radio of fields.kind) radio.disabled = !!profile && radio.value !== kind
  $('#extra-fields').open = false
  if (profile) {
    for (const key of ['name', 'dir', 'repo', 'auth', 'header', 'token', 'file', 'field']) {
      if (profile[key] !== undefined) fields[key].value = profile[key]
    }
    fields.endpoint.value =
      kind === 'picmoor' ? profile.endpoint.replace(/\/api\/upload$/, '') : profile.endpoint
    if (Object.keys(profile.extra || {}).length) {
      fields.extra.value = JSON.stringify(profile.extra)
      $('#extra-fields').open = true
    }
  }
  provider.querySelector('.error').textContent = ''
  updateFields()
  $('#provider-dialog').showModal()
  fields.name.focus()
}

function editRule(rule) {
  ruleForm.reset()
  editing = rule?.site
  $('#rule-title').textContent = rule ? '编辑规则' : '添加规则'
  ruleForm.elements.site.value = rule?.site || ''
  fillRule(state.profiles, rule)
  ruleForm.querySelector('.error').textContent = ''
  $('#rule-dialog').showModal()
  ruleForm.elements.site.focus()
}

provider.onchange = (event) => {
  if (event.target.name === 'kind') fields.token.value = ''
  updateFields()
}
// Never silently carry a credential over to a different server.
fields.endpoint.oninput = () => {
  if (editing) fields.token.value = ''
}
for (const form of [provider, ruleForm]) {
  form.onsubmit = async (event) => {
    event.preventDefault()
    const button = form.querySelector('.primary')
    button.disabled = true
    try {
      const data = Object.fromEntries(new FormData(form))
      const type = form === provider ? 'profile' : 'rule'
      const validated = type === 'profile' ? profileConfig(data) : siteRule(data)
      if (type === 'profile') {
        check(
          !state.profiles.some((p) => p.name === validated.name && p.id !== editing),
          '已有同名图床。',
        )
        // Pass unparsed strings for the worker's independent validation.
        data.endpoint = validated.endpoint
      }
      await save(state, type, editing, data)
      form.closest('dialog').close()
      state = await load()
      render()
      status(type === 'profile' ? '图床已保存' : '网站规则已保存')
    } catch (error) {
      form.querySelector('.error').textContent = error.message
    } finally {
      button.disabled = false
    }
  }
}
for (const btn of document.querySelectorAll('[data-page]'))
  btn.onclick = () => {
    page = btn.dataset.page
    render()
  }
for (const btn of document.querySelectorAll('[data-kind]'))
  btn.onclick = () => editProfile(btn.dataset.kind)
for (const btn of document.querySelectorAll('[data-close]'))
  btn.onclick = () => btn.closest('dialog').close()
for (const code of document.querySelectorAll('.origin')) code.textContent = location.origin
for (const btn of document.querySelectorAll('.copy'))
  btn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.origin)
      btn.textContent = '已复制'
      setTimeout(() => {
        btn.textContent = '复制'
      }, 1600)
    } catch {
      btn.textContent = '请手动复制'
    }
  }
$('#provider-dialog').onclose = () => provider.reset()
$('#new-profile').onclick = () => editProfile('picmoor')
$('#new-rule').onclick = () => editRule()
chrome.storage.onChanged.addListener(async (changes) => {
  if (changes.settings && !$('dialog[open]')) {
    state = await load()
    render()
  }
})
render()
