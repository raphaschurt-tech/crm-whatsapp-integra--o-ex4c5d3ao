// TEMPORARIO — confere 0271 e 0272. Remover depois.
routerAdd('GET', '/backend/v1/zz/confere-272', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // settings
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    out.serie_teste = st.get('fiscal_serie_teste')
    out.nfe_serie = st.getString('fiscal_nfe_serie')
    out.next_nfe = st.get('fiscal_next_nfe')
    out.nfse_serie = st.getString('fiscal_nfse_serie')
    out.next_nfse = st.get('fiscal_next_nfse')
    out.live = st.get('fiscal_live_enabled')
    out.ambiente = st.getString('fiscal_environment')
  } catch (_) {}

  // denise
  out.denise = []
  const cols = ['accounts_receivable', 'accounts_payable']
  for (let c = 0; c < cols.length; c++) {
    let recs = []
    try {
      recs = $app.findRecordsByFilter(cols[c], 'id != ""', 'due_date', 50000, 0)
    } catch (_) {}
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const f = String(
        r.getString('supplier_name') || r.getString('customer_name') || '',
      ).toLowerCase()
      if (f.indexOf('denise') < 0) continue
      let catNome = ''
      const cid = r.getString('category')
      if (cid) {
        try {
          catNome = $app.findRecordById('financial_categories', cid).getString('name')
        } catch (_) {}
      }
      out.denise.push({
        col: cols[c],
        data: String(r.getString('due_date')).slice(0, 10),
        v: Number(r.get('amount') || 0),
        cat: catNome,
        desc: r.getString('description').slice(0, 40),
      })
    }
  }

  // fila fiscal
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 50, 0)
    out.fila = fila.map((r) => ({
      os: r.getString('order_code'),
      tipo: r.getString('document_type'),
      n: r.get('number'),
      s: r.getString('series'),
      st: r.getString('status'),
    }))
  } catch (_) {
    out.fila = []
  }

  // notas sem categoria restantes em novembro
  try {
    let qtd = 0
    let total = 0
    for (let c = 0; c < cols.length; c++) {
      let recs = []
      try {
        recs = $app.findRecordsByFilter(cols[c], 'id != ""', 'due_date', 50000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (r.getString('category')) continue
        if (String(r.getString('due_date') || '').slice(0, 7) !== '2026-11') continue
        qtd++
        total += Number(r.get('amount') || 0)
      }
    }
    out.nov_sem_categoria = { qtd: qtd, total: Math.round(total * 100) / 100 }
  } catch (_) {}

  return e.json(200, out)
})
