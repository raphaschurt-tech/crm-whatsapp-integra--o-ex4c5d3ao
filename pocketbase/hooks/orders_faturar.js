// Rota: POST /backend/v1/orders/faturar
//
// REGRAS DITADAS PELO RAPHAEL
//
// 04/12: "pode reservar peça com estoque 0, mas não pode efetivar a venda com
//        estoque negativo."
// 05/12: fatura com FORMA DE PAGAMENTO e DOCUMENTO na própria tela.
// 05/12: "quando a gente fatura é que o cliente já fez o pagamento, já levou.
//        Se cancelar o faturamento, ele volta à reserva."
// 05/12 (esta versão): "Como é que eu faço pra saber qual é a quantidade de cada
//        produto que vai ser pago em débito, à vista e crédito quatro vezes?"
//
//   -> O pagamento passou a ser POR ITEM. Cada linha da OS recebe a sua forma
//      (débito, crédito 1x, 2x, 3x, 4x, pix, dinheiro, boleto). O líquido da
//      maquininha é a soma do líquido de cada linha, porque a taxa muda em cada
//      modalidade — aplicar uma taxa só no total daria número errado.
//
//   -> DOCUMENTO: agora aceita as DUAS notas na mesma OS (nfse_nfe). Romaneio
//      continua sendo "faturamento sem documento" e NÃO se combina com nota:
//      ou é romaneio, ou é nota. Ele foi explícito: "o que não dá pra selecionar
//      é romaneio e nota fiscal".
//
//   -> BOLETO: com prazo (7, 10, 14, 28 dias). Os vencimentos saem do prazo, não
//      mais de 30 em 30 dias fixos.
//
// 15/12 (MUDA O FLUXO): quem cobra na máquina NÃO fatura à mão — o webhook do
//   Mercado Pago fatura sozinho quando o pagamento é aprovado. Esta rota é
//   chamada pelo webhook (com X-Internal-Key) para isso. O botão da tela ficou
//   só para boleto e para o faturamento POR EXCEÇÃO (senha de admin).
//
// FATURAR faz, numa transação só:
//   1. confere estoque disponível
//   2. baixa o estoque e grava o movimento
//   3. calcula o líquido por item (taxa de cada modalidade)
//   4. gera os TÍTULOS A RECEBER, um por modalidade/vencimento
//   5. marca a OS como faturada e guarda a divisão

routerAdd(
  'POST',
  '/backend/v1/orders/faturar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { success: false, error: 'order_id é obrigatório' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'OS não encontrada: ' + String(err) })
    }

    const statusAtual = String(order.getString('commercial_status') || '')
    if (statusAtual === 'cancelado')
      return e.json(400, { success: false, error: 'OS cancelada não pode ser faturada.' })
    if (statusAtual === 'faturado' || statusAtual === 'entregue') {
      // Faturar PARCIAL de novo numa OS que ficou parcial é permitido: o cliente
      // levou outra leva de peças. Só bloqueia o que já está fechado.
      return e.json(200, {
        success: true,
        order: order,
        idempotent: true,
        message: 'Esta OS já está faturada (' + order.getString('code') + ').',
      })
    }

    // ---------------- escolha fiscal ----------------
    const escolhaFiscal = String(req.fiscal_document || '').trim()
    const permitidos = ['romaneio', 'nfse', 'nfe', 'nfse_nfe']
    let fiscalFinal = permitidos.indexOf(escolhaFiscal) >= 0 ? escolhaFiscal : ''
    if (!fiscalFinal) {
      const novoDocumento = String(req.invoice_mode || '').trim()
      fiscalFinal = novoDocumento === 'sem_nota' ? 'romaneio' : ''
    }

    // ---------------- divisão de pagamento por item ----------------
    // payment_split: [{ item_id, method, installments }]
    let split = []
    if (Array.isArray(req.payment_split)) split = req.payment_split
    else if (typeof req.payment_split === 'string') {
      try {
        split = JSON.parse(req.payment_split)
      } catch (_) {
        split = []
      }
    }

    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (itErr) {
      return e.json(400, { success: false, error: 'Falha ao ler os itens: ' + String(itErr) })
    }

    // FATURAR PARCIAL (pedido 14/12): só entram os itens marcados. O estoque
    // baixa só deles e a OS continua ABERTA com o que sobrou.
    const parcialIds = Array.isArray(req.item_ids) ? req.item_ids.map(String) : []
    const ehParcial = parcialIds.length > 0
    if (ehParcial) {
      const filtrados = []
      for (let i = 0; i < items.length; i++) {
        if (parcialIds.indexOf(items[i].id) >= 0) filtrados.push(items[i])
      }
      if (filtrados.length === 0) {
        return e.json(400, {
          success: false,
          error: 'Nenhum dos itens escolhidos pertence a esta OS.',
        })
      }
      items = filtrados
    }

    // Map item -> { method, installments }
    const porItem = {}
    for (let i = 0; i < split.length; i++) {
      const s = split[i]
      const id = String(s.item_id || '')
      if (!id) continue
      porItem[id] = {
        method: String(s.method || '').trim(),
        installments: Math.max(1, Number(s.installments || 1)),
      }
    }

    // Fallback: sem divisão por item, o pagamento da OS inteira vale para todos
    // (mantém funcionando a tela antiga e o faturamento rápido da lista).
    const pagamentoUnico = String(
      req.payment_method || order.getString('payment_method') || '',
    ).trim()
    const parcelasUnico = Math.max(
      1,
      Number(req.installments || 0) || Number(order.get('installments') || 0) || 1,
    )

    // Toda linha precisa de uma forma de pagamento.
    const semPagamento = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const id = it.id
      const escolha = porItem[id]
      const metodo = escolha ? escolha.method : pagamentoUnico
      if (!metodo) {
        semPagamento.push({
          item_id: id,
          sku: it.getString('sku') || '',
          nome: it.getString('name') || it.getString('service_description') || '',
        })
      }
    }

    if (semPagamento.length > 0) {
      return e.json(400, {
        success: false,
        error:
          'Escolha a forma de pagamento de ' + semPagamento.length + ' item(ns) antes de faturar.',
        precisa_pagamento: true,
        itens_sem_pagamento: semPagamento,
      })
    }

    // ---------------- cliente e boleto ----------------
    let customerRec = null
    const customerId = order.getString('customer_id')
    if (customerId) {
      try {
        customerRec = $app.findRecordById('customers', customerId)
      } catch (_) {
        customerRec = null
      }
    }

    let temBoleto = false
    for (let i = 0; i < items.length; i++) {
      const escolha = porItem[items[i].id]
      const m = escolha ? escolha.method : pagamentoUnico
      if (m === 'boleto') temBoleto = true
    }
    if (temBoleto) {
      const liberado = customerRec ? Boolean(customerRec.getBool('allows_boleto')) : false
      if (!liberado) {
        return e.json(400, {
          success: false,
          error:
            'Este cliente não está liberado para boleto. Fature de outra forma ou libere o boleto no cadastro do cliente.',
          precisa_liberar_boleto: true,
        })
      }
    }

    // ---------------- tabela de taxas ----------------
    let tabela = {}
    try {
      const stList = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      const tabelaTexto =
        stList && stList.length > 0 ? String(stList[0].getString('card_fee_table') || '') : ''
      if (tabelaTexto) tabela = JSON.parse(tabelaTexto)
    } catch (_) {
      tabela = {}
    }

    function taxaDe(metodo, parcelas) {
      if (metodo !== 'debito' && metodo !== 'credito' && metodo !== 'credito_parcelado') return 0
      const chave =
        metodo === 'debito' ? '1' : metodo === 'credito' ? 'credito_1' : 'credito_' + parcelas
      if (tabela[chave] !== undefined) return Number(tabela[chave])
      if (metodo !== 'debito' && tabela[String(parcelas)] !== undefined)
        return Number(tabela[String(parcelas)])
      return 0
    }

    // ---------------- 1. CONFERÊNCIA DE ESTOQUE ----------------
    const faltando = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (String(it.getString('item_type') || 'produto') !== 'produto') continue
      if (it.getBool('is_courtesy')) continue

      const prodId = it.getString('product_id')
      if (!prodId) continue
      const qtd = Number(it.get('quantity_ordered') || 0)
      if (qtd <= 0) continue

      let prod = null
      try {
        prod = $app.findRecordById('products', prodId)
      } catch (_) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: it.getString('name') || '',
          pedido: qtd,
          disponivel: 0,
        })
        continue
      }

      const estoque = Number(prod.get('stock_quantity') || 0)
      const reservado = Number(prod.get('reserved_quantity') || 0)
      const reservadoNoItem = Number(it.get('quantity_reserved') || 0)
      const reservadoPorOutros = Math.max(0, reservado - reservadoNoItem)
      const disponivel = Math.max(0, estoque - reservadoPorOutros)

      if (disponivel < qtd) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: prod.getString('name') || it.getString('name') || '',
          pedido: qtd,
          disponivel: disponivel,
        })
      }
    }

    if (faltando.length > 0) {
      const partes = []
      for (let k = 0; k < faltando.length; k++) {
        const f = faltando[k]
        partes.push(
          (f.sku ? f.sku + ' — ' : '') +
            f.nome +
            ': precisa ' +
            f.pedido +
            ', disponível ' +
            f.disponivel,
        )
      }
      console.log(
        '[ORDERS-FATURAR-SEM-ESTOQUE]',
        JSON.stringify({ os: order.getString('code'), faltando: partes }),
      )
      return e.json(400, {
        success: false,
        error: 'Não é possível faturar: falta estoque disponível.',
        detalhes: partes,
        faltando: faltando,
      })
    }

    // ---------------- plano de recebimento (por item) ----------------
    const plano = []
    let brutoTotal = 0
    let liquidoTotal = 0

    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const escolha = porItem[it.id]
      const metodo = escolha ? escolha.method : pagamentoUnico
      const parcelas = escolha ? escolha.installments : parcelasUnico
      const qtd = Number(it.get('quantity_ordered') || 0)
      const unit = Number(it.get('unit_price') || 0)
      const valor = it.getBool('is_courtesy') ? 0 : Math.round(qtd * unit * 100) / 100
      const percentual = it.getBool('is_courtesy') ? 0 : taxaDe(metodo, parcelas)
      const taxa = Math.round(valor * percentual) / 100
      const liquido = Math.round((valor - taxa) * 100) / 100

      brutoTotal += valor
      liquidoTotal += liquido

      plano.push({
        item_id: it.id,
        sku: it.getString('sku') || '',
        nome: it.getString('name') || it.getString('service_description') || '',
        item_type: String(it.getString('item_type') || 'produto'),
        qty: qtd,
        unit_price: unit,
        valor: valor,
        method: metodo,
        installments: parcelas,
        percent: percentual,
        fee: taxa,
        liquido: liquido,
        courtesy: it.getBool('is_courtesy'),
      })
    }

    brutoTotal = Math.round(brutoTotal * 100) / 100
    liquidoTotal = Math.round(liquidoTotal * 100) / 100

    // ---------------- FRETE CIF COMO LINHA DE RECEBIMENTO ----------------
    //
    // PEDIDO DO DONO (28/12): "Quero que o frete vire uma linha de título a
    // receber junto com o faturamento".
    //
    // POR QUE ELE PRECISA DISSO: no CIF (modFrete 0) ele cobra o frete do
    // cliente e repassa a transportadora. O frete ja entra no valor da NOTA
    // (vNF) desde a correcao de hoje — mas sem titulo o CRM cobrava menos do
    // que a nota declarava. A nota dizia R$ 250 e o contas a receber, R$ 100.
    //
    // COMO ENTRA: um titulo PROPRIO, e nao somado nos titulos dos itens. Somar
    // no item foi descartado de proposito: o frete nao tem taxa de maquininha
    // (a transportadora leva o valor cheio) e somar dentro do grupo "cartao"
    // faria a taxa percentual morder o frete, cobrando do cliente um valor que
    // ele nao pagou e reduzindo o que sobra para repassar.
    //
    // VENCIMENTO: o mesmo do primeiro vencimento da venda (boleto -> prazo do
    // boleto; cartao -> a vista; 1o titulo). Frete nao se parcela: e um valor
    // único.
    //
    // SO CIF: FOB o cliente paga a transportadora direto, e sem frete nao ha o
    // que cobrar. Nesses dois casos nada e criado — nem titulo de R$ 0,00.
    const freteModoOs = String(order.getString('frete_modo') || 'sem_frete')
    const freteValorOs = Math.round(Number(order.get('frete_valor') || 0) * 100) / 100
    const freteCif = freteModoOs === 'cif' && freteValorOs > 0
    const freteTransportadora = String(order.getString('frete_transportadora') || '').trim()

    // O frete tambem conta no bruto da venda: e dinheiro que entra.
    if (freteCif) {
      brutoTotal = Math.round((brutoTotal + freteValorOs) * 100) / 100
      liquidoTotal = Math.round((liquidoTotal + freteValorOs) * 100) / 100
    }

    // PRAZOS DO BOLETO (pedido de 05/12): 7, 10, 14, 28 dias — e também em 2x
    // (14 e 28). Ele escolhe na tela; aqui vira a lista de vencimentos, um
    // título por vencimento.
    let prazosBoleto = []
    if (Array.isArray(req.boleto_terms) && req.boleto_terms.length > 0) {
      for (let i = 0; i < req.boleto_terms.length; i++) {
        const n = Number(req.boleto_terms[i])
        if (n > 0) prazosBoleto.push(n)
      }
    }
    if (prazosBoleto.length === 0) {
      const unico = Number(req.boleto_term_days || 0)
      prazosBoleto.push(unico > 0 ? unico : 14)
    }
    prazosBoleto.sort(function (a, b) {
      return a - b
    })
    const prazoBoleto = prazosBoleto[0]

    // Categoria de receita
    let categoriaId = ''
    let temProduto = false
    let temServico = false
    for (let i = 0; i < items.length; i++) {
      const t = String(items[i].getString('item_type') || 'produto')
      if (t === 'servico') temServico = true
      else temProduto = true
    }
    try {
      const nomeCat = temProduto && !temServico ? 'Venda de Peças' : 'Prestação de Serviços'
      const cats = $app.findRecordsByFilter(
        'financial_categories',
        'name = {:n} && type = "receita"',
        'created',
        1,
        0,
        { n: nomeCat },
      )
      if (cats && cats.length > 0) categoriaId = cats[0].id
    } catch (_) {
      categoriaId = ''
    }

    // ---------------- 2..5 numa transação ----------------
    const codigoOs = order.getString('code') || ''
    let titulos = 0

    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        // 2. baixa de estoque
        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          if (it.getBool('is_courtesy')) continue

          const prodId = it.getString('product_id')
          if (!prodId) continue
          const qtd = Number(it.get('quantity_ordered') || 0)
          if (qtd <= 0) continue

          const prod = txApp.findRecordById('products', prodId)
          const estoque = Number(prod.get('stock_quantity') || 0)
          const reservado = Number(prod.get('reserved_quantity') || 0)
          const reservadoNoItem = Number(it.get('quantity_reserved') || 0)

          const novoEstoque = Math.max(0, estoque - qtd)
          prod.set('stock_quantity', novoEstoque)
          prod.set('reserved_quantity', Math.max(0, reservado - reservadoNoItem))
          txApp.save(prod)

          try {
            const smCol = txApp.findCollectionByNameOrId('stock_movements')
            const mov = new Record(smCol)
            mov.set('product_id', prodId)
            mov.set('type', 'baixa')
            mov.set('quantity', qtd)
            mov.set('sku', it.getString('sku') || '')
            mov.set('product_name', prod.getString('name') || it.getString('name') || '')
            mov.set('origin', 'os')
            mov.set('reference', codigoOs)
            mov.set('order_code', codigoOs)
            mov.set('balance_after', novoEstoque)
            txApp.save(mov)
          } catch (eMov) {
            console.log('[ORDERS-FATURAR-MOV-ERR]', String(eMov).slice(0, 140))
          }

          it.set('quantity_reserved', 0)
          it.set('quantity_fulfilled', qtd)
          txApp.save(it)
        }

        // 4. TÍTULOS A RECEBER
        // Agrupa por modalidade+parcelas+vencimento: uma venda parte no débito e
        // parte no crédito 4x gera dois títulos, não um por item.
        const grupos = {}
        const baseMs = Date.now()
        for (let i = 0; i < plano.length; i++) {
          const p = plano[i]
          if (p.valor <= 0) continue
          const chave = p.method + '|' + p.installments
          if (!grupos[chave]) {
            grupos[chave] = {
              method: p.method,
              installments: p.installments,
              valor: 0,
              taxa: 0,
              liquido: 0,
              itens: [],
            }
          }
          grupos[chave].valor = Math.round((grupos[chave].valor + p.valor) * 100) / 100
          grupos[chave].taxa = Math.round((grupos[chave].taxa + p.fee) * 100) / 100
          grupos[chave].liquido = Math.round((grupos[chave].liquido + p.liquido) * 100) / 100
          grupos[chave].itens.push(p.sku || p.nome)
        }

        const arCol = txApp.findCollectionByNameOrId('accounts_receivable')
        const chaves = Object.keys(grupos)
        for (let g = 0; g < chaves.length; g++) {
          const gr = grupos[chaves[g]]
          const metodoAr =
            gr.method === 'pix'
              ? 'PIX'
              : gr.method === 'boleto'
                ? 'boleto'
                : gr.method === 'dinheiro'
                  ? 'dinheiro'
                  : gr.method === 'debito' ||
                      gr.method === 'credito' ||
                      gr.method === 'credito_parcelado'
                    ? 'cartao'
                    : 'outros'

          // Boleto: um título por VENCIMENTO escolhido (7, 10, 14, 28 ou 14+28).
          // Cartão: um por parcela.
          const nParcelas =
            gr.method === 'boleto' ? prazosBoleto.length : Math.max(1, gr.installments)
          let acumulado = 0
          for (let p = 1; p <= nParcelas; p++) {
            const rec = new Record(arCol)
            const valorFinal =
              p === nParcelas
                ? Math.round((gr.valor - acumulado) * 100) / 100
                : Math.round((gr.valor / nParcelas) * 100) / 100
            acumulado += valorFinal

            const rotuloMetodo =
              gr.method === 'debito'
                ? 'débito'
                : gr.method === 'credito'
                  ? 'crédito 1x'
                  : gr.method === 'credito_parcelado'
                    ? 'crédito ' + gr.installments + 'x'
                    : gr.method === 'boleto'
                      ? 'boleto ' + prazosBoleto[p - 1] + 'd'
                      : gr.method
            rec.set(
              'description',
              'OS ' +
                codigoOs +
                ' — ' +
                rotuloMetodo +
                (nParcelas > 1 ? ' ' + p + '/' + nParcelas : ''),
            )
            rec.set('customer', customerId || '')
            rec.set('customer_name', osTx.getString('client_name') || '')
            rec.set('order', orderId)
            rec.set('order_code', codigoOs)
            if (categoriaId) rec.set('category', categoriaId)
            rec.set('amount', valorFinal)

            let dias = 0
            if (gr.method === 'boleto') dias = prazosBoleto[p - 1]
            else if (nParcelas > 1) dias = p * 30
            const venc = new Date(baseMs + dias * 24 * 60 * 60 * 1000)
            rec.set('due_date', venc.toISOString())
            rec.set('status', 'pendente')
            rec.set('origin', 'manual')
            rec.set('installment_number', p)
            rec.set('installment_total', nParcelas)
            rec.set('payment_method', metodoAr)

            const obs = []
            if (fiscalFinal === 'romaneio') obs.push('Romaneio (sem nota)')
            if (fiscalFinal === 'nfse') obs.push('NFS-e')
            if (fiscalFinal === 'nfe') obs.push('NF-e')
            if (fiscalFinal === 'nfse_nfe') obs.push('NFS-e + NF-e')
            if (gr.taxa > 0) {
              obs.push(
                'Taxa da maquininha R$ ' +
                  gr.taxa.toFixed(2) +
                  ' (líquido R$ ' +
                  gr.liquido.toFixed(2) +
                  ')',
              )
            }
            if (gr.itens.length > 0) obs.push('Itens: ' + gr.itens.join(', ').slice(0, 200))
            if (obs.length > 0) rec.set('notes', obs.join(' | '))

            txApp.save(rec)
            titulos++
          }
        }

        // FRETE CIF — TÍTULO PRÓPRIO
        //
        // Vem DEPOIS dos títulos dos itens e DENTRO da mesma transação: se
        // qualquer coisa falhar, nada fica pela metade (nem estoque baixado sem
        // título, nem título sem baixa).
        //
        // Sem taxa de maquininha de propósito: o frete não passa pela máquina,
        // é valor de transporte que o cliente paga e a transportadora leva
        // inteiro. Aplicar a taxa do cartão aqui reduziria o repasse.
        if (freteCif) {
          const recFrete = new Record(arCol)
          recFrete.set(
            'description',
            'OS ' +
              codigoOs +
              ' — frete CIF' +
              (freteTransportadora ? ' (' + freteTransportadora + ')' : ''),
          )
          recFrete.set('customer', customerId || '')
          recFrete.set('customer_name', osTx.getString('client_name') || '')
          recFrete.set('order', orderId)
          recFrete.set('order_code', codigoOs)
          if (categoriaId) recFrete.set('category', categoriaId)
          recFrete.set('amount', freteValorOs)

          // Vencimento igual ao PRIMEIRO título da venda: é quando o cliente
          // paga a conta. Sem títulos (OS só de cortesia), cai em 14 dias.
          let diasFrete = 14
          if (chaves.length > 0) {
            const primeiro = grupos[chaves[0]]
            diasFrete = primeiro.method === 'boleto' ? prazosBoleto[0] : 0
          }
          const vencFrete = new Date(baseMs + diasFrete * 24 * 60 * 60 * 1000)
          recFrete.set('due_date', vencFrete.toISOString())
          recFrete.set('status', 'pendente')
          recFrete.set('origin', 'manual')
          recFrete.set('installment_number', 1)
          recFrete.set('installment_total', 1)
          // `transferencia` no lugar de `cartao`: deixa claro no extrato que
          // esse valor é repasse de frete, não venda de peça com taxa.
          recFrete.set('payment_method', 'transferencia')

          const obsFrete = [
            'Frete CIF — cobrado do cliente e repassado à transportadora',
            'Vai na NF-e como vFrete (modFrete 0), soma no total da nota',
          ]
          if (freteTransportadora) obsFrete.push('Transportadora: ' + freteTransportadora)
          recFrete.set('notes', obsFrete.join(' | '))

          txApp.save(recFrete)
          titulos++
        }

        // 5. OS faturada
        // Forma "principal" = a de maior valor, para a lista continuar legível.
        let principal = ''
        let maior = -1
        for (let i = 0; i < plano.length; i++) {
          if (plano[i].valor > maior) {
            maior = plano[i].valor
            principal = plano[i].method
          }
        }

        // PARCIAL: a OS não fecha. Fica aberta com o que sobrou, e o que já foi
        // pago fica registrado nela. Só fecha quando não sobra nada.
        let fecharOs = true
        if (ehParcial) {
          const todosItens = txApp.findRecordsByFilter(
            'order_items',
            'order_id = {:oid}',
            'created',
            500,
            0,
            { oid: orderId },
          )
          let restantes = 0
          for (let i = 0; i < todosItens.length; i++) {
            const q = Number(todosItens[i].get('quantity_ordered') || 0)
            const f = Number(todosItens[i].get('quantity_fulfilled') || 0)
            if (q - f > 0.0001) restantes++
          }
          if (restantes > 0) {
            fecharOs = false
            osTx.set('commercial_status', 'parcial')
            osTx.set('partial_billed_at', new Date().toISOString())
            osTx.set('partial_billed_count', Number(osTx.get('partial_billed_count') || 0) + 1)
          }
        }
        if (fecharOs) osTx.set('commercial_status', 'faturado')
        if (principal) osTx.set('payment_method', principal)
        if (Number(req.installments || 0) > 1) osTx.set('installments', Number(req.installments))
        if (fiscalFinal) {
          osTx.set('fiscal_document', fiscalFinal)
          osTx.set('fiscal_status', fiscalFinal === 'romaneio' ? 'nao_emitido' : 'pendente_dados')
          // LIMPA A TRAVA ANTILACO (causa raiz de "faturou e nao emitiu", 28/12)
          //
          // O hook `faturar_enfileira_fiscal` sai SEM FAZER NADA quando
          // `fiscal_hook_em` ja e igual a `fiscal_status + '|' + fiscal_document`.
          // Esse campo nunca era apagado no faturamento — so era gravado pelo
          // proprio hook. Resultado medido no PED-0013 em 28/12 21:03:
          //   fiscal_hook_em = 'pendente_dados|nfse_nfe'
          //   fiscal_status  = 'pendente_dados'
          //   fiscal_document= 'nfse_nfe'
          // -> assinatura identica, hook saiu na primeira linha, ZERO nota na
          //    fila. A OS dizia "faturado", o pagamento entrou, e nada foi
          //    emitido — sem erro nenhum na tela, porque tecnicamente nao houve
          //    falha: o hook apenas nao agiu.
          //
          // O faturamento e justamente o momento em que se QUER enfileirar de
          // novo (inclusive depois de cancelar e faturar outra vez). Limpar aqui
          // e o certo: a trava existe contra laco de reentrada, nao contra um
          // faturamento novo.
          osTx.set('fiscal_hook_em', '')
          // A lista de pendencias do faturamento anterior tambem nao vale mais.
          osTx.set('fiscal_missing', '')
        }
        if (temBoleto) {
          osTx.set('boleto_term_days', prazoBoleto)
          osTx.set('boleto_terms', prazosBoleto.join('/'))
        }
        osTx.set('payment_split', JSON.stringify(plano).slice(0, 19000))
        osTx.set('card_fee_amount', Math.round((brutoTotal - liquidoTotal) * 100) / 100)
        osTx.set('net_amount', liquidoTotal)
        osTx.set('billing_count', Number(osTx.get('billing_count') || 0) + 1)
        osTx.set('billing_cancelled_at', null)
        osTx.set('billing_cancel_reason', '')
        // FATURAMENTO POR EXCEÇÃO (15/12): quando vem `forcar` com o motivo e o
        // admin que confirmou a senha, fica registrado na OS. É o caminho para a
        // máquina que falhou e o cliente pagou por fora — nunca o caminho normal.
        if (String(req.forcar || '') === 'sim') {
          osTx.set('faturamento_manual_motivo', String(req.motivo || '').slice(0, 300))
          osTx.set('faturamento_manual_por', String(req.autorizado_por || '').slice(0, 200))
          osTx.set('faturamento_manual_em', new Date().toISOString())
        }
        txApp.save(osTx)
        order = osTx
      })
    } catch (txErr) {
      console.log('[ORDERS-FATURAR-TX-ERR]', String(txErr))
      return e.json(500, {
        success: false,
        error: 'Erro ao faturar a OS: ' + (txErr.message || String(txErr)),
      })
    }

    console.log(
      '[ORDERS-FATURAR-OK]',
      JSON.stringify({
        os: codigoOs,
        itens: items.length,
        titulos: titulos,
        modalidades: Object.keys(
          plano.reduce((acc, p) => {
            acc[p.method] = 1
            return acc
          }, {}),
        ),
        fiscal: fiscalFinal,
        bruto: brutoTotal,
        liquido: liquidoTotal,
        excecao: String(req.forcar || '') === 'sim',
      }),
    )

    return e.json(200, {
      success: true,
      order: order,
      titulos: titulos,
      fiscal_document: fiscalFinal,
      bruto: brutoTotal,
      liquido: liquidoTotal,
      taxa_total: Math.round((brutoTotal - liquidoTotal) * 100) / 100,
      plano: plano,
      message:
        'OS ' +
        codigoOs +
        ' faturada. Estoque baixado e ' +
        titulos +
        ' título(s) a receber gerado(s).' +
        (liquidoTotal !== brutoTotal
          ? ' Líquido na conta: R$ ' +
            liquidoTotal.toFixed(2) +
            ' de R$ ' +
            brutoTotal.toFixed(2) +
            '.'
          : ''),
    })
  },
  // AUTORIZAÇÃO (15/12): a rota é chamada de dois lugares —
  //   (a) o botão da tela, por um usuário logado (como antes);
  //   (b) O PRÓPRIO WEBHOOK do Mercado Pago, para faturar sozinho quando o
  //       pagamento é aprovado (regra do Raphael: não se fatura sem receber).
  // Recebe UM middleware só, então a checagem de usuário logado é feita aqui.
  (e) => {
    const chave = String(e.request.header.get('X-Internal-Key') || '').trim()
    const esperada = String($secrets.get('MP_INTERNO_SECRET') || '').trim() || 'rpa-interno-15-12'
    if (chave && chave === esperada) return e.next()
    let autenticado = false
    try {
      const auth = e.requestInfo().auth
      if (auth && auth.id) autenticado = true
    } catch (_) {}
    if (!autenticado) {
      try {
        const cab = String(e.request.header.get('Authorization') || '')
        const token = cab.indexOf('Bearer ') === 0 ? cab.slice(7) : ''
        if (token) {
          const u = $app.findAuthRecordByToken(token, 'users')
          if (u && u.id) autenticado = true
        }
      } catch (_) {
        autenticado = false
      }
    }
    if (e.hasSuperuserAuth()) autenticado = true
    if (!autenticado) return e.json(401, { success: false, error: 'Não autorizado.' })
    return e.next()
  },
)
