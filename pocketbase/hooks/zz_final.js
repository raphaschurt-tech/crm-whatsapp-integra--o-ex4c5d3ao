// TEMPORARIO — conferencia final. Remover depois.
routerAdd('GET', '/backend/v1/zz/final', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

  const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
  const cat = {}
  for (let i = 0; i < cats.length; i++) {
    cat[cats[i].id] = {
      n: cats[i].getString('name'),
      g: cats[i].getString('dre_group'),
      t: cats[i].getBool('is_transferencia'),
    }
  }

  function dreMes(mes) {
    const pg = {}
    let semV = 0
    let semN = 0
    let transf = 0
    const cols = ['accounts_payable', 'accounts_receivable']
    for (let ci = 0; ci < cols.length; ci++) {
      let recs = []
      try {
        recs = $app.findRecordsByFilter(cols[ci], 'id != ""', 'due_date', 20000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('due_date') || '').slice(0, 7) !== mes) continue
        const st = r.getString('status')
        if (st !== 'pago' && st !== 'pendente') continue
        const v = Number(r.get('amount') || 0)
        const c = cat[r.getString('category')] || null
        if (c && c.t) {
          transf += v
          continue
        }
        if (!c || !c.g) {
          semV += v
          semN++
          continue
        }
        pg[c.g] = (pg[c.g] || 0) + v
      }
    }
    const rb = Math.round((pg['receita_bruta'] || 0) * 100) / 100
    const ded = Math.round((pg['deducao'] || 0) * 100) / 100
    const cus = Math.round((pg['custo_variavel'] || 0) * 100) / 100
    const dop = Math.round((pg['despesa_operacional'] || 0) * 100) / 100
    const dfi = Math.round((pg['despesa_financeira'] || 0) * 100) / 100
    const imp = Math.round((pg['imposto'] || 0) * 100) / 100
    const rl = Math.round((rb - ded) * 100) / 100
    const ll = Math.round((rl - cus - dop - dfi - imp) * 100) / 100
    return {
      mes: mes,
      receita_bruta: rb,
      deducoes: ded,
      custos: cus,
      despesas_operacionais: dop,
      despesas_financeiras: dfi,
      lucro_liquido: ll,
      sem_grupo_valor: Math.round(semV * 100) / 100,
      sem_grupo_qtd: semN,
      transferencia_fora_dre: Math.round(transf * 100) / 100,
    }
  }

  // sem categoria por mes com amostra
  const amostra = {}
  const cols = ['accounts_payable', 'accounts_receivable']
  for (let ci = 0; ci < cols.length; ci++) {
    let recs = []
    try {
      recs = $app.findRecordsByFilter(cols[ci], 'id != ""', 'due_date', 20000, 0)
    } catch (_) {}
    const lista = []
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (r.getString('category')) continue
      lista.push({
        mes: String(r.getString('due_date') || '').slice(0, 7),
        v: Number(r.get('amount') || 0),
        d: r.getString('description').slice(0, 45),
        f: (r.getString('supplier_name') || r.getString('customer_name') || '').slice(0, 25),
      })
    }
    lista.sort((a, b) => b.v - a.v)
    amostra[cols[ci]] = { qtd: lista.length, top: lista.slice(0, 8) }
  }

  return e.json(200, {
    novembro: dreMes('2026-11'),
    dezembro: dreMes('2026-12'),
    sem_categoria: amostra,
  })
})
