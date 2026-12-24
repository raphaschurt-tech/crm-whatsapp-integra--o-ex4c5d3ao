// 0267 — MEDICAO (somente leitura) do de-para de novembro.
//
// Nao altera dado nenhum: le e grava o resultado no log do backend.
// Serve para decidir as 3 mudancas pedidas pelo Raphael em 24/12:
//   1) categoria de transferencia entre contas
//   2) nomes duplicados de categoria do Nibo (espaco no fim)
//   3) Verisure / Emive como Seguros
migrate(
  (app) => {
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')

    const out = {}

    // ---- 1) categorias do CRM
    let cats = []
    try {
      cats = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    } catch (_) {}
    out.total_categorias = cats.length
    out.categorias = cats.map((c) => {
      const paiId = c.getString('parent')
      let pai = ''
      if (paiId) {
        try {
          pai = app.findRecordById('financial_categories', paiId).getString('name')
        } catch (_) {}
      }
      return {
        id: c.id,
        n: c.getString('name'),
        t: c.getString('type'),
        g: c.getString('dre_group'),
        pai: pai,
        ativa: c.getBool('is_active'),
      }
    })

    // ---- 2) lancamentos sem categoria
    const cols = ['accounts_payable', 'accounts_receivable']
    out.sem_categoria = {}
    out.top_sem_categoria = {}
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = app.findRecordsByFilter(col, 'id != ""', 'due_date', 20000, 0)
      } catch (_) {}
      let semQtd = 0
      let semTotal = 0
      let novQtd = 0
      let novTotal = 0
      const mapa = {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (r.getString('category')) continue
        const v = Number(r.get('amount') || 0)
        semQtd++
        semTotal += v
        const mes = String(r.getString('due_date') || '').slice(0, 7)
        if (mes === '2026-11') {
          novQtd++
          novTotal += v
        }
        const chave =
          norm(r.getString('description')).slice(0, 45) +
          ' || ' +
          norm(r.getString('supplier_name') || r.getString('customer_name')).slice(0, 30)
        if (!mapa[chave]) mapa[chave] = { n: 0, v: 0, mes: {} }
        mapa[chave].n++
        mapa[chave].v += v
        mapa[chave].mes[mes] = (mapa[chave].mes[mes] || 0) + v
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
      out.top_sem_categoria[col] = lista.slice(0, 20)
    }

    // ---- 3) Verisure / Emive (seguranca) e onde estao hoje
    out.seguranca = []
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = app.findRecordsByFilter(col, 'id != ""', '-due_date', 20000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const forn = norm(r.getString('supplier_name') || r.getString('customer_name') || '')
        const desc = norm(r.getString('description'))
        const alvo =
          forn.indexOf('verisure') >= 0 ||
          forn.indexOf('emive') >= 0 ||
          desc.indexOf('verisure') >= 0 ||
          desc.indexOf('emive') >= 0
        if (!alvo) continue
        let catNome = ''
        const catId = r.getString('category')
        if (catId) {
          try {
            catNome = app.findRecordById('financial_categories', catId).getString('name')
          } catch (_) {}
        }
        out.seguranca.push({
          col: col,
          venc: String(r.getString('due_date')).slice(0, 10),
          pag: String(r.getString('paid_at')).slice(0, 10),
          v: Number(r.get('amount') || 0),
          desc: r.getString('description').slice(0, 60),
          forn: r.getString('supplier_name').slice(0, 40),
          cat: catNome,
          st: r.getString('status'),
        })
      }
    }

    // ---- 4) 13o salario / Flavio
    out.flavio = []
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      let recs = []
      try {
        recs = app.findRecordsByFilter(col, 'id != ""', '-due_date', 20000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const desc = r.getString('description')
        const forn = r.getString('supplier_name') || r.getString('customer_name')
        const alvo = norm(desc + ' ' + forn)
        if (alvo.indexOf('13') < 0 && alvo.indexOf('flavio') < 0 && alvo.indexOf('decimo') < 0)
          continue
        let catNome = ''
        const catId = r.getString('category')
        if (catId) {
          try {
            catNome = app.findRecordById('financial_categories', catId).getString('name')
          } catch (_) {}
        }
        out.flavio.push({
          col: col,
          venc: String(r.getString('due_date')).slice(0, 10),
          pag: String(r.getString('paid_at')).slice(0, 10),
          v: Number(r.get('amount') || 0),
          desc: desc.slice(0, 70),
          forn: String(forn).slice(0, 40),
          cat: catNome,
          st: r.getString('status'),
          nibo: r.getString('nibo_schedule_id'),
        })
      }
    }

    // ---- 5) de-para atual (categorias) e nomes do Nibo com espaco no fim
    out.links_categoria = []
    try {
      const links = app.findRecordsByFilter('nibo_links', 'id != ""', 'nome_nibo', 2000, 0)
      for (let i = 0; i < links.length; i++) {
        const l = links[i]
        if (l.getString('tipo') !== 'categoria') continue
        out.links_categoria.push({
          nibo: l.getString('nome_nibo'),
          crm: l.getString('nome_crm'),
          nibo_id: l.getString('nibo_id'),
          crm_id: l.getString('crm_id'),
          espaco_fim: l.getString('nome_nibo') !== String(l.getString('nome_nibo')).trim(),
        })
      }
    } catch (_) {}

    const txt = JSON.stringify(out)
    app.logger().info('[DIAG-DEFPARA] ' + txt)
    console.log('[DIAG-DEFPARA] ' + txt)
  },
  (app) => {
    console.log('[DIAG-DEFPARA] rollback nao faz nada (medicao)')
  },
)
