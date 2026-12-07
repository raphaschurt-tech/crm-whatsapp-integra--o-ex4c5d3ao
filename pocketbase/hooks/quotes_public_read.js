// Rota PÚBLICA: GET /backend/v1/quotes/public/{token}
//
// O cliente abre o link do orçamento no celular e precisa ver o que está
// comprando, sem login. O token é a credencial.
//
// PEDIDO DO RAPHAEL (06/12): "ele coloca a forma de pagamento no orçamento e no
// final lá o botão aprovar". Então esta rota devolve os itens, as formas de
// pagamento que a RPA aceita e o estado atual.
// Ela NÃO devolve custo, margem nem dado interno de cliente.
routerAdd('GET', '/backend/v1/quotes/public/{token}', (e) => {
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
    return e.json(500, { ok: false, error: 'Falha ao abrir o orcamento.' })
  }

  if (!quote) {
    return e.json(404, { ok: false, error: 'Orcamento nao encontrado. Peca um link novo.' })
  }

  const customerId = quote.getString('customer')
  let nomeCliente = ''
  if (customerId) {
    try {
      nomeCliente = $app.findRecordById('customers', customerId).getString('name') || ''
    } catch (_) {}
  }

  const itens = []
  try {
    const linhas = $app.findRecordsByFilter('quote_items', 'quote = {:q}', 'created', 200, 0, {
      q: quote.id,
    })
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]
      const tipo = String(l.getString('item_type') || 'produto') || 'produto'
      let nome = String(l.getString('service_description') || '')
      let sku = ''
      if (tipo === 'servico') {
        if (!nome) {
          const sid = l.getString('service')
          if (sid) {
            try {
              nome = $app.findRecordById('services', sid).getString('name') || ''
            } catch (_) {}
          }
        }
        if (!nome) nome = 'Servico'
      } else {
        const pid = l.getString('product')
        if (pid) {
          try {
            const p = $app.findRecordById('products', pid)
            nome = p.getString('name') || ''
            sku = p.getString('sku') || ''
          } catch (_) {}
        }
        if (!nome) nome = 'Produto'
      }
      itens.push({
        tipo: tipo,
        nome: nome,
        sku: sku,
        quantidade: Number(l.get('quantity') || 1),
        unitario: Number(l.get('unit_price') || 0),
        total: Number(l.get('total') || 0),
      })
    }
  } catch (_) {}

  let formas = ['pix', 'dinheiro', 'debito', 'credito', 'boleto']
  try {
    const st = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (st && st.length > 0) {
      const bruto = String(st[0].getString('payment_methods') || '').trim()
      if (bruto) {
        const lista = bruto.split(',')
        const limpa = []
        for (let i = 0; i < lista.length; i++) {
          const x = lista[i].trim()
          if (x.length > 0) limpa.push(x)
        }
        if (limpa.length > 0) formas = limpa
      }
    }
  } catch (_) {}

  const status = String(quote.getString('status') || '').toLowerCase()
  const aprovado = String(quote.getString('approved_at') || '').length > 0

  return e.json(200, {
    ok: true,
    orcamento: {
      numero: quote.getString('number') || '',
      cliente: nomeCliente,
      total: Number(quote.get('total') || 0),
      subtotal: Number(quote.get('subtotal') || 0),
      desconto: Number(quote.get('discount') || 0),
      observacao: quote.getString('notes') || '',
      status: status,
      aprovado: aprovado,
      pago: status === 'pago',
      recusado: status === 'rejeitado',
      define_later: Boolean(quote.getBool('define_later')),
      forma_escolhida: quote.getString('payment_method') || '',
      parcelas: Number(quote.get('installments') || 0),
    },
    itens: itens,
    formas_pagamento: formas,
  })
})
