// TEMPORARIO — restaura a OS usada no teste e mostra o estado final.
routerAdd('POST', '/backend/v1/zz/fecha', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // 1) restaura a OS que o teste marcou (PED-0007), deixando o campo limpo
  try {
    const o = $app.findFirstRecordByFilter('orders', 'code = "PED-0007"')
    o.set('fiscal_document', '')
    o.set('fiscal_status', '')
    o.set('fiscal_missing', '')
    o.set('fiscal_hook_em', '')
    $app.save(o)
    out.os_restaurada = 'PED-0007'
  } catch (err) {
    out.os_restaurada = 'erro: ' + String(err).slice(0, 120)
  }

  // 2) estado final
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    out.settings = {
      serie_teste: st.get('fiscal_serie_teste'),
      next_nfe: st.get('fiscal_next_nfe'),
      next_nfse: st.get('fiscal_next_nfse'),
      ambiente: st.getString('fiscal_environment'),
      live: st.get('fiscal_live_enabled'),
    }
  } catch (_) {}

  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 20, 0)
    out.fila = fila.length
  } catch (_) {
    out.fila = 'erro'
  }

  // 3) novembro: sem categoria e transferencia
  let semQtd = 0
  let semTot = 0
  let transfTot = 0
  const cols = ['accounts_payable', 'accounts_receivable']
  for (let c = 0; c < cols.length; c++) {
    let recs = []
    try {
      recs = $app.findRecordsByFilter(cols[c], 'id != ""', 'due_date', 50000, 0)
    } catch (_) {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (String(r.getString('due_date') || '').slice(0, 7) !== '2026-11') continue
      const catId = r.getString('category')
      if (!catId) {
        semQtd++
        semTot += Number(r.get('amount') || 0)
        continue
      }
      try {
        const c2 = $app.findRecordById('financial_categories', catId)
        if (c2.getBool('is_transferencia')) transfTot += Number(r.get('amount') || 0)
      } catch (_) {}
    }
  }
  out.nov = {
    sem_categoria_qtd: semQtd,
    sem_categoria_total: Math.round(semTot * 100) / 100,
    transferencia_fora_dre: Math.round(transfTot * 100) / 100,
  }

  // 4) trava dos produtos
  try {
    let travados = 0
    let total = 0
    let off = 0
    for (let k = 0; k < 40; k++) {
      const lote = $app.findRecordsByFilter('products', 'id != ""', 'sku', 500, off)
      if (!lote || !lote.length) break
      for (let i = 0; i < lote.length; i++) {
        total++
        if (lote[i].getBool('sync_locked') === true) travados++
      }
      off += 500
    }
    out.trava = { travados: travados, total: total }
  } catch (_) {}

  return e.json(200, out)
})
