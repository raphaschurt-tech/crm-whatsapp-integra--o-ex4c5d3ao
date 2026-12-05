// Rotas de pagamento: tabela de taxas e cálculo da divisão por item
//
//   GET  /backend/v1/payments/opcoes          formas + taxas + prazos de boleto
//   POST /backend/v1/payments/simular        o que cai na conta, por combinação
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Como é que eu faço pra saber qual é a quantidade de cada produto que vai ser
//    pago em débito, à vista e crédito quatro vezes? Eu preciso saber isso."
//
//   A resposta é a divisão por item: cada linha da OS recebe a sua forma de
//   pagamento, e o líquido é a soma do líquido de cada linha — porque a taxa é
//   diferente em cada modalidade. Somar o total e aplicar uma taxa só daria um
//   número errado quando a venda é parte no débito e parte no crédito 4x.
//
//   "Crédito em duas, três e quatro sem juros, que aí é o que a gente paga, pra
//    calcular isso na conciliação bancária."
//   Traduzindo: a TAXA é custo nosso. Ela não é repassada ao cliente — o cliente
//   paga o preço da etiqueta em qualquer modalidade. O que a taxa faz é reduzir
//   o que cai na conta. Por isso "sem juros" aparece na tela e o líquido aparece
//   na conciliação.

routerAdd(
  'GET',
  '/backend/v1/payments/opcoes',
  (e) => {
    const listaCfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = listaCfg && listaCfg.length > 0 ? listaCfg[0] : null

    const tabelaTexto = st ? String(st.getString('card_fee_table') || '') : ''
    let tabela = {}
    try {
      if (tabelaTexto) tabela = JSON.parse(tabelaTexto)
    } catch (_) {
      tabela = {}
    }

    // 1 = débito, 2..12 = crédito naquele número de parcelas. O que faltar fica
    // nulo na tela, e a tela pede para preencher — nunca inventa taxa.
    const cartao = []
    const rotulosDebito = { 1: 'Débito à vista' }
    cartao.push({
      installments: 1,
      label: 'Débito à vista',
      kind: 'debito',
      percent: tabela['1'] !== undefined ? Number(tabela['1']) : null,
    })
    for (let n = 1; n <= 4; n++) {
      const chave = 'credito_' + n
      const valor =
        tabela[chave] !== undefined
          ? Number(tabela[chave])
          : n === 1 && tabela['2'] === undefined && tabela['1'] !== undefined
            ? null
            : tabela[String(n)] !== undefined
              ? Number(tabela[String(n)])
              : null
      cartao.push({
        installments: n,
        label: n === 1 ? 'Crédito à vista (1x)' : 'Crédito ' + n + 'x sem juros',
        kind: 'credito',
        percent:
          n === 1
            ? tabela['credito_1'] !== undefined
              ? Number(tabela['credito_1'])
              : null
            : valor,
      })
    }

    const prazoTexto = st ? String(st.getString('boleto_terms') || '7,10,14,28') : '7,10,14,28'
    const prazos = prazoTexto
      .split(',')
      .map((x) => Number(String(x).trim()))
      .filter((n) => n > 0)

    const metodosTexto = st
      ? String(st.getString('payment_methods') || '')
      : 'pix,dinheiro,debito,credito,credito_parcelado,boleto'

    return e.json(200, {
      ok: true,
      metodos: metodosTexto
        .split(',')
        .map((x) => String(x).trim())
        .filter((x) => x),
      cartao: cartao,
      boleto_prazos: prazos,
      // A tabela crua, para a tela de configuração editar.
      tabela: tabela,
      pix_cadastrado: st ? Boolean(String(st.getString('pix_key') || '')) : false,
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/payments/simular',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const listaCfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = listaCfg && listaCfg.length > 0 ? listaCfg[0] : null
    const tabelaTexto = st ? String(st.getString('card_fee_table') || '') : ''
    let tabela = {}
    try {
      if (tabelaTexto) tabela = JSON.parse(tabelaTexto)
    } catch (_) {
      tabela = {}
    }

    // linhas: [{ item_id, descricao, qty, unit_price, method, installments }]
    const linhas = Array.isArray(req.linhas) ? req.linhas : []
    const resultado = []
    let bruto = 0
    let liquido = 0

    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]
      const qty = Number(l.qty || 0)
      const unit = Number(l.unit_price || 0)
      const valor = Math.round(qty * unit * 100) / 100
      const metodo = String(l.method || '')
      let parcelas = Math.max(1, Number(l.installments || 1))

      let percentual = 0
      if (metodo === 'debito' || metodo === 'credito' || metodo === 'credito_parcelado') {
        const chave =
          metodo === 'debito' ? '1' : metodo === 'credito' ? 'credito_1' : 'credito_' + parcelas
        if (tabela[chave] !== undefined) percentual = Number(tabela[chave])
        else if (metodo !== 'debito' && tabela[String(parcelas)] !== undefined)
          percentual = Number(tabela[String(parcelas)])
      }

      const taxaValor = Math.round(valor * percentual) / 100
      const liquidoLinha = Math.round((valor - taxaValor) * 100) / 100
      bruto += valor
      liquido += liquidoLinha

      resultado.push({
        item_id: l.item_id || '',
        descricao: l.descricao || '',
        qty: qty,
        unit_price: unit,
        valor: valor,
        method: metodo,
        installments: parcelas,
        percent: percentual,
        fee: taxaValor,
        lucro_bruto: liquidoLinha,
      })
    }

    // Agrupado por modalidade: é o que responde "quanto de cada produto foi pago
    // em cada forma".
    const porModalidade = {}
    for (let i = 0; i < resultado.length; i++) {
      const r = resultado[i]
      const chave = r.method + (r.installments > 1 ? '_' + r.installments + 'x' : '')
      if (!porModalidade[chave]) {
        porModalidade[chave] = {
          metodo: r.method,
          parcelas: r.installments,
          itens: 0,
          valor: 0,
          taxa: 0,
          liquido: 0,
        }
      }
      porModalidade[chave].itens += 1
      porModalidade[chave].valor = Math.round((porModalidade[chave].valor + r.valor) * 100) / 100
      porModalidade[chave].taxa = Math.round((porModalidade[chave].taxa + r.fee) * 100) / 100
      porModalidade[chave].liquido =
        Math.round((porModalidade[chave].liquido + r.lucro_bruto) * 100) / 100
    }

    return e.json(200, {
      ok: true,
      linhas: resultado,
      por_modalidade: porModalidade,
      bruto: Math.round(bruto * 100) / 100,
      liquido: Math.round(liquido * 100) / 100,
      taxa_total: Math.round((bruto - liquido) * 100) / 100,
    })
  },
  $apis.requireAuth(),
)
