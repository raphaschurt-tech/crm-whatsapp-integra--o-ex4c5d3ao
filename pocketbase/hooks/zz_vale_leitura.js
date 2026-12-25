// TEMPORARIO — le SO os valores de vale do cadastro (leitura pura, nao altera nada)
routerAdd('GET', '/backend/v1/zz/vale-leitura', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { pessoas: [], feriados: {}, hoje: new Date().toISOString().slice(0, 10) }

  try {
    const recs = $app.findRecordsByFilter('customers', 'vale_active = true', 'name', 500, 0)
    for (let i = 0; i < recs.length; i++) {
      const c = recs[i]
      out.pessoas.push({
        id: c.id,
        nome: c.getString('name'),
        valor_dia: c.getFloat('vale_daily_rate') || 0,
        valor_fixo: c.getFloat('vale_fixed_amount') || 0,
        inicio: c.getInt('vale_start_day') || 1,
        fim: c.getInt('vale_end_day') || 0,
        excecoes: String(c.getString('vale_exception_months') || ''),
        feriados_proprios: String(c.getString('vale_holidays') || ''),
      })
    }
  } catch (err) {
    out.pessoas_erro = String(err).slice(0, 200)
  }

  // feriados: conta por ano e lista os de 2026/2027/2028
  try {
    const recs = $app.findRecordsByFilter('holidays', 'id != ""', 'date', 3000, 0)
    let abatem = 0
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const d = String(r.getString('date') || '').slice(0, 10)
      if (!d) continue
      const ano = d.slice(0, 4)
      if (!out.feriados[ano]) out.feriados[ano] = { total: 0, abatem: 0, nao_abatem: [] }
      out.feriados[ano].total++
      if (!r.getBool('is_working_day')) {
        out.feriados[ano].abatem++
        abatem++
      } else {
        out.feriados[ano].nao_abatem.push(d + ' ' + r.getString('name'))
      }
    }
    out.total_feriados = recs.length
    out.total_abatem = abatem
  } catch (err) {
    out.feriados_erro = String(err).slice(0, 200)
  }

  return e.json(200, out)
})
