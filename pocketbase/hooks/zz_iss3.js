// TEMPORARIO — ISS detalhado + procura CPF do Pietro + sinais de receita de servico.
routerAdd('GET', '/backend/v1/zz/iss3', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // 1) todas as entradas da categoria ISS, com valor e competencia
  out.categoria_iss = []
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    const idsIss = []
    for (let i = 0; i < cats.length; i++) {
      const n = cats[i].getString('name').toUpperCase()
      if (n === 'ISS' || n.indexOf('ISS ') === 0 || n.indexOf('ISS(') === 0) idsIss.push(cats[i].id)
    }
    out.cats_iss = idsIss.length
    const recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 4000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      if (idsIss.indexOf(r.getString('category')) < 0) continue
      out.categoria_iss.push({
        desc: r.getString('description').slice(0, 60),
        forn: r.getString('supplier_name').slice(0, 40),
        v: Number(r.get('amount') || 0),
        venc: String(r.getString('due_date') || '').slice(0, 10),
        pago: String(r.getString('paid_at') || '').slice(0, 10),
      })
    }
  } catch (err) {
    out.cat_erro = String(err).slice(0, 140)
  }

  // 2) Pietro: procura duplicados com documento
  out.pietro = []
  try {
    const cli = $app.findRecordsByFilter('customers', 'name ~ {:n}', 'name', 50, 0, { n: 'Pietro' })
    for (let i = 0; i < cli.length; i++) {
      const c = cli[i]
      out.pietro.push({
        id: c.id,
        name: c.getString('name'),
        cpf: c.getString('cpf'),
        cnpj: c.getString('cnpj'),
        legal_name: c.getString('legal_name'),
        deleted: c.getBool('deleted'),
      })
    }
  } catch (err) {
    out.pietro_erro = String(err).slice(0, 140)
  }

  // 3) quantos clientes tem doc preenchido (para saber a qualidade da base)
  try {
    const todos = $app.findRecordsByFilter('customers', 'deleted != true', 'name', 20000, 0)
    let comDoc = 0
    let semDoc = 0
    for (let i = 0; i < todos.length; i++) {
      const d = String(todos[i].getString('cnpj') || todos[i].getString('cpf') || '').replace(
        /\D/g,
        '',
      )
      if (d.length >= 11) comDoc++
      else semDoc++
    }
    out.clientes = { total: todos.length, com_doc: comDoc, sem_doc: semDoc }
  } catch (_) {}

  // 4) a guia do Simples de dezembro: pega descricao completa
  out.simples = []
  try {
    const recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 4000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const d = String(r.getString('description') || '').toUpperCase()
      if (d.indexOf('SIMPLES') < 0 && d.indexOf('DAS') < 0) continue
      if (out.simples.length >= 12) break
      out.simples.push({
        desc: r.getString('description').slice(0, 70),
        v: Number(r.get('amount') || 0),
        venc: String(r.getString('due_date') || '').slice(0, 10),
        pago: String(r.getString('paid_at') || '').slice(0, 10),
        obs: r.getString('notes').slice(0, 100),
      })
    }
  } catch (_) {}

  return e.json(200, out)
})
