// TEMPORARIO — mostra o payload completo que foi para a fila.
routerAdd('GET', '/backend/v1/zz/payload', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 5, 0)
    out.itens = []
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      const p = String(r.getString('payload') || '')
      let obj = null
      try {
        obj = JSON.parse(p)
      } catch (_) {}
      out.itens.push({
        os: r.getString('order_code'),
        tipo: r.getString('document_type'),
        numero: r.get('number'),
        serie: r.getString('series'),
        status: r.getString('status'),
        payload: obj,
        payload_bruto: obj ? null : p.slice(0, 600),
      })
    }
  } catch (err) {
    out.erro = String(err).slice(0, 160)
  }
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    out.config = {
      ctrib: st.getString('fiscal_ctrib_nac'),
      nbs: st.getString('fiscal_nbs'),
      cst: st.getString('fiscal_cst'),
      cclass: st.getString('fiscal_cclass_trib'),
      cindop: st.getString('fiscal_cind_op'),
      serie_nfse: st.getString('fiscal_nfse_serie'),
      next_nfse: st.get('fiscal_next_nfse'),
      ambiente: st.getString('fiscal_environment'),
      live: st.get('fiscal_live_enabled'),
    }
  } catch (_) {}
  return e.json(200, out)
})
