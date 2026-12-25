// TEMPORARIO — inspeciona a PED-0011 e, se estiver pronta, dispara o botao.
routerAdd('POST', '/backend/v1/zz/ped0011', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  let os = null
  try {
    os = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: 'PED-0011' })
  } catch (_) {}
  if (!os) {
    try {
      const l = $app.findRecordsByFilter('orders', 'id != ""', '-created', 4, 0)
      out.ultimas = l.map((x) => ({ code: x.getString('code'), cli: x.getString('client_name') }))
    } catch (_) {}
    return e.json(404, { ok: false, erro: 'PED-0011 nao encontrada', out: out })
  }

  out.os = {
    code: os.getString('code'),
    cliente: os.getString('client_name'),
    total: os.get('total'),
    comercial: os.getString('commercial_status'),
    doc_fiscal: os.getString('fiscal_document'),
    status_fiscal: os.getString('fiscal_status'),
    pagamento: os.getString('payment_method'),
  }

  const cid = os.getString('customer_id')
  out.customer_id = cid
  let docTomador = ''
  if (cid) {
    try {
      const cli = $app.findRecordById('customers', cid)
      docTomador = String(cli.getString('cnpj') || cli.getString('cpf') || '').replace(/\D/g, '')
      out.cliente = {
        name: cli.getString('name'),
        cpf: cli.getString('cpf'),
        cnpj: cli.getString('cnpj'),
        doc_len: docTomador.length,
        email: cli.getString('email'),
        cidade: cli.getString('address_city'),
        uf: cli.getString('address_state'),
      }
    } catch (err) {
      out.cliente_erro = String(err).slice(0, 120)
    }
  }

  // itens
  let servicos = 0
  let produtos = 0
  out.itens = []
  try {
    const itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
      o: os.id,
    })
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      const tipo = it.getString('item_type') || 'produto'
      if (tipo === 'servico') servicos++
      else produtos++
      const linha = {
        tipo: tipo,
        nome: it.getString('name'),
        qtd: Number(it.get('quantity_ordered') || 0),
        valor: Number(it.get('unit_price') || 0),
        service: it.getString('service'),
        cortesia: it.getBool('is_courtesy'),
      }
      if (linha.service) {
        try {
          const s = $app.findRecordById('services', linha.service)
          linha.servico = s.getString('name')
          linha.ctrib = s.getString('ctrib_nac')
          linha.nbs = s.getString('nbs_code')
        } catch (_) {}
      }
      out.itens.push(linha)
    }
  } catch (err) {
    out.itens_erro = String(err).slice(0, 120)
  }
  out.servicos = servicos
  out.produtos = produtos

  // so dispara se tiver servico e cliente com documento
  if (!servicos) {
    out.nao_testado = 'sem linha de servico'
    return e.json(200, out)
  }
  if (!docTomador) {
    out.nao_testado = 'cliente sem CPF/CNPJ'
    return e.json(200, out)
  }

  // ---- dispara o botao de faturar (o hook escuta o update da OS)
  out.antes = {
    doc: os.getString('fiscal_document'),
    st: os.getString('fiscal_status'),
    hook: os.getString('fiscal_hook_em'),
  }
  try {
    os.set('fiscal_document', 'nfse')
    os.set('fiscal_status', 'pendente_dados')
    os.set('fiscal_hook_em', '')
    $app.save(os)
    out.disparou = true
  } catch (err) {
    out.erro_save = String(err).slice(0, 160)
    return e.json(200, out)
  }

  // ---- resultado
  try {
    const dep = $app.findRecordById('orders', os.id)
    out.depois = {
      doc: dep.getString('fiscal_document'),
      st: dep.getString('fiscal_status'),
      missing: dep.getString('fiscal_missing').slice(0, 400),
      hook: dep.getString('fiscal_hook_em'),
      numero: dep.getString('fiscal_number'),
      serie: dep.getString('fiscal_series'),
    }
  } catch (_) {}

  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 10, 0)
    out.fila = []
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      out.fila.push({
        os: r.getString('order_code'),
        tipo: r.getString('document_type'),
        n: r.get('number'),
        s: r.getString('series'),
        st: r.getString('status'),
        payload_len: String(r.getString('payload') || '').length,
      })
    }
  } catch (_) {}

  return e.json(200, out)
})
