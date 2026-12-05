// Rota: GET/POST /backend/v1/orders/fiscal-prontidao
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Pode deixar pronto só faltando um NCM, não pode? E nota de serviço não pode
//    já deixar pronto também, que aí não necessita do NCM da nota de serviço?"
//
// Ele está certo, e a diferença é esta:
//
//   • NF-e (produto)  -> exige NCM em TODO item. Sem NCM em algum item, não sai.
//   • NFS-e (serviço) -> NÃO usa NCM. Usa o código de tributação nacional (item da
//     LC 116), o NBS e os dados do prestador (IM, município, regime). Serviço não
//     tem NCM, então o bloqueio da NF-e não alcança a NFS-e.
//
// Esta rota responde, item a item, o que falta para emitir — para a tela mostrar
// "falta isto" em vez de esconder o botão sem explicação. Nada é transmitido aqui:
// a emissão real depende de certificado e da virada do worker fiscal.
routerAdd(
  'POST',
  '/backend/v1/orders/fiscal-prontidao',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id é obrigatório' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { ok: false, error: 'OS não encontrada' })
    }

    // ---- dados da empresa (prestador) ----
    let st = null
    try {
      const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      st = list && list.length > 0 ? list[0] : null
    } catch (_) {
      st = null
    }
    const g = (rec, campo) => (rec ? String(rec.getString(campo) || '').trim() : '')

    const empresaFalta = []
    if (!g(st, 'company_cnpj')) empresaFalta.push('CNPJ da empresa (Configurações)')
    if (!g(st, 'inscricao_municipal')) empresaFalta.push('Inscrição municipal')
    if (!g(st, 'municipio_codigo')) empresaFalta.push('Código do município (IBGE)')
    if (!g(st, 'regime_tributario')) empresaFalta.push('Regime tributário (Simples)')
    if (!g(st, 'fiscal_nfse_serie')) empresaFalta.push('Série da NFS-e')
    if (!Number(st ? st.get('fiscal_next_nfse') || 0 : 0))
      empresaFalta.push('Próximo número da NFS-e')

    // ---- itens da OS ----
    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (_) {
      items = []
    }

    const produtos = items.filter(
      (it) => String(it.getString('item_type') || 'produto') === 'produto',
    )
    const servicos = items.filter((it) => String(it.getString('item_type')) === 'servico')

    // ---------- NF-e: precisa de NCM em cada produto ----------
    const nfeFalta = []
    const semNcm = []
    for (let i = 0; i < produtos.length; i++) {
      const it = produtos[i]
      if (it.getBool('is_courtesy')) continue
      const prodId = it.getString('product_id')
      if (!prodId) continue
      let ncm = ''
      try {
        const p = $app.findRecordById('products', prodId)
        ncm = String(p.getString('ncm') || '').trim()
      } catch (_) {
        ncm = ''
      }
      if (!ncm) {
        semNcm.push({
          sku: it.getString('sku') || '',
          nome: it.getString('name') || '',
        })
      }
    }
    if (semNcm.length > 0) {
      nfeFalta.push({
        item: 'ncm',
        texto: 'Falta NCM em ' + semNcm.length + ' produto(s) desta OS',
        detalhe: semNcm,
      })
    }
    if (!g(st, 'fiscal_nfe_serie')) nfeFalta.push({ item: 'serie', texto: 'Série da NF-e' })
    if (!Number(st ? st.get('fiscal_next_nfe') || 0 : 0))
      nfeFalta.push({ item: 'numero', texto: 'Próximo número da NF-e' })
    if (!g(st, 'fiscal_cfop_venda')) nfeFalta.push({ item: 'cfop', texto: 'CFOP de venda' })
    if (!g(st, 'fiscal_csosn')) nfeFalta.push({ item: 'csosn', texto: 'CSOSN (Simples)' })
    // Cadastro do cliente para o destinatário da nota
    const cid = order.getString('customer_id')
    if (!cid) {
      nfeFalta.push({ item: 'cliente', texto: 'OS sem cliente vinculado' })
    } else {
      try {
        const c = $app.findRecordById('customers', cid)
        const doc = String(c.getString('cnpj') || c.getString('cpf') || '').replace(/\D/g, '')
        if (!doc) nfeFalta.push({ item: 'documento', texto: 'Cliente sem CPF/CNPJ' })
        if (!String(c.getString('address_zip') || '').trim())
          nfeFalta.push({ item: 'endereco', texto: 'Cliente sem endereço/CEP completo' })
      } catch (_) {
        nfeFalta.push({ item: 'cliente', texto: 'Cliente da OS não encontrado' })
      }
    }

    // ---------- NFS-e: NÃO precisa de NCM ----------
    const nfseFalta = []
    if (servicos.length === 0) {
      nfseFalta.push({
        item: 'sem_servico',
        texto: 'Esta OS não tem linha de serviço — não há o que faturar em NFS-e',
      })
    }
    const servicoSemCodigo = []
    for (let i = 0; i < servicos.length; i++) {
      const it = servicos[i]
      const sid = it.getString('service')
      if (!sid) continue
      let ctrib = ''
      try {
        const s = $app.findRecordById('services', sid)
        ctrib = String(s.getString('ctrib_nac') || '').trim()
      } catch (_) {
        ctrib = ''
      }
      if (!ctrib) {
        servicoSemCodigo.push({
          service_id: sid,
          nome: it.getString('name') || it.getString('service_description') || '',
        })
      }
    }
    if (servicoSemCodigo.length > 0) {
      nfseFalta.push({
        item: 'ctrib_nac',
        texto:
          'Falta o código de tributação nacional em ' +
          servicoSemCodigo.length +
          ' serviço(s) — é o "código" do serviço, não é NCM',
        detalhe: servicoSemCodigo,
      })
    }
    for (let i = 0; i < empresaFalta.length; i++) {
      nfseFalta.push({ item: 'empresa', texto: empresaFalta[i] })
    }

    const nfseOk = nfseFalta.length === 0
    const nfeOk = nfeFalta.length === 0

    const resumo =
      'NFS-e: ' +
      (nfseOk ? 'pronta para emitir' : 'falta ' + nfseFalta.length + ' item(ns)') +
      ' | NF-e: ' +
      (nfeOk ? 'pronta para emitir' : 'falta ' + nfeFalta.length + ' item(ns)')

    // Grava o resultado na OS para a lista mostrar sem recalcular.
    try {
      order.set('fiscal_missing', JSON.stringify({ nfse: nfseFalta, nfe: nfeFalta }).slice(0, 4900))
      order.set('fiscal_check_at', new Date().toISOString())
      $app.save(order)
    } catch (_) {
      /* diagnóstico não pode derrubar a rota */
    }

    console.log(
      '[FISCAL-PRONTIDAO]',
      JSON.stringify({
        os: order.getString('code'),
        nfse_ok: nfseOk,
        nfe_ok: nfeOk,
        nfse_falta: nfseFalta.length,
        nfe_falta: nfeFalta.length,
      }),
    )

    return e.json(200, {
      ok: true,
      os: order.getString('code'),
      resumo: resumo,
      nfse: { pronto: nfseOk, falta: nfseFalta },
      nfe: { pronto: nfeOk, falta: nfeFalta },
      // A verdade que ele precisa ouvir: nada é transmitido ainda.
      emissao_disponivel: false,
      observacao:
        'A checagem é real, mas a transmissão ainda não existe no CRM: depende do certificado A1 e do worker fiscal.',
    })
  },
  $apis.requireAuth(),
)
