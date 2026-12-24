// TEMPORARIO — inspeciona a OS do Pietro (PED-0010) para o teste da NFS-e.
routerAdd('GET', '/backend/v1/zz/ped0010', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  let os = null
  try {
    os = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: 'PED-0010' })
  } catch (_) {}
  if (!os) {
    // tenta achar a mais recente
    try {
      const l = $app.findRecordsByFilter('orders', 'id != ""', '-created', 3, 0)
      out.ultimas = l.map((x) => x.getString('code'))
    } catch (_) {}
    return e.json(404, { ok: false, erro: 'PED-0010 nao encontrada', out: out })
  }

  out.os = {
    code: os.getString('code'),
    client_name: os.getString('client_name'),
    customer_id: os.getString('customer_id'),
    total: os.get('total'),
    commercial_status: os.getString('commercial_status'),
    fiscal_document: os.getString('fiscal_document'),
    fiscal_status: os.getString('fiscal_status'),
    fiscal_missing: os.getString('fiscal_missing').slice(0, 300),
    payment_method: os.getString('payment_method'),
  }

  // cliente
  const cid = os.getString('customer_id')
  if (cid) {
    try {
      const cli = $app.findRecordById('customers', cid)
      out.cliente = {
        name: cli.getString('name'),
        cpf: cli.getString('cpf'),
        cnpj: cli.getString('cnpj'),
        doc_len: String(cli.getString('cnpj') || cli.getString('cpf') || '').replace(/\D/g, '')
          .length,
        email: cli.getString('email'),
        end_cidade: cli.getString('address_city'),
        end_uf: cli.getString('address_state'),
        cep: cli.getString('address_zip'),
      }
    } catch (err) {
      out.cliente_erro = String(err).slice(0, 120)
    }
  }

  // itens
  try {
    const itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 500, 0, {
      o: os.id,
    })
    out.itens = []
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      const item = {
        item_type: it.getString('item_type') || 'produto',
        name: it.getString('name'),
        service: it.getString('service'),
        qtd: Number(it.get('quantity_ordered') || 0),
        unit_price: Number(it.get('unit_price') || 0),
        is_courtesy: it.getBool('is_courtesy'),
        descricao_servico: it.getString('service_description'),
      }
      if (item.service) {
        try {
          const s = $app.findRecordById('services', item.service)
          item.servico_nome = s.getString('name')
          item.servico_ctrib = s.getString('ctrib_nac')
          item.servico_nbs = s.getString('nbs_code')
          item.servico_iss = Number(s.get('iss_percent') || 0)
        } catch (_) {}
      }
      out.itens.push(item)
    }
  } catch (err) {
    out.itens_erro = String(err).slice(0, 120)
  }

  // settings fiscais
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    out.settings = {
      crt: st.getString('company_crt'),
      ctrib: st.getString('fiscal_ctrib_nac'),
      nbs: st.getString('fiscal_nbs'),
      cst: st.getString('fiscal_cst'),
      cclass: st.getString('fiscal_cclass_trib'),
      cindop: st.getString('fiscal_cind_op'),
      ambiente: st.getString('fiscal_environment'),
      live: st.get('fiscal_live_enabled'),
      serie_teste: st.get('fiscal_serie_teste'),
      nfse_serie: st.getString('fiscal_nfse_serie'),
      next_nfse: st.get('fiscal_next_nfse'),
      im: st.getString('inscricao_municipal'),
      municipio: st.getString('municipio_codigo'),
      cnpj: st.getString('company_cnpj'),
    }
  } catch (_) {}

  return e.json(200, out)
})
