;(() => {
  // Re-running the registered script refreshes permissions without adding a
  // second listener. Keep everything inside Chrome's isolated world.
  if (globalThis.picmoorRefresh) return globalThis.picmoorRefresh()
  const { match } = globalThis.PicMoorRoutes
  let config
  let refreshId = 0
  globalThis.picmoorRefresh = async () => {
    const id = ++refreshId
    config = null
    try {
      const result = await chrome.runtime.sendMessage({ type: 'rules' })
      if (id === refreshId && result?.rules) config = result
    } catch {
      /* Permission removed or extension reloaded. */
    }
  }
  globalThis.picmoorRefresh()
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) globalThis.picmoorRefresh()
  })

  function notify(message, links = []) {
    const box = document.createElement('div')
    box.style.cssText = 'all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647'
    const shadow = box.attachShadow({ mode: 'closed' })
    const panel = document.createElement('div')
    panel.style.cssText =
      'padding:14px 18px;border-radius:14px;background:#1c2340;color:white;max-width:min(380px,80vw);box-shadow:0 6px 36px #1113;font:14px/1.6 system-ui;overflow-wrap:anywhere'
    panel.setAttribute('role', 'status')
    panel.textContent = 'PicMoor · ' + message
    shadow.append(panel)
    if (links.length) {
      const field = document.createElement('textarea')
      field.readOnly = true
      field.value = links.join('\n')
      field.style.cssText = 'display:block;margin:8px 0;width:100%;font:13px/1.5 monospace'
      field.onclick = () => field.select()
      panel.append(field)
    }
    const close = document.createElement('button')
    close.textContent = '关闭'
    close.style.cssText =
      'cursor:pointer;background:transparent;border:0;color:#99ffdf;font-size:13px'
    close.onclick = () => box.remove()
    panel.append(close)
    document.documentElement.append(box)
    setTimeout(() => box.remove(), links.length ? 60000 : 8000)
  }

  function sendInput(editor, data) {
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertReplacementText',
        data,
      }),
    )
  }

  // Locate a unique marker again after upload. Don't move the caret past text
  // typed in the meantime or reinsert an image the author has removed.
  function markText(editor, format) {
    const marker = '〔传图中 ' + crypto.randomUUID().slice(0, 8) + '〕'
    const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd)
    const single = editor instanceof HTMLInputElement
    const separator = single ? ' ' : '\n'
    editor.setRangeText(marker, editor.selectionStart, editor.selectionEnd, 'end')
    sendInput(editor, marker)
    return (links, failed) => {
      const index = editor.value.indexOf(marker)
      if (!editor.isConnected || index < 0 || index !== editor.value.lastIndexOf(marker))
        return false
      const markdown = format === 'markdown' || (format === 'auto' && !single)
      const results = links.map((url) => (markdown ? '![](' + url + ')' : url))
      if (failed && selected) results.push(selected)
      const text = results.join(separator)
      const adjust = (pos) =>
        pos <= index ? pos : index + text.length + Math.max(0, pos - index - marker.length)
      const start = adjust(editor.selectionStart),
        end = adjust(editor.selectionEnd)
      const direction = editor.selectionDirection
      editor.setRangeText(text, index, index + marker.length)
      editor.setSelectionRange(start, end, direction)
      sendInput(editor, text)
      return true
    }
  }

  function markRich(editor, format) {
    const selection = window.getSelection()
    if (!selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    if (!editor.contains(range.commonAncestorContainer)) return
    const previous = range.extractContents()
    const placeholder = document.createElement('span')
    const label = '〔图片上传中…〕'
    placeholder.textContent = label
    placeholder.contentEditable = 'false'
    range.insertNode(placeholder)
    range.setStartAfter(placeholder)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
    sendInput(editor, label)
    return (links, failed) => {
      if (
        !placeholder.isConnected ||
        !editor.contains(placeholder) ||
        placeholder.textContent !== label
      )
        return false
      const fragment = document.createDocumentFragment()
      for (const url of links) {
        if (format === 'auto' && editor.contentEditable !== 'plaintext-only') {
          const img = document.createElement('img')
          img.alt = ''
          img.referrerPolicy = 'no-referrer'
          img.src = url
          fragment.append(img)
        } else {
          if (fragment.childNodes.length) fragment.append('\n')
          fragment.append(format === 'markdown' ? '![](' + url + ')' : url)
        }
      }
      if (failed) fragment.append(previous)
      placeholder.replaceWith(fragment)
      sendInput(editor, links.join('\n'))
      return true
    }
  }

  function read(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve({ type: file.type, data: reader.result.split(',')[1] })
      reader.onerror = () => reject(new Error('无法读取剪贴板图片。'))
      reader.readAsDataURL(file)
    })
  }

  async function process(files, rule, revision, finish, page) {
    const links = [],
      errors = []
    for (const file of files) {
      try {
        const image = await read(file)
        if (location.href !== page) throw new Error('页面已切换，已停止上传。')
        const result = await chrome.runtime.sendMessage({
          type: 'paste',
          revision,
          site: rule.site,
          image,
        })
        if (!result?.url) throw new Error(result?.error || '上传失败，请核对图床。')
        links.push(result.url)
      } catch (err) {
        errors.push(err.message)
      }
    }
    if (location.href !== page) {
      finish([], true)
      return
    }
    if (!finish(links, errors.length) && links.length) {
      notify('原位置已改变，已上传的链接可在此复制。' + (errors[0] || ''), links)
    } else if (errors.length) {
      notify(errors.length + ' 张上传失败。' + errors[0])
    }
  }

  window.addEventListener(
    'paste',
    (event) => {
      if (!event.isTrusted || event.defaultPrevented || !config || !chrome.runtime?.id) return
      const rule = match(config.rules, location.href)
      if (!rule?.enabled) return
      const editor = event.composedPath()[0]
      if (
        !(editor instanceof HTMLElement) ||
        editor.closest(
          '.monaco-editor,.cm-editor,.CodeMirror,.ProseMirror,.ql-editor,[data-lexical-editor]',
        )
      )
        return
      const plain =
        editor instanceof HTMLTextAreaElement ||
        (editor instanceof HTMLInputElement && editor.type === 'text')
      if (plain ? editor.readOnly || editor.disabled : !editor.isContentEditable) return
      const clipboard = event.clipboardData
      const files = Array.from(clipboard?.files || [])
      if (
        !files.length ||
        files.some((f) => !f.type.startsWith('image/')) ||
        clipboard.getData('text/plain').trim()
      )
        return
      if (
        files.length > 10 ||
        files.some(
          (f) => !/^image\/(png|jpeg|gif|webp)$/.test(f.type) || !f.size || f.size > 10485760,
        )
      ) {
        notify('每次最多 10 张，每张限 10 MiB，支持 PNG、JPEG、GIF 和 WebP。')
        return
      }
      const page = location.href
      const revision = config.revision
      const finish = plain ? markText(editor, rule.format) : markRich(editor, rule.format)
      if (!finish) return
      event.preventDefault()
      event.stopImmediatePropagation()
      process(files, rule, revision, finish, page)
    },
    true,
  )
})()
