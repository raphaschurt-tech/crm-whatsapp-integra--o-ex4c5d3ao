// Monta o payload da NF-e de saida a partir da OS faturada.
//
// Pedido do Raphael (05/12): "depois que a gente recebeu o XML, a nota fiscal
// eletronica da saida tem que ser da mesma maneira de como foi substituida ou
// nao, que foi o 102 ou 500."
//
// O CSOSN de cada item vem do PRODUTO (products.tax_code), que o pipeline de
// entrada preencheu a partir da nota do fornecedor. Se algum item nao tiver
// codigo, a rota RECUSA e diz qual e — emitir 102 num item que veio com ST faz
// pagar imposto duas vezes, e emitir 500 num item sem ST e erro fiscal.
//
// NOMES REAIS (conferidos no esquema): orders.code / customer_id / client_name /
// total / fiscal_number / fiscal_series / vehicle / vehicle_plate;
// order_items.order_id / product_id / sku / name / unit_price /
// quantity_ordered / line_total / item_type.
//
// JSVM: tudo inline, sem helper de topo.
routerAdd(
  'POST',
  '/backend/v1/fiscal/preparar-nfe',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })

    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'OS nao encontrada' })
    }

    let st = null
    try {
      const l = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      st = l && l.length > 0 ? l[0] : null
    } catch (_) {}
    if (!st) return e.json(400, { ok: false, error: 'settings vazio' })

    // ---- dados do emitente que a nota exige
    const faltando = []
    if (!soDigitos(st.getString('company_cnpj'))) faltando.push('CNPJ da empresa')
    if (!String(st.getString('company_name') || '').trim()) faltando.push('razao social')
    if (!soDigitos(st.getString('company_ie'))) faltando.push('inscricao estadual')
    if (!String(st.getString('company_street') || '').trim()) faltando.push('endereco')
    if (!soDigitos(st.getString('company_zip'))) faltando.push('CEP')

    // ---- itens de PRODUTO da OS (servico vai na NFS-e, nao na NF-e)
    let itens = []
    try {
      itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 300, 0, {
        o: orderId,
      })
    } catch (_) {
      itens = []
    }

    const itensNfe = []
    const semCodigo = []
    const semNcm = []
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      if (String(it.getString('item_type') || 'produto') === 'servico') continue
      if (it.getBool('is_courtesy')) continue

      const prodId = it.getString('product_id')
      if (!prodId) continue
      let prod = null
      try {
        prod = $app.findRecordById('products', prodId)
      } catch (_) {
        continue
      }

      const qtd = Number(it.get('quantity_ordered') || 0)
      const unit = Number(it.get('unit_price') || 0)
      if (qtd <= 0) continue

      const taxCode = String(prod.getString('tax_code') || '').trim()
      const ncm = soDigitos(prod.getString('ncm'))
      const sku = prod.getString('sku')

      if (!taxCode) semCodigo.push(sku)
      if (ncm.length !== 8) semNcm.push(sku + ' (' + (ncm || 'vazio') + ')')

      itensNfe.push({
        sku: sku,
        descricao: prod.getString('name') || it.getString('name') || sku,
        ncm: ncm,
        cest: soDigitos(prod.getString('cest')),
        cfop: String(prod.getString('cfop_venda') || st.getString('fiscal_cfop_interno') || '5102'),
        unidade: 'UN',
        quantidade: qtd,
        valor_unitario: unit,
        tax_code: taxCode,
        tem_st: Boolean(prod.getBool('has_st')),
        origem_mercadoria: 0,
      })
    }

    if (itensNfe.length === 0)
      return e.json(400, {
        ok: false,
        error: 'A OS nao tem item de produto para a NF-e (ou todos sao cortesia).',
      })

    // Trava dura: sem CSOSN ou sem NCM nao se emite.
    if (semCodigo.length > 0 || semNcm.length > 0) {
      return e.json(400, {
        ok: false,
        error:
          'Faltam dados fiscais em ' +
          (semCodigo.length + semNcm.length) +
          ' item(ns). A NF-e de saida precisa do CSOSN (que vem da nota de entrada) e do NCM.',
        sem_codigo_tributario: semCodigo,
        sem_ncm: semNcm,
        dica: 'Importe a nota de entrada desses produtos e confira o NCM no cadastro.',
      })
    }

    // ---- destinatario
    const clienteId = order.getString('customer_id')
    let cli = null
    if (clienteId) {
      try {
        cli = $app.findRecordById('customers', clienteId)
      } catch (_) {}
    }
    if (!cli) return e.json(400, { ok: false, error: 'A OS nao tem cliente vinculado.' })

    const doc = soDigitos(cli.getString('cnpj') || cli.getString('cpf'))
    if (!doc)
      return e.json(400, { ok: false, error: 'Cliente sem CPF/CNPJ: a NF-e nao sai assim.' })

    const total = itensNfe.reduce(function (s, x) {
      return s + x.quantidade * x.valor_unitario
    }, 0)

    // O frete gravado na OS (migration 0285) vira modFrete + valor na nota.
    // OS antiga sem o campo -> sem transporte, igual era antes.
    const freteModo = String(order.getString('frete_modo') || 'sem_frete')
    const freteValor = Number(order.get('frete_valor') || 0)
    let transporteDoFrete = { modalidade: 9 }
    if (freteModo === 'cif') {
      // CIF: nos contratamos e cobramos do cliente. O valor entra no total da
      // nota e na base do ICMS (RC 33777/2026 e RC 23297/2021 de SP).
      transporteDoFrete = { modalidade: 0, valor: freteValor }
    } else if (freteModo === 'fob') {
      // FOB: o cliente contrata e paga a transportadora. Vai so a modalidade;
      // o valor nao entra no total nem na base.
      transporteDoFrete = { modalidade: 1, valor: 0 }
    }

    const payload = {
      numero: Number(order.get('fiscal_number') || 0),
      serie: String(order.getString('fiscal_series') || '1'),
      natureza: 'VENDA DE MERCADORIA',
      emitente: {
        cnpj: soDigitos(st.getString('company_cnpj')),
        nome: st.getString('company_name') || '',
        fantasia: st.getString('company_trade_name') || '',
        ie: soDigitos(st.getString('company_ie')),
        crt: st.getString('company_crt') || '1',
        telefone: soDigitos(st.getString('company_phone')),
        codigo_municipio: st.getString('municipio_codigo') || '3550308',
        endereco: {
          logradouro: st.getString('company_street') || '',
          numero: st.getString('company_number') || '',
          complemento: st.getString('company_complement') || '',
          bairro: st.getString('company_neighborhood') || '',
          cidade: st.getString('company_city') || 'SAO PAULO',
          uf: st.getString('company_state') || 'SP',
          cep: soDigitos(st.getString('company_zip')),
        },
      },
      destinatario: {
        documento: doc,
        nome: cli.getString('name') || '',
        ie: soDigitos(cli.getString('souis_ie')),
        ind_ie_dest: cli.getString('souis_ie') ? 1 : 9,
        email: cli.getString('email') || '',
        endereco: {
          logradouro: cli.getString('address_street') || '',
          numero: cli.getString('address_number') || '',
          complemento: cli.getString('address_complement') || '',
          bairro: cli.getString('address_neighborhood') || '',
          cidade: cli.getString('address_city') || 'SAO PAULO',
          uf: cli.getString('address_state') || 'SP',
          cep: soDigitos(cli.getString('address_zip')),
        },
      },
      itens: itensNfe,
      pagamento: { forma: order.getString('payment_method') || 'pix', valor: total },
      // FRETE (28/12). Antes era `modalidade: 9` fixo — o frete CIF que o dono
      // cobra do cliente nunca chegava na nota.
      transporte: transporteDoFrete,
    }

    return e.json(200, {
      ok: true,
      payload: payload,
      resumo: {
        itens: itensNfe.length,
        total: Number(total.toFixed(2)),
        com_st: itensNfe.filter(function (x) {
          return x.tem_st
        }).length,
        sem_st: itensNfe.filter(function (x) {
          return !x.tem_st
        }).length,
      },
      faltando_emitente: faltando,
      aviso:
        faltando.length > 0
          ? 'Complete o cadastro fiscal da empresa em Configuracoes antes de emitir: ' +
            faltando.join(', ')
          : '',
    })
  },
  $apis.requireAuth(),
)
