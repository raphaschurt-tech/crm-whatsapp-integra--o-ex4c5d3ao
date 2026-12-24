// TEMPORARIO — medicao para o de-para de novembro (remover depois).
// GET /backend/v1/zz/diag-defpara
routerAdd(
  'GET',
  '/backend/v1/zz/diag-defpara',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false })
    }
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')

    const out = {}

    // 1) categorias do CRM
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    out.categorias = cats.map((c) => ({
      n: c.getString('name'),
      t: c.getString('type'),
      g: c.getString('dre_group'),
      a: c.getBool('is_active'),
    }))

    // 2) lancamentos sem categoria
    const cols = ['accounts_payable', 'accounts_receivable']
    out.sem_categoria = {}
    out.por_descricao = {}
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = $app.findRecordsByFilter(col, 'category = ""', 'due_date', 5000, 0)
      } catch (_) {
        try {
          recs = $app.findRecordsByFilter(col, 'category = null', 'due_date', 5000, 0)
        } catch (_) {}
      }
      let total = 0
      let nov = 0
      let novTotal = 0
      const mapa = {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const v = Number(r.get('amount') || 0)
        total += v
        const dd = String(r.getString('due_date') || '').slice(0, 7)
        if (dd === '2026-11') {
          nov++
          novTotal += v
        }
        const k =
          norm(r.getString('description')).slice(0, 40) +
          ' | ' +
          norm(r.getString('supplier_name') || r.getString('customer_name')).slice(0, 30)
        if (!mapa[k]) mapa[k] = { n: 0, v: 0, mes: {} }
        mapa[k].n++
        mapa[k].v += v
        mapa[k].mes[dd] = (mapa[k].mes[dd] || 0) + v
      }
      out.sem_categoria[col] = {
        registros: recs.length,
        total: Math.round(total * 100) / 100,
        nov_qtd: nov,
        nov_total: Math.round(novTotal * 100) / 100,
      }
      const lista = Object.keys(mapa).map((k) => ({
        k: k,
        n: mapa[k].n,
        v: Math.round(mapa[k].v * 100) / 100,
        mes: mapa[k].mes,
      }))
      lista.sort((a, b) => b.v - a.v)
      out.por_descricao[col] = lista.slice(0, 25)
    }

    // 3) Verisure / Emive
    out.verisure = []
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = $app.findRecordsByFilter(col, 'id != ""', '-due_date', 5000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const s = norm(r.getString('supplier_name') || r.getString('customer_name') || '')
        const d = norm(r.getString('description'))
        if (
          s.indexOf('verisure') >= 0 ||
          s.indexOf('emive') >= 0 ||
          d.indexOf('verisure') >= 0 ||
          d.indexOf('emive') >= 0
        ) {
          let catNome = ''
          try {
            catNome = r.getString('category')
              ? $app
                  .findRecordById('financial_categories', r.getString('category'))
                  .getString('name')
              : ''
          } catch (_) {}
          out.verisure.push({
            col: col,
            data: String(r.getString('due_date')).slice(0, 10),
            v: Number(r.get('amount') || 0),
            desc: r.getString('description').slice(0, 60),
            forn: r.getString('supplier_name').slice(0, 40),
            cat: catNome,
            st: r.getString('status'),
          })
        }
      }
    }

    // 4) 13o salario / Flavio
    out.flavio = []
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = $app.findRecordsByFilter(
          col,
          'description ~ "13" || description ~ "Flavio" || supplier_name ~ "Flavio"',
          'due_date',
          500,
          0,
        )
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        let catNome = ''
        try {
          catNome = r.getString('category')
            ? $app.findRecordById('financial_categories', r.getString('category')).getString('name')
            : ''
        } catch (_) {}
        out.flavio.push({
          col: col,
          venc: String(r.getString('due_date')).slice(0, 10),
          pago: String(r.getString('paid_at')).slice(0, 10),
          v: Number(r.get('amount') || 0),
          desc: r.getString('description').slice(0, 70),
          forn: r.getString('supplier_name').slice(0, 40),
          cat: catNome,
          st: r.getString('status'),
          nibo: r.getString('nibo_schedule_id'),
        })
      }
    }

    // 5) links existentes
    let links = []
    try {
      links = $app.findRecordsByFilter('nibo_links', "tipo = 'categoria'", 'nome_nibo', 500, 0)
    } catch (_) {}
    out.links_categoria = links.map((l) => ({
      nibo: l.getString('nome_nibo'),
      crm: l.getString('nome_crm'),
      crm_id: l.getString('crm_id'),
      nibo_id: l.getString('nibo_id'),
    }))

    console.log('[DIAG-DEFPARA] ' + JSON.stringify(out))
    return e.json(200, out)
  },
  $apis.requireAuth(),
)
