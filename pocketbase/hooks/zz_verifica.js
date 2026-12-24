// TEMPORARIO — verificacao final da 0268/0269. Remover depois.
routerAdd('GET', '/backend/v1/zz/verifica', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

  // categorias de transferencia
  out.transf = []
  // trava
  out.trava = { travados: 0, destravados_com_external: 0, total: 0 }
  // nibo_links com espaco
  out.nibo_espaco = []
  // verisure/emive
  out.seguranca = []
  // 13o sem data
  out.decimo_sem_data = []

  const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
  const nomeCat = {}
  for (let i = 0; i < cats.length; i++) {
    const c = cats[i]
    nomeCat[c.id] = c.getString('name')
    if (norm(c.getString('name')).indexOf('transferencia entre contas') >= 0) {
      out.transf.push({
        n: c.getString('name'),
        t: c.getString('type'),
        g: c.getString('dre_group') || 'SEM GRUPO',
        is_transf: c.getBool('is_transferencia'),
        ativa: c.getBool('is_active'),
      })
    }
  }

  try {
    let off = 0
    for (let k = 0; k < 400; k++) {
      const lote = $app.findRecordsByFilter('products', 'id != ""', 'sku', 500, off)
      if (!lote || lote.length === 0) break
      for (let i = 0; i < lote.length; i++) {
        const p = lote[i]
        out.trava.total++
        const ext = String(p.getString('external_id') || '').trim()
        const tr = p.getBool('sync_locked') === true
        if (tr) out.trava.travados++
        if (ext && !tr) out.trava.destravados_com_external++
      }
      off += 500
    }
  } catch (_) {}

  try {
    const links = $app.findRecordsByFilter('nibo_links', 'id != ""', 'nome_nibo', 3000, 0)
    let comEspaco = 0
    for (let i = 0; i < links.length; i++) {
      const nn = links[i].getString('nome_nibo')
      if (nn !== String(nn).trim()) comEspaco++
    }
    out.nibo_links_total = links.length
    out.nibo_links_com_espaco = comEspaco
  } catch (_) {}

  try {
    const pay = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 5000, 0)
    for (let i = 0; i < pay.length; i++) {
      const r = pay[i]
      const f = norm(r.getString('supplier_name') || '')
      if (f.indexOf('verisure') >= 0 || f.indexOf('emive') >= 0) {
        out.seguranca.push({
          forn: r.getString('supplier_name').slice(0, 28),
          cat: nomeCat[r.getString('category')] || 'SEM CATEGORIA',
          v: Number(r.get('amount') || 0),
          st: r.getString('status'),
        })
      }
      if (
        norm(nomeCat[r.getString('category')] || '') === norm('13º Salário') &&
        r.getString('status') === 'pago' &&
        !String(r.getString('paid_at') || '').trim()
      ) {
        out.decimo_sem_data.push({
          forn: r.getString('supplier_name').slice(0, 25),
          v: Number(r.get('amount') || 0),
        })
      }
    }
  } catch (_) {}

  // sem categoria agora
  out.sem_categoria = {}
  const cols = ['accounts_payable', 'accounts_receivable']
  for (let ci = 0; ci < cols.length; ci++) {
    let recs = []
    try {
      recs = $app.findRecordsByFilter(cols[ci], 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    let qtd = 0
    let total = 0
    let novQtd = 0
    let novTotal = 0
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (r.getString('category')) continue
      const v = Number(r.get('amount') || 0)
      qtd++
      total += v
      if (String(r.getString('due_date') || '').slice(0, 7) === '2026-11') {
        novQtd++
        novTotal += v
      }
    }
    out.sem_categoria[cols[ci]] = {
      qtd: qtd,
      total: Math.round(total * 100) / 100,
      nov_qtd: novQtd,
      nov_total: Math.round(novTotal * 100) / 100,
    }
  }

  return e.json(200, out)
})
