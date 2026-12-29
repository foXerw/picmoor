// Chrome match patterns ignore ports. Apply the full origin and path again both
// at paste time and in the worker. A paused subpath masks a wider rule.
globalThis.PicMoorRoutes = {
  match(rules, address) {
    const { origin, pathname } = new URL(address)
    let best
    for (const rule of rules) {
      const site = new URL(rule.site)
      if (site.origin !== origin) continue
      const base = site.pathname.replace(/\/$/, '')
      if (pathname !== base && !pathname.startsWith(base + '/')) continue
      if (!best || rule.site.length > best.site.length) best = rule
    }
    return best
  },
}
