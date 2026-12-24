// TEMPORARIO — conferencia final (realizado x previsto SEPARADOS). Remover depois.
routerAdd('GET', '/backend/v1/zz/final2', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }

  const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
  const cat = {}
  for (let i = 0; i < cats.length; i++) {
    cat[cats[i].id] = {
      g: cats[i].getString('dre_group'),
      t: cats[i].getBool('is_transferencia'),
    }
  }

  function dreMes(mes) {
    // realizado = status pago; previsto = status pendente. NUNCA somados.
    const r = {}
    const p = {}
    let semR = 0
    let semP = 0
    let semN = 0
    let transfR = 0
    const cols = ['accounts_payable', 'accounts_receivable']
    for (let ci = 0; ci < cols.length; ci++) {
      let recs = []
      try {
        recs = $app.findRecordsByFilter(cols[ci], 'id != ""', 'due_date', 20000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const rec = recs[i]
        if (String(rec.getString('due_date') || '').slice(0, 7) !== mes) continue
        const st = rec.getString('status')
        if (st !== 'pago' && st !== 'pendente') continue
        const v = Number(rec.get('amount') || 0)
        const c = cat[rec.getString('category')] || null
        if (c && c.t) {
          if (st === 'pago') transfR += v
          continue
        }
        if (!c || !c.g) {
          if (st === 'pago') semR += v
          else semP += v
          semN++
          continue
        }
        const alvo = st === 'pago' ? r : p
        alvo[c.g] = (alvo[c.g] || 0) + v
      }
    }
    const z = (o, k) => Math.round((o[k] || 0) * 100) / 100
    const rb = z(r, 'receita_bruta')
    const ded = z(r, 'deducao')
    const cus = z(r, 'custo_variavel')
    const dop = z(r, 'despesa_operacional')
    const dfi = z(r, 'despesa_financeira')
    const imp = z(r, 'imposto')
    const rl = Math.round((rb - ded) * 100) / 100
    const ll = Math.round((rl - cus - dop - dfi - imp) * 100) / 100
    return {
      mes: mes,
      REALIZADO: {
        receita_bruta: rb,
        deducoes: ded,
        receita_liquida: rl,
        custos: cus,
        despesas_operacionais: dop,
        despesas_financeiras: dfi,
        impostos: imp,
        lucro_liquido: ll,
      },
      PREVISTO: {
        receita_bruta: z(p, 'receita_bruta'),
        custos: z(p, 'custo_variavel'),
        despesas_operacionais: z(p, 'despesa_operacional'),
        despesas_financeiras: z(p, 'despesa_financeira'),
      },
      sem_grupo_realizado: Math.round(semR * 100) / 100,
      sem_grupo_previsto: Math.round(semP * 100) / 100,
      sem_grupo_itens: semN,
      transferencia_realizado_fora: Math.round(transfR * 100) / 100,
    }
  }

  return e.json(200, { novembro: dreMes('2026-11') })
})
