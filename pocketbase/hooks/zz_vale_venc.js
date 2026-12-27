// TEMPORARIO — leitura pura: como estao os lancamentos de vale e o modelo
routerAdd('GET', '/backend/v1/zz/vale-venc', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { modelo: [], lancamentos: [] }

  try {
    const ms = $app.findRecordsByFilter(
      'financial_recurring_templates',
      "description ~ 'vale'",
      'description',
      50,
      0,
    )
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]
      out.modelo.push({
        descricao: m.getString('description'),
        due_day: m.getInt('due_day'),
        start_day: m.getInt('start_day'),
        end_day: m.getInt('end_day'),
        business_days_only: m.getBool('business_days_only'),
        value_type: m.getString('value_type'),
        daily_rate: m.getFloat('daily_rate'),
        fixed_amount: m.getFloat('fixed_amount'),
      })
    }
  } catch (err) {
    out.modelo_erro = String(err).slice(0, 200)
  }

  try {
    const ls = $app.findRecordsByFilter(
      'accounts_payable',
      "origin = 'recorrente'",
      '-due_date',
      100,
      0,
    )
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i]
      const d = String(l.getString('description') || '')
      if (d.toLowerCase().indexOf('vale') === -1) continue
      out.lancamentos.push({
        descricao: d,
        valor: l.getFloat('amount'),
        vencimento: String(l.getString('due_date') || '').slice(0, 10),
        competencia: l.getString('recurring_competence'),
        status: l.getString('status'),
        pago_em: String(l.getString('paid_at') || '').slice(0, 10),
      })
    }
  } catch (err) {
    out.lanc_erro = String(err).slice(0, 200)
  }

  return e.json(200, out)
})
