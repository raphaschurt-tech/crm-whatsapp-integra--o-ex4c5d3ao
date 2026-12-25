// TEMPORARIO — confere se o worker tem token para puxar a fila.
routerAdd('GET', '/backend/v1/zz/tokenconf', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    const tk = String(st.getString('dfe_worker_token') || '')
    out.tem_token = tk.length > 0
    out.tamanho_token = tk.length
    out.live = st.get('fiscal_live_enabled')
    out.ambiente = st.getString('fiscal_environment')
    out.serie_teste = st.get('fiscal_serie_teste')
  } catch (err) {
    out.erro = String(err).slice(0, 150)
  }
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 10, 0)
    out.fila = fila.map((r) => ({
      os: r.getString('order_code'),
      tipo: r.getString('document_type'),
      n: r.get('number'),
      s: r.getString('series'),
      st: r.getString('status'),
      tentativas: r.get('attempts'),
    }))
  } catch (_) {}
  return e.json(200, out)
})
