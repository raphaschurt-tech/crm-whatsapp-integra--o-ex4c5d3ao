// TEMPORARIO — le os valores de vale do cadastro e a colecao de feriados.
routerAdd('GET', '/backend/v1/zz/vale-dados', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // ---- 1) valores de vale no cadastro de cada pessoa
  out.pessoas = []
  try {
    const recs = $app.findRecordsByFilter('customers', 'id != ""', 'name', 20000, 0)
    for (let i = 0; i < recs.length; i++) {
      const c = recs[i]
      const dia = Number(c.get('vale_daily_rate') || 0)
      const fixo = Number(c.get('vale_fixed_amount') || 0)
      const ativo = c.get('vale_active')
      if (dia <= 0 && fixo <= 0) continue
      let exc = c.get('vale_exception_months')
      if (typeof exc === 'string') {
        try {
          exc = JSON.parse(exc)
        } catch (_) {}
      }
      out.pessoas.push({
        id: c.id,
        nome: c.getString('name'),
        valor_dia: dia,
        valor_fixo: fixo,
        ativo: ativo,
        inicio: c.get('vale_start_day'),
        fim: c.get('vale_end_day'),
        excecoes: exc,
        feriados_proprios: c.get('vale_holidays'),
      })
    }
  } catch (err) {
    out.pessoas_erro = String(err).slice(0, 160)
  }

  // ---- 2) colecao de feriados
  out.feriados = []
  try {
    const col = $app.findCollectionByNameOrId('holidays')
    out.campos_holidays = col.fields.map((f) => f.name)
  } catch (err) {
    out.holidays_erro = String(err).slice(0, 120)
  }
  try {
    const recs = $app.findRecordsByFilter('holidays', 'id != ""', 'date', 2000, 0)
    for (let i = 0; i < recs.length; i++) {
      const h = recs[i]
      out.feriados.push({
        data: String(h.getString('date') || '').slice(0, 10),
        nome: h.getString('name') || h.getString('description'),
        tipo: h.getString('type'),
        cidade: h.getString('city'),
        uf: h.getString('state') || h.getString('uf'),
        trabalha: h.get('is_working_day'),
      })
    }
  } catch (err) {
    out.feriados_erro = String(err).slice(0, 160)
  }

  out.total_feriados = out.feriados.length

  // ---- 3) o que o hook do vale usa para contar
  try {
    const col = $app.findCollectionByNameOrId('holidays')
    out.regras = {
      listRule: col.listRule,
    }
  } catch (_) {}

  return e.json(200, out)
})
