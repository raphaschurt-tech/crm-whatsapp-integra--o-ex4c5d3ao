// TEMPORARIO — DRE de novembro depois das mudancas. Remover depois.
routerAdd('GET', '/backend/v1/zz/dre-nov', (e) => {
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
    const porGrupo = {}
    const semGrupo = { v: 0, n: 0 }
    let transfFora = 0
    let dinheiro = 0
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
          transfFora += v
          continue
        }
        if (!c || !c.g) {
          semGrupo.v += v
          semGrupo.n++
          continue
        }
        const k = c.g + '|' + (st === 'pago' ? 'r' : 'p')
        porGrupo[k] = (porGrupo[k] || 0) + v
      }
    }
    return { porGrupo: porGrupo, semGrupo: semGrupo, transferencia: transfFora }
  }

  function linha(porGrupo, g, f) {
    return Math.round((porGrupo[g + '|' + f] || 0) * 100) / 100
  }

  function dreFormatado(mes) {
    const d = dreMes(mes)
    const pg = d.porGrupo
    const rb = linha(pg, 'receita_bruta', 'r')
    const ded = linha(pg, 'deducao', 'r')
    const custo = linha(pg, 'custo_variavel', 'r')
    const desp = linha(pg, 'despesa_operacional', 'r')
    const fin = linha(pg, 'despesa_financeira', 'r')
    const imp = linha(pg, 'imposto', 'r')
    const inv = linha(pg, 'investimento', 'r')
    const finc = linha(pg, 'financiamento', 'r')
    const rl = Math.round((rb - ded) * 100) / 100
    const lb = Math.round((rl - custo) * 100) / 100
    const ebitda = Math.round((lb - desp) * 100) / 100
    const ll = Math.round((ebitda - fin - imp) * 100) / 100
    return {
      mes: mes,
      receita_bruta: rb,
      deducoes: ded,
      receita_liquida: rl,
      custos: custo,
      lucro_bruto: lb,
      despesas_operacionais: desp,
      ebitda: ebitda,
      despesas_financeiras: fin,
      impostos: imp,
      lucro_liquido: ll,
      investimentos: inv,
      financiamento: finc,
      sem_grupo_valor: Math.round(d.semGrupo.v * 100) / 100,
      sem_grupo_qtd: d.semGrupo.n,
      transferencia_fora_dre: Math.round(d.transferencia * 100) / 100,
    }
  }

  return e.json(200, { novembro: dreFormatado('2026-11'), dezembro: dreFormatado('2026-12') })
})
