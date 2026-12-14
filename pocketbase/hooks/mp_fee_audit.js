// Conferência da taxa do Mercado Pago — o alarme do financeiro
//
// REGRA DO RAPHAEL (14/12/2026, voz):
//   "eu não vou conferir nada aqui, tem que ser conferido em outro lugar, no
//    financeiro... se cobrar mais do que tá configurada, tem um alarme dizendo
//    que a taxa tá errada, fora do que a gente acordou."
//
// O que faz, numa conferência:
//   1. pega a taxa REAL que o Mercado Pago cobrou (fee_details do pagamento)
//   2. compara com a tabela combinada (settings.card_fee_table)
//   3. grava em fee_audits e, se veio acima, nasce o alarme
//
// ROTAS:
//   GET  /backend/v1/mp/taxas/alarmes       o painel do financeiro
//   POST /backend/v1/mp/taxas/conferir      confere uma cobrança
//   POST /backend/v1/mp/taxas/conferir-lote varre o que pagou e não foi conferido
//   POST /backend/v1/mp/taxas/resolver      marca um alarme como resolvido

// ═══════════════════════════════════════════════════════════════════════════
// GET /backend/v1/mp/taxas/alarmes
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'GET',
  '/backend/v1/mp/taxas/alarmes',
  (e) => {
    let alarmes = []
    let conferidos = 0
    let acima = 0
    let somaDiferenca = 0

    try {
      const todos = $app.findRecordsByFilter('fee_audits', "id != ''", '-created', 500, 0)
      conferidos = todos.length
      for (let i = 0; i < todos.length; i++) {
        const r = todos[i]
        const st = String(r.getString('status') || '')
        if (st === 'acima') {
          acima++
          somaDiferenca += Number(r.get('diferenca_valor') || 0)
        }
        if (r.getBool('alarme') && !r.getBool('resolvido')) {
          alarmes.push({
            id: r.id,
            os: r.getString('order_code') || '',
            quando: String(r.getString('paid_at') || ''),
            valor: Number(r.get('amount') || 0),
            taxa_real: Number(r.get('fee_real') || 0),
            percent_real: Number(r.get('percent_real') || 0),
            percent_esperado: Number(r.get('percent_esperado') || 0),
            diferenca: Number(r.get('diferenca_valor') || 0),
            diferenca_pp: Number(r.get('diferenca_pp') || 0),
            parcelas: Number(r.get('installments') || 1),
            bandeira: r.getString('payment_method') || '',
            mensagem: r.getString('mensagem') || '',
          })
        }
      }
    } catch (_) {}

    return e.json(200, {
      ok: true,
      conferidos: conferidos,
      acima_do_combinado: acima,
      total_pago_a_mais: Math.round(somaDiferenca * 100) / 100,
      alarmes: alarmes,
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/taxas/conferir
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/taxas/conferir',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const recId = String(req.mp_order_rec || '').trim()
    if (!recId) return e.json(400, { ok: false, error: 'mp_order_rec é obrigatório' })

    // ---- configuração ----
    let token = ''
    let tabela = {}
    let tolerancia = 0.05
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        const st = lista[0]
        token = String(st.getString('mp_access_token') || '').trim()
        const txt = String(st.getString('card_fee_table') || '')
        if (txt) {
          try {
            tabela = JSON.parse(txt)
          } catch (_) {
            tabela = {}
          }
        }
        const t = st.get('mp_fee_tolerance_pp')
        if (t !== undefined && t !== null && !isNaN(Number(t)) && Number(t) >= 0)
          tolerancia = Number(t)
      }
    } catch (_) {}

    if (!token) return e.json(400, { ok: false, error: 'Falta o Access Token do Mercado Pago.' })

    // ---- a cobrança no CRM ----
    let rec = null
    try {
      rec = $app.findRecordById('mp_orders', recId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Cobrança não encontrada.' })
    }

    const mpOrderId = String(rec.getString('mp_order_id') || '')
    const metodo = String(rec.getString('method') || '')
    const parcelas = Math.max(1, Number(rec.get('installments') || 1))
    const valor = Math.round(Number(rec.get('amount') || 0) * 100) / 100

    // ---- a taxa combinada, pela modalidade ----
    let pctEsperado = null
    if (metodo === 'debito') {
      if (tabela['1'] !== undefined) pctEsperado = Number(tabela['1'])
    } else if (metodo === 'credito') {
      if (tabela['credito_1'] !== undefined) pctEsperado = Number(tabela['credito_1'])
    } else if (metodo === 'credito_parcelado') {
      if (tabela['credito_' + parcelas] !== undefined)
        pctEsperado = Number(tabela['credito_' + parcelas])
      else if (tabela[String(parcelas)] !== undefined)
        pctEsperado = Number(tabela[String(parcelas)])
    }

    // ---- o pagamento real ----
    let mpPaymentId = String(rec.getString('mp_payment_id') || '')

    if (!mpPaymentId && mpOrderId) {
      try {
        const rOrder = $http.send({
          url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(mpOrderId),
          method: 'GET',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          timeout: 30,
        })
        const dOrder = rOrder.json ? rOrder.json : null
        const pgs =
          dOrder && dOrder.transactions && Array.isArray(dOrder.transactions.payments)
            ? dOrder.transactions.payments
            : []
        if (pgs.length > 0 && pgs[0].id) mpPaymentId = String(pgs[0].id)
      } catch (_) {}
    }

    let pagamento = null
    if (mpPaymentId) {
      try {
        const rPay = $http.send({
          url: 'https://api.mercadopago.com/v1/payments/' + encodeURIComponent(mpPaymentId),
          method: 'GET',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          timeout: 30,
        })
        pagamento = rPay.json ? rPay.json : null
      } catch (_) {
        pagamento = null
      }
    }

    if (!pagamento) {
      return e.json(200, {
        ok: false,
        sem_pagamento: true,
        error: 'Ainda não achei o pagamento no Mercado Pago para conferir a taxa.',
      })
    }

    // ---- taxa REAL: soma dos fee_details cobrados do lojista ----
    let taxaReal = 0
    try {
      const fees = Array.isArray(pagamento.fee_details) ? pagamento.fee_details : []
      for (let i = 0; i < fees.length; i++) {
        const quem = String(fees[i].fee_payer || '')
        if (quem === 'collector' || quem === '') taxaReal += Number(fees[i].amount || 0)
      }
    } catch (_) {}

    taxaReal = Math.round(taxaReal * 100) / 100
    const valorPago = Number(pagamento.transaction_amount || valor || 0)
    const pctReal = valorPago > 0 ? Math.round((taxaReal / valorPago) * 10000) / 100 : 0

    // ---- veredito ----
    let status = 'sem_tabela'
    let alarme = false
    let mensagem = ''
    let diffPp = 0
    let diffValor = 0

    if (pctEsperado === null || pctEsperado === undefined) {
      mensagem =
        'Sem taxa combinada para ' +
        (metodo || 'esta modalidade') +
        (parcelas > 1 ? ' em ' + parcelas + 'x' : '') +
        '. O Mercado Pago cobrou ' +
        pctReal +
        '%.'
    } else {
      diffPp = Math.round((pctReal - pctEsperado) * 100) / 100
      diffValor = Math.round((taxaReal - (valorPago * pctEsperado) / 100) * 100) / 100

      if (diffPp > tolerancia) {
        status = 'acima'
        alarme = true
        mensagem =
          'TAXA ACIMA DO COMBINADO: o Mercado Pago cobrou ' +
          pctReal +
          '% e o combinado era ' +
          pctEsperado +
          '%. Diferença de ' +
          diffPp +
          ' ponto(s) percentual(is) — R$ ' +
          Math.abs(diffValor).toFixed(2) +
          ' a mais nesta venda.'
      } else if (diffPp < -tolerancia) {
        status = 'abaixo'
        mensagem =
          'Cobrou ' +
          pctReal +
          '% contra ' +
          pctEsperado +
          '% combinado. Vale conferir se a tabela está atualizada.'
      } else {
        status = 'ok'
        mensagem = 'Dentro do combinado (' + pctReal + '% contra ' + pctEsperado + '%).'
      }
    }

    // ---- grava a conferência (uma por pagamento) ----
    let auditId = ''
    try {
      const chk = $app.findRecordsByFilter(
        'fee_audits',
        'mp_payment_id = {:pid}',
        'created',
        1,
        0,
        {
          pid: mpPaymentId,
        },
      )
      let linha = chk && chk.length > 0 ? chk[0] : null
      if (!linha) {
        const col = $app.findCollectionByNameOrId('fee_audits')
        linha = new Record(col)
        linha.set('resolvido', false)
      }

      linha.set('source', 'mercadopago')
      linha.set('mp_payment_id', mpPaymentId)
      linha.set('mp_order_id', mpOrderId)
      linha.set('order_code', rec.getString('order_code') || '')
      linha.set('paid_at', String(pagamento.date_approved || new Date().toISOString()))
      linha.set('payment_method', String(pagamento.payment_method_id || ''))
      linha.set('payment_type', String(pagamento.payment_type_id || ''))
      linha.set('installments', Number(pagamento.installments || parcelas))
      linha.set('amount', valorPago)
      linha.set('fee_real', taxaReal)
      linha.set('percent_real', pctReal)
      linha.set('percent_esperado', pctEsperado === null ? -1 : Number(pctEsperado))
      linha.set(
        'fee_esperado',
        pctEsperado === null ? 0 : Math.round(((valorPago * pctEsperado) / 100) * 100) / 100,
      )
      linha.set('diferenca_valor', diffValor)
      linha.set('diferenca_pp', diffPp)
      linha.set('status', status)
      linha.set('alarme', alarme)
      linha.set('mensagem', mensagem)
      linha.set('raw', pagamento)
      try {
        if (rec.getString('order')) linha.set('order', rec.getString('order'))
        linha.set('mp_order_rec', rec.id)
      } catch (_) {}

      $app.save(linha)
      auditId = linha.id
    } catch (eSave) {
      console.log('[FEE-AUDIT-SAVE-ERR]', String(eSave).slice(0, 200))
    }

    try {
      rec.set('fee_real', taxaReal)
      rec.set('percent_real', pctReal)
      rec.set('taxa_auditada', true)
      $app.save(rec)
    } catch (_) {}

    console.log(
      '[FEE-AUDIT]',
      JSON.stringify({
        os: rec.getString('order_code'),
        metodo: metodo,
        parcelas: parcelas,
        esperado: pctEsperado,
        real: pctReal,
        status: status,
        alarme: alarme,
      }),
    )

    return e.json(200, {
      ok: true,
      audit_id: auditId,
      status: status,
      alarme: alarme,
      mensagem: mensagem,
      percent_real: pctReal,
      percent_esperado: pctEsperado,
      taxa_real: taxaReal,
      valor: valorPago,
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/taxas/conferir-lote
// ═══════════════════════════════════════════════════════════════════════════
// Confere em lote. Faz a mesma coisa que /conferir, um por um, sem depender de
// chamar a outra rota por HTTP (hook não chama hook por função; e rota interna
// exigiria o host — aqui a lógica é repetida de propósito).
routerAdd(
  'POST',
  '/backend/v1/mp/taxas/conferir-lote',
  (e) => {
    let token = ''
    let tabela = {}
    let tolerancia = 0.05
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        token = String(lista[0].getString('mp_access_token') || '').trim()
        const txt = String(lista[0].getString('card_fee_table') || '')
        if (txt) {
          try {
            tabela = JSON.parse(txt)
          } catch (_) {
            tabela = {}
          }
        }
        const t = lista[0].get('mp_fee_tolerance_pp')
        if (t !== undefined && t !== null && !isNaN(Number(t)) && Number(t) >= 0)
          tolerancia = Number(t)
      }
    } catch (_) {}

    if (!token) return e.json(400, { ok: false, error: 'Falta o Access Token.' })

    let pendentes = []
    try {
      pendentes = $app.findRecordsByFilter(
        'mp_orders',
        'status = "processed" && taxa_auditada != true',
        '-created',
        25,
        0,
      )
    } catch (_) {
      pendentes = []
    }

    let conferidos = 0
    let alarmes = 0
    let semPagamento = 0
    const detalhes = []

    for (let i = 0; i < pendentes.length; i++) {
      const rec = pendentes[i]
      try {
        const mpOrderId = String(rec.getString('mp_order_id') || '')
        const metodo = String(rec.getString('method') || '')
        const parcelas = Math.max(1, Number(rec.get('installments') || 1))
        const valor = Math.round(Number(rec.get('amount') || 0) * 100) / 100

        let pctEsperado = null
        if (metodo === 'debito' && tabela['1'] !== undefined) pctEsperado = Number(tabela['1'])
        else if (metodo === 'credito' && tabela['credito_1'] !== undefined)
          pctEsperado = Number(tabela['credito_1'])
        else if (metodo === 'credito_parcelado') {
          if (tabela['credito_' + parcelas] !== undefined)
            pctEsperado = Number(tabela['credito_' + parcelas])
          else if (tabela[String(parcelas)] !== undefined)
            pctEsperado = Number(tabela[String(parcelas)])
        }

        let mpPaymentId = String(rec.getString('mp_payment_id') || '')
        if (!mpPaymentId && mpOrderId) {
          const rOrder = $http.send({
            url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(mpOrderId),
            method: 'GET',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            timeout: 25,
          })
          const dOrder = rOrder.json ? rOrder.json : null
          const pgs =
            dOrder && dOrder.transactions && Array.isArray(dOrder.transactions.payments)
              ? dOrder.transactions.payments
              : []
          if (pgs.length > 0 && pgs[0].id) mpPaymentId = String(pgs[0].id)
        }

        if (!mpPaymentId) {
          semPagamento++
          continue
        }

        const rPay = $http.send({
          url: 'https://api.mercadopago.com/v1/payments/' + encodeURIComponent(mpPaymentId),
          method: 'GET',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          timeout: 25,
        })
        const pagamento = rPay.json ? rPay.json : null
        if (!pagamento) {
          semPagamento++
          continue
        }

        let taxaReal = 0
        const fees = Array.isArray(pagamento.fee_details) ? pagamento.fee_details : []
        for (let fi = 0; fi < fees.length; fi++) {
          const quem = String(fees[fi].fee_payer || '')
          if (quem === 'collector' || quem === '') taxaReal += Number(fees[fi].amount || 0)
        }
        taxaReal = Math.round(taxaReal * 100) / 100
        const valorPago = Number(pagamento.transaction_amount || valor || 0)
        const pctReal = valorPago > 0 ? Math.round((taxaReal / valorPago) * 10000) / 100 : 0

        let status = 'sem_tabela'
        let alarme = false
        let mensagem = ''
        let diffPp = 0
        let diffValor = 0

        if (pctEsperado === null) {
          mensagem = 'Sem taxa combinada. Cobrou ' + pctReal + '%.'
        } else {
          diffPp = Math.round((pctReal - pctEsperado) * 100) / 100
          diffValor = Math.round((taxaReal - (valorPago * pctEsperado) / 100) * 100) / 100
          if (diffPp > tolerancia) {
            status = 'acima'
            alarme = true
            mensagem =
              'TAXA ACIMA: cobrou ' +
              pctReal +
              '% contra ' +
              pctEsperado +
              '% combinado (' +
              diffPp +
              ' p.p., R$ ' +
              Math.abs(diffValor).toFixed(2) +
              ' a mais).'
          } else if (diffPp < -tolerancia) {
            status = 'abaixo'
            mensagem = 'Cobrou ' + pctReal + '% contra ' + pctEsperado + '% combinado.'
          } else {
            status = 'ok'
            mensagem = 'Dentro do combinado (' + pctReal + '% x ' + pctEsperado + '%).'
          }
        }

        const chk = $app.findRecordsByFilter(
          'fee_audits',
          'mp_payment_id = {:pid}',
          'created',
          1,
          0,
          { pid: mpPaymentId },
        )
        let linha = chk && chk.length > 0 ? chk[0] : null
        if (!linha) {
          const colFa = $app.findCollectionByNameOrId('fee_audits')
          linha = new Record(colFa)
          linha.set('resolvido', false)
        }

        linha.set('source', 'mercadopago')
        linha.set('mp_payment_id', mpPaymentId)
        linha.set('mp_order_id', mpOrderId)
        linha.set('order_code', rec.getString('order_code') || '')
        linha.set('paid_at', String(pagamento.date_approved || new Date().toISOString()))
        linha.set('payment_method', String(pagamento.payment_method_id || ''))
        linha.set('payment_type', String(pagamento.payment_type_id || ''))
        linha.set('installments', Number(pagamento.installments || parcelas))
        linha.set('amount', valorPago)
        linha.set('fee_real', taxaReal)
        linha.set('percent_real', pctReal)
        linha.set('percent_esperado', pctEsperado === null ? -1 : Number(pctEsperado))
        linha.set(
          'fee_esperado',
          pctEsperado === null ? 0 : Math.round(((valorPago * pctEsperado) / 100) * 100) / 100,
        )
        linha.set('diferenca_valor', diffValor)
        linha.set('diferenca_pp', diffPp)
        linha.set('status', status)
        linha.set('alarme', alarme)
        linha.set('mensagem', mensagem)
        linha.set('raw', pagamento)
        try {
          if (rec.getString('order')) linha.set('order', rec.getString('order'))
          linha.set('mp_order_rec', rec.id)
        } catch (_) {}
        $app.save(linha)

        try {
          rec.set('fee_real', taxaReal)
          rec.set('percent_real', pctReal)
          rec.set('taxa_auditada', true)
          $app.save(rec)
        } catch (_) {}

        conferidos++
        if (alarme) alarmes++
        detalhes.push({
          os: rec.getString('order_code'),
          real: pctReal,
          esperado: pctEsperado,
          status: status,
        })
      } catch (eItem) {
        console.log('[FEE-LOTE-ITEM-ERR]', String(eItem).slice(0, 160))
      }
    }

    console.log(
      '[FEE-AUDIT-LOTE]',
      JSON.stringify({ conferidos: conferidos, alarmes: alarmes, sem_pagamento: semPagamento }),
    )

    return e.json(200, {
      ok: true,
      conferidos: conferidos,
      alarmes: alarmes,
      sem_pagamento: semPagamento,
      detalhes: detalhes,
      message:
        'Conferidas ' +
        conferidos +
        ' cobrança(s).' +
        (alarmes > 0 ? ' ' + alarmes + ' com taxa ACIMA do combinado.' : ''),
    })
  },
  $apis.requireAuth(),
)

// ═══════════════════════════════════════════════════════════════════════════
// POST /backend/v1/mp/taxas/resolver
// ═══════════════════════════════════════════════════════════════════════════
routerAdd(
  'POST',
  '/backend/v1/mp/taxas/resolver',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const id = String(req.audit_id || '').trim()
    if (!id) return e.json(400, { ok: false, error: 'audit_id é obrigatório' })

    try {
      const r = $app.findRecordById('fee_audits', id)
      r.set('resolvido', true)
      r.set('alarme', false)
      r.set('resolvido_nota', String(req.nota || '').slice(0, 500))
      $app.save(r)
      console.log('[FEE-AUDIT-RESOLVIDO]', JSON.stringify({ id: id }))
      return e.json(200, { ok: true })
    } catch (err) {
      return e.json(404, { ok: false, error: 'Conferência não encontrada.' })
    }
  },
  $apis.requireAuth(),
)
