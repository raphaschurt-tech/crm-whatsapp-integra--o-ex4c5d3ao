// TEMPORARIO — testa o hook do botao de faturar numa OS real (sem emitir).
routerAdd('POST', '/backend/v1/zz/teste-faturar', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { passos: [] }

  // escolhe a OS com cliente que tem documento e item de produto
  const ordens = $app.findRecordsByFilter('orders', 'id != ""', '-created', 50, 0)
  let alvo = null
  for (let i = 0; i < ordens.length; i++) {
    const o = ordens[i]
    const st = o.getString('fiscal_status')
    if (st === 'processando' || st === 'autorizado') continue
    const cid = o.getString('customer_id')
    if (!cid) continue
    let cli = null
    try {
      cli = $app.findRecordById('customers', cid)
    } catch (_) {
      continue
    }
    const doc = String(cli.getString('cnpj') || cli.getString('cpf') || '').replace(/\D/g, '')
    if (!doc) continue
    alvo = o
    out.cliente = cli.getString('name')
    out.doc_ok = doc.length >= 11
    break
  }

  if (!alvo) {
    out.erro = 'nenhuma OS com cliente documentado encontrada'
    return e.json(200, out)
  }

  out.os = alvo.getString('code')
  out.fiscal_document_antes = alvo.getString('fiscal_document')
  out.fiscal_status_antes = alvo.getString('fiscal_status')

  // conta itens
  const itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
    o: alvo.id,
  })
  out.itens = itens.length
  let prod = 0
  let serv = 0
  for (let i = 0; i < itens.length; i++) {
    if (String(itens[i].getString('item_type') || 'produto') === 'servico') serv++
    else prod++
  }
  out.itens_produto = prod
  out.itens_servico = serv

  // simula o que o orders_faturar grava e dispara o hook
  try {
    alvo.set('fiscal_document', 'nfse')
    alvo.set('fiscal_status', 'pendente_dados')
    $app.save(alvo)
    out.passos.push('OS marcada como nfse/pendente_dados')
  } catch (err) {
    out.erro = 'erro ao marcar: ' + String(err).slice(0, 150)
    return e.json(200, out)
  }

  // le o resultado
  let dep = null
  try {
    dep = $app.findRecordById('orders', alvo.id)
  } catch (_) {}
  if (dep) {
    out.fiscal_status_depois = dep.getString('fiscal_status')
    out.fiscal_missing = dep.getString('fiscal_missing')
    out.fiscal_number = dep.getString('fiscal_number')
    out.fiscal_series = dep.getString('fiscal_series')
  }

  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 20, 0)
    out.fila = fila.map((r) => ({
      os: r.getString('order_code'),
      tipo: r.getString('document_type'),
      n: r.get('number'),
      s: r.getString('series'),
      st: r.getString('status'),
    }))
  } catch (_) {
    out.fila = []
  }

  return e.json(200, out)
})
