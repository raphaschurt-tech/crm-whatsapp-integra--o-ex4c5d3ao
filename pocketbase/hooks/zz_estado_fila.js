// TEMPORARIO — estado da fila e das OS apos o teste.
routerAdd('GET', '/backend/v1/zz/estado-fila', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 30, 0)
    out.fila = fila.map((r) => ({
      os: r.getString('order_code'),
      tipo: r.getString('document_type'),
      n: r.get('number'),
      s: r.getString('series'),
      st: r.getString('status'),
    }))
  } catch (err) {
    out.fila_erro = String(err).slice(0, 120)
  }
  try {
    const ordens = $app.findRecordsByFilter('orders', 'id != ""', '-updated', 12, 0)
    out.ordens = ordens.map((o) => ({
      code: o.getString('code'),
      doc: o.getString('fiscal_document'),
      st: o.getString('fiscal_status'),
      missing: o.getString('fiscal_missing').slice(0, 160),
      atualizado: o.getString('updated'),
    }))
  } catch (err) {
    out.ordens_erro = String(err).slice(0, 120)
  }
  return e.json(200, out)
})
