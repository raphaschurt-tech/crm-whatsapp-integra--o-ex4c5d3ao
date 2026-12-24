// TEMPORARIO — medicao do de-para de novembro. Remover depois.
// GET /backend/v1/zz/diag-defpara?k=<token>
routerAdd('GET', '/backend/v1/zz/diag-defpara', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

  const out = {}

  let cats = []
  try {
    cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
  } catch (_) {}
  const catNome = {}
  for (let i = 0; i < cats.length; i++) catNome[cats[i].id] = cats[i].getString('name')
  out.categorias = cats.map((c) => ({
    id: c.id,
    n: c.getString('name'),
    t: c.getString('type'),
    g: c.getString('dre_group'),
    pai: c.getString('parent') ? catNome[c.getString('parent')] || '?' : '',
    ativa: c.getBool('is_active'),
  }))

  const cols = ['accounts_payable', 'accounts_receivable']
  out.sem_categoria = {}
  out.top_sem_categoria = {}
  out.seguranca = []
  out.flavio = []
  out.transferencia = []

  for (let ci = 0; ci < cols.length; ci++) {
    const col = cols[ci]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}

    let semQtd = 0
    let semTotal = 0
    let novQtd = 0
    let novTotal = 0
    const mapa = {}

    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const catId = r.getString('category')
      const v = Number(r.get('amount') || 0)
      const mes = String(r.getString('due_date') || '').slice(0, 7)
      const desc = r.getString('description') || ''
      const forn = r.getString('supplier_name') || r.getString('customer_name') || ''
      const nd = norm(desc)
      const nf = norm(forn)

      if (!catId) {
        semQtd++
        semTotal += v
        if (mes === '2026-11') {
          novQtd++
          novTotal += v
        }
        const chave = nd.slice(0, 45) + ' || ' + nf.slice(0, 30)
        if (!mapa[chave]) mapa[chave] = { n: 0, v: 0, mes: {} }
        mapa[chave].n++
        mapa[chave].v += v
        mapa[chave].mes[mes] = (mapa[chave].mes[mes] || 0) + v
      }

      if (nd.indexOf('transferencia') >= 0 || nd.indexOf('transf entre') >= 0) {
        if (out.transferencia.length < 40) {
          out.transferencia.push({
            col: col,
            mes: mes,
            v: v,
            desc: desc.slice(0, 55),
            cat: catNome[catId] || '',
            st: r.getString('status'),
          })
        }
      }

      if (
        nf.indexOf('verisure') >= 0 ||
        nf.indexOf('emive') >= 0 ||
        nd.indexOf('verisure') >= 0 ||
        nd.indexOf('emive') >= 0
      ) {
        out.seguranca.push({
          col: col,
          venc: String(r.getString('due_date')).slice(0, 10),
          pag: String(r.getString('paid_at')).slice(0, 10),
          v: v,
          desc: desc.slice(0, 55),
          forn: forn.slice(0, 40),
          cat: catNome[catId] || '',
          st: r.getString('status'),
        })
      }

      if (
        nd.indexOf('flavio') >= 0 ||
        nf.indexOf('flavio') >= 0 ||
        nd.indexOf('13o') >= 0 ||
        nd.indexOf('13º') >= 0 ||
        nd.indexOf('decimo') >= 0
      ) {
        out.flavio.push({
          col: col,
          venc: String(r.getString('due_date')).slice(0, 10),
          pag: String(r.getString('paid_at')).slice(0, 10),
          v: v,
          desc: desc.slice(0, 60),
          forn: forn.slice(0, 35),
          cat: catNome[catId] || '',
          st: r.getString('status'),
          nibo: r.getString('nibo_schedule_id') ? 'sim' : '',
        })
      }
    }

    out.sem_categoria[col] = {
      qtd: semQtd,
      total: Math.round(semTotal * 100) / 100,
      nov_qtd: novQtd,
      nov_total: Math.round(novTotal * 100) / 100,
    }
    const lista = Object.keys(mapa).map((k) => ({
      k: k,
      n: mapa[k].n,
      v: Math.round(mapa[k].v * 100) / 100,
      mes: mapa[k].mes,
    }))
    lista.sort((a, b) => b.v - a.v)
    out.top_sem_categoria[col] = lista.slice(0, 18)
  }

  out.links_categoria = []
  try {
    const links = $app.findRecordsByFilter('nibo_links', 'id != ""', 'nome_nibo', 2000, 0)
    for (let i = 0; i < links.length; i++) {
      const l = links[i]
      if (l.getString('tipo') !== 'categoria') continue
      const nn = l.getString('nome_nibo')
      out.links_categoria.push({
        nibo: nn,
        crm: l.getString('nome_crm'),
        esp: nn !== String(nn).trim() ? 'SIM' : '',
      })
    }
  } catch (_) {}

  return e.json(200, out)
})
