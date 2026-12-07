// Rota PUBLICA: POST /backend/v1/quotes/public/ler/{token}
// O cliente abre o link no celular e ve o orcamento, sem login.
//
// PEDIDO DELE (06/12, voz):
//  - "a descricao do produto podia ser abreviada... ta vindo muita descricao,
//     fica muito poluido"
//  - "credito parcelado e ate tres vezes sem juros... acima de tres e com juros"
//  - "nao e todos os clientes que e boleto... esse link so para cliente que e
//     boleto, e dar a opcao do boleto"
//  - "nao e todas as opcoes do boleto: dependendo do valor, disponibiliza
//     quantidades de boleto separado"
//
// O token do orcamento e a credencial. Nao devolve custo nem margem.
routerAdd('POST', '/backend/v1/quotes/public/ler/{token}', (e) => {
  const token = String(e.request.pathValue('token') || '').trim()
  if (!token || token.length < 8) {
    return e.json(400, { ok: false, error: 'Link invalido.' })
  }

  let quote = null
  try {
    const found = $app.findRecordsByFilter('quotes', 'payment_token = {:t}', '-created', 1, 0, {
      t: token,
    })
    if (found && found.length > 0) quote = found[0]
  } catch (_) {
    return e.json(500, { ok: false, error: 'Falha ao abrir.' })
  }
  if (!quote) {
    return e.json(404, { ok: false, error: 'Orcamento nao encontrado. Peca um link novo.' })
  }

  // ---------------- cliente ----------------
  let nomeCliente = ''
  let clientePermiteBoleto = false
  const customerId = quote.getString('customer')
  if (customerId) {
    try {
      const c = $app.findRecordById('customers', customerId)
      nomeCliente = c.getString('name') || ''
      clientePermiteBoleto = Boolean(c.getBool('allows_boleto'))
    } catch (_) {}
  }

  // ---------------- descricao curta ----------------
  // NAO interpreta: tira os parenteses (medidas), corta a aplicacao secundaria
  // depois do " - " e limita a 40 caracteres terminando em palavra inteira.
  // A descricao completa continua em `nome_completo`.
  const curto = function (nome) {
    let s = String(nome || '').toUpperCase()
    s = s.replace(/\([^)]*\)/g, ' ')
    const traco = s.indexOf(' - ')
    if (traco > 12) s = s.slice(0, traco)
    s = s.replace(/\//g, ' ')
    s = s
      .replace(/\s+/g, ' ')
      .replace(/[\s-]+$/, '')
      .trim()
    if (s.length <= 40) return s
    const corte = s.slice(0, 40)
    const j = corte.lastIndexOf(' ')
    return (j > 20 ? corte.slice(0, j) : corte).trim()
  }

  // ---------------- itens ----------------
  const itens = []
  try {
    const linhas = $app.findRecordsByFilter('quote_items', 'quote = {:q}', 'created', 200, 0, {
      q: quote.id,
    })
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]
      const tipo = String(l.getString('item_type') || 'produto') || 'produto'
      let nomeCompleto = String(l.getString('service_description') || '')
      let sku = ''
      if (tipo === 'servico') {
        if (!nomeCompleto) {
          const sid = l.getString('service')
          if (sid) {
            try {
              nomeCompleto = $app.findRecordById('services', sid).getString('name') || ''
            } catch (_) {}
          }
        }
        if (!nomeCompleto) nomeCompleto = 'Servico'
      } else {
        const pid = l.getString('product')
        if (pid) {
          try {
            const p = $app.findRecordById('products', pid)
            nomeCompleto = p.getString('name') || ''
            sku = p.getString('sku') || ''
          } catch (_) {}
        }
        if (!nomeCompleto) nomeCompleto = 'Produto'
      }
      itens.push({
        tipo: tipo,
        nome: tipo === 'servico' ? nomeCompleto : curto(nomeCompleto),
        nome_completo: nomeCompleto,
        sku: sku,
        quantidade: Number(l.get('quantity') || 1),
        unitario: Number(l.get('unit_price') || 0),
        total: Number(l.get('total') || 0),
      })
    }
  } catch (_) {}

  // ---------------- configuracoes ----------------
  let st = null
  try {
    const r = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (r && r.length > 0) st = r[0]
  } catch (_) {}

  // CARTao: ate 3x sem juros (regra dele). Acima disso so quando a maquininha
  // ou o gateway informar o juros — por isso as parcelas vem da tabela.
  const SEM_JUROS_ATE = 3
  const parcelas = []
  try {
    const tabela = st ? String(st.getString('card_fee_table') || '') : ''
    if (tabela) {
      const obj = JSON.parse(tabela)
      const chaves = Object.keys(obj)
      for (let i = 0; i < chaves.length; i++) {
        const n = parseInt(chaves[i], 10)
        if (!isNaN(n) && n >= 1 && n <= 12) {
          parcelas.push({ vezes: n, sem_juros: n <= SEM_JUROS_ATE })
        }
      }
    }
  } catch (_) {}
  if (parcelas.length === 0) {
    parcelas.push({ vezes: 1, sem_juros: true })
    parcelas.push({ vezes: 2, sem_juros: true })
    parcelas.push({ vezes: 3, sem_juros: true })
  }
  parcelas.sort(function (a, b) {
    return a.vezes - b.vezes
  })

  // BOLETO: so para cliente liberado, e as opcoes dependem do valor.
  // Limites em settings (boleto_limit_7d / boleto_limit_14d).
  const valorTotal = Number(quote.get('total') || 0)
  const boletoOpcoes = []
  if (clientePermiteBoleto) {
    let limite7 = 500
    let limite14 = 1500
    if (st) {
      const a = Number(st.get('boleto_limit_7d') || 0)
      const b = Number(st.get('boleto_limit_14d') || 0)
      if (a > 0) limite7 = a
      if (b > 0) limite14 = b
    }
    if (valorTotal <= limite7) {
      boletoOpcoes.push({ rotulo: '7 dias', prazos: [7] })
    } else if (valorTotal <= limite14) {
      boletoOpcoes.push({ rotulo: '14 dias', prazos: [14] })
    } else {
      boletoOpcoes.push({ rotulo: '14 dias', prazos: [14] })
      boletoOpcoes.push({ rotulo: '2x (14 e 28 dias)', prazos: [14, 28] })
    }
  }

  let formas = ['pix', 'dinheiro', 'debito', 'credito']
  try {
    const bruto = st ? String(st.getString('payment_methods') || '').trim() : ''
    if (bruto) {
      const lista = bruto.split(',')
      const limpa = []
      for (let i = 0; i < lista.length; i++) {
        const x = lista[i].trim()
        if (x.length > 0) limpa.push(x)
      }
      if (limpa.length > 0) formas = limpa
    }
  } catch (_) {}
  if (!clientePermiteBoleto) {
    const semBoleto = []
    for (let i = 0; i < formas.length; i++) {
      if (formas[i] !== 'boleto') semBoleto.push(formas[i])
    }
    formas = semBoleto
  }

  const status = String(quote.getString('status') || '').toLowerCase()

  return e.json(200, {
    ok: true,
    orcamento: {
      numero: quote.getString('number') || '',
      cliente: nomeCliente,
      total: valorTotal,
      subtotal: Number(quote.get('subtotal') || 0),
      desconto: Number(quote.get('discount') || 0),
      observacao: quote.getString('notes') || '',
      status: status,
      aprovado: String(quote.getString('approved_at') || '').length > 0,
      pago: status === 'pago',
      recusado: status === 'rejeitado',
      define_later: Boolean(quote.getBool('define_later')),
      forma_escolhida: quote.getString('payment_method') || '',
      parcelas: Number(quote.get('installments') || 0),
    },
    itens: itens,
    formas_pagamento: formas,
    parcelas_cartao: parcelas,
    sem_juros_ate: SEM_JUROS_ATE,
    boleto_permitido: clientePermiteBoleto,
    boleto_opcoes: boletoOpcoes,
  })
})
