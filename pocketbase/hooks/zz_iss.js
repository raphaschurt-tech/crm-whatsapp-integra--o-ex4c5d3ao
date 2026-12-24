// TEMPORARIO — procura ISS em notas emitidas, guias e contas a pagar.
routerAdd('GET', '/backend/v1/zz/iss', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // 1) quantas NFS-e foram emitidas de fato
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 200, 0)
    out.fila_total = fila.length
    const aut = fila.filter((r) => r.getString('status') === 'autorizada')
    out.fila_autorizadas = aut.length
    out.fila_status = {}
    for (let i = 0; i < fila.length; i++) {
      const s = fila[i].getString('status')
      out.fila_status[s] = (out.fila_status[s] || 0) + 1
    }
  } catch (err) {
    out.fila_erro = String(err).slice(0, 120)
  }

  // 2) ISS no cadastro de servicos
  try {
    const servs = $app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
    let comIss = 0
    let zerados = 0
    for (let i = 0; i < servs.length; i++) {
      const v = Number(servs[i].get('iss_percent') || 0)
      if (v > 0) comIss++
      else zerados++
    }
    out.servicos = { total: servs.length, com_iss: comIss, iss_zero: zerados }
  } catch (_) {}

  // 3) procurar ISS / DARE / guia nas contas a pagar
  const termos = ['iss', 'dare', 'guia', 'tribut', 'imposto', 'simples', 'das']
  const achados = []
  try {
    const recs = $app.findRecordsByFilter('accounts_payable', 'id != ""', '-due_date', 3000, 0)
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      const texto = (
        String(r.getString('description') || '') +
        ' ' +
        String(r.getString('supplier_name') || '') +
        ' ' +
        String(r.getString('notes') || '')
      ).toLowerCase()
      for (let t = 0; t < termos.length; t++) {
        if (texto.indexOf(termos[t]) >= 0) {
          achados.push({
            termo: termos[t],
            desc: String(r.getString('description') || '').slice(0, 60),
            forn: String(r.getString('supplier_name') || '').slice(0, 40),
            v: Number(r.get('amount') || 0),
            venc: String(r.getString('due_date') || '').slice(0, 10),
            pago: String(r.getString('paid_at') || '').slice(0, 10),
          })
          break
        }
      }
    }
  } catch (err) {
    out.payable_erro = String(err).slice(0, 120)
  }
  // agrupa por termo para nao devolver 3000 linhas
  out.achados_total = achados.length
  const porTermo = {}
  for (let i = 0; i < achados.length; i++) {
    const t = achados[i].termo
    if (!porTermo[t]) porTermo[t] = { qtd: 0, total: 0, exemplos: [] }
    porTermo[t].qtd++
    porTermo[t].total += achados[i].v
    if (porTermo[t].exemplos.length < 3) porTermo[t].exemplos.push(achados[i])
  }
  out.por_termo = porTermo

  // 4) primeiros lancamentos de ISS/DARE
  const iss = []
  for (let i = 0; i < achados.length; i++) {
    if (achados[i].termo === 'iss' || achados[i].termo === 'dare') {
      if (iss.length < 8) iss.push(achados[i])
    }
  }
  out.iss_exemplos = iss

  return e.json(200, out)
})
