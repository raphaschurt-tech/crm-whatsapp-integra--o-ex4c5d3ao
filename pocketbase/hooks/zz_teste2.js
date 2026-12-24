// TEMPORARIO — testa o botao de faturar UMA vez, com a trava antilaco ativa.
routerAdd('POST', '/backend/v1/zz/teste2', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  // OS com cliente documentado
  const ordens = $app.findRecordsByFilter('orders', 'id != ""', '-created', 30, 0)
  let alvo = null
  for (let i = 0; i < ordens.length; i++) {
    const o = ordens[i]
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
    break
  }
  if (!alvo) return e.json(200, { erro: 'sem OS com cliente documentado' })

  out.os = alvo.getString('code')
  out.antes = {
    doc: alvo.getString('fiscal_document'),
    st: alvo.getString('fiscal_status'),
    hook: alvo.getString('fiscal_hook_em'),
  }

  // uma unica marcação, simulando o orders_faturar
  try {
    alvo.set('fiscal_document', 'nfse')
    alvo.set('fiscal_status', 'pendente_dados')
    alvo.set('fiscal_hook_em', '')
    $app.save(alvo)
  } catch (err) {
    return e.json(200, { erro: 'save: ' + String(err).slice(0, 150), antes: out.antes })
  }

  let dep = null
  try {
    dep = $app.findRecordById('orders', alvo.id)
  } catch (_) {}
  if (dep) {
    out.depois = {
      doc: dep.getString('fiscal_document'),
      st: dep.getString('fiscal_status'),
      missing: dep.getString('fiscal_missing').slice(0, 300),
      hook: dep.getString('fiscal_hook_em'),
    }
  }

  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 10, 0)
    out.fila = fila.map((r) => ({
      os: r.getString('order_code'),
      tipo: r.getString('document_type'),
      n: r.get('number'),
      s: r.getString('series'),
      st: r.getString('status'),
    }))
  } catch (_) {}

  return e.json(200, out)
})
