// Rota AUTENTICADA: POST /backend/v1/orders/avisar-pronto
//
// PEDIDO DO RAPHAEL (06/12/2026, voz):
//   "qualquer OS... pum, mando a pessoa pelo nome. O, boa tarde, seu servico
//    aqui na RPA ficou pronto. E ai manda o horario de funcionamento... e manda
//    tambem o link de pagamento, dependendo da forma que for."
//
// Body: { order_id, enviar_link?: bool, telefone?: string, enviar?: bool }
//   sem enviar  -> so devolve a previa (a tela mostra antes de mandar)
//   enviar=true -> manda pelo WhatsApp do CRM (Z-API)
routerAdd(
  'POST',
  '/backend/v1/orders/avisar-pronto',
  (e) => {
    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const orderId = String(body.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { ok: false, error: 'OS nao encontrada' })
    }

    const codigo = order.getString('code') || ''
    if (order.getString('commercial_status') === 'cancelado') {
      return e.json(400, { ok: false, error: 'Esta OS esta cancelada.' })
    }

    // ---------------- cliente e telefone ----------------
    const customerId = order.getString('customer_id')
    let nomeCliente = order.getString('client_name') || 'Cliente'
    let telefone = String(body.telefone || '').replace(/\D/g, '')
    let apelido = ''
    if (customerId) {
      try {
        const c = $app.findRecordById('customers', customerId)
        nomeCliente = c.getString('name') || nomeCliente
        apelido = c.getString('contact_name') || ''
        if (!telefone) {
          telefone = String(c.getString('whatsapp_phone') || c.getString('phone') || '').replace(
            /\D/g,
            '',
          )
        }
      } catch (_) {}
    }
    if (!telefone) {
      return e.json(400, {
        ok: false,
        error: 'Este cliente nao tem WhatsApp cadastrado. Informe o telefone.',
        precisa_telefone: true,
      })
    }
    if (telefone.length === 10 || telefone.length === 11) telefone = '55' + telefone

    const primeiroNome =
      String(apelido || nomeCliente)
        .trim()
        .split(' ')[0] || 'Cliente'

    // cumprimento pela hora de BRASILIA (UTC-3)
    const horaBr = (new Date().getUTCHours() + 21) % 24
    let cumprimento = 'Boa noite'
    if (horaBr >= 5 && horaBr < 12) cumprimento = 'Bom dia'
    else if (horaBr >= 12 && horaBr < 18) cumprimento = 'Boa tarde'

    // ---------------- o que foi feito ----------------
    const linhas = []
    try {
      const itens = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 100, 0, {
        o: orderId,
      })
      for (let i = 0; i < itens.length; i++) {
        const it = itens[i]
        const tipo = String(it.getString('item_type') || 'produto') || 'produto'
        const qtd = Number(it.get('quantity_ordered') || 1)
        if (tipo === 'servico') {
          const nome = String(it.getString('service_description') || it.getString('name') || '')
          if (nome) linhas.push('- ' + nome)
        } else {
          const nome = String(it.getString('name') || '')
          if (nome) linhas.push('- ' + qtd + 'x ' + nome)
        }
      }
    } catch (_) {}

    const pago =
      order.getString('financial_status') === 'pago' ||
      String(order.getString('payment_confirmed_at') || '').length > 0

    // link de pagamento, so quando faz sentido
    let linkPagamento = ''
    const querLink = body.enviar_link === undefined ? !pago : Boolean(body.enviar_link)
    if (querLink && !pago) {
      const quoteId = order.getString('quote_id')
      if (quoteId) {
        try {
          const q = $app.findRecordById('quotes', quoteId)
          const token = q.getString('payment_token')
          if (token) {
            let base = ''
            try {
              base = String($secrets.get('SITE_URL') || '')
            } catch (_) {}
            if (!base) base = 'https://crm-whatsapp-integracao-aee3e.goskip.app'
            linkPagamento = base.replace(/\/$/, '') + '/orcamento/' + token
          }
        } catch (_) {}
      }
    }

    // ---------------- mensagem ----------------
    let texto = cumprimento + ', ' + primeiroNome + '! Tudo bem?\n\n'
    texto += 'Seu servico aqui na RPA ficou pronto!\n'
    if (linhas.length > 0) texto += '\n' + linhas.join('\n') + '\n'
    texto += '\nOS: ' + codigo + '\n'
    const veiculo = order.getString('vehicle')
    if (veiculo) texto += 'Veiculo: ' + veiculo + '\n'
    texto += '\nEstamos na Rua Dinieper, 159 - Vila Ipojuca, Lapa.'
    texto += '\nAtendimento de segunda a sexta, das 8h as 12h e das 13h as 17h45.'
    texto += '\nFechamos para o almoco das 12h as 13h.'
    if (linkPagamento) {
      texto += '\n\nSe preferir adiantar o pagamento, e so tocar aqui:\n' + linkPagamento
    } else if (pago) {
      texto += '\n\nPagamento ja confirmado. Obrigado!'
    }
    texto += '\n\nQualquer coisa e so chamar. Obrigado!'

    if (!body.enviar) {
      return e.json(200, {
        ok: true,
        previa: texto,
        telefone: telefone,
        link: linkPagamento,
        pago: pago,
        nome: primeiroNome,
      })
    }

    // ---------------- envio pelo WhatsApp do CRM ----------------
    let inst = ''
    let tk = ''
    let ct = ''
    try {
      const cfgs = $app.findRecordsByFilter(
        'settings',
        "zapi_instance_id != '' && zapi_token != ''",
        '-created',
        1,
        0,
      )
      if (cfgs && cfgs.length > 0) {
        inst = String(cfgs[0].getString('zapi_instance_id') || '')
        tk = String(cfgs[0].getString('zapi_token') || '')
        ct = String(cfgs[0].getString('zapi_client_token') || '')
      }
    } catch (_) {}

    if (!inst || !tk) {
      return e.json(400, {
        ok: false,
        error: 'O WhatsApp do CRM nao esta configurado (Z-API).',
        previa: texto,
      })
    }

    let enviado = false
    let erro = ''
    try {
      const res = $http.send({
        url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
        body: JSON.stringify({ phone: telefone, message: texto }),
        timeout: 20,
      })
      enviado = res.statusCode >= 200 && res.statusCode < 300
      if (!enviado) erro = 'Z-API respondeu ' + res.statusCode
    } catch (err) {
      erro = 'Falha ao enviar: ' + String(err)
    }

    if (enviado) {
      try {
        order.set('ready_notified_at', new Date().toISOString())
        $app.save(order)
      } catch (_) {}
      console.log('[OS-AVISO-PRONTO]', JSON.stringify({ os: codigo, telefone: telefone }))
    } else {
      console.log('[OS-AVISO-PRONTO-FALHA]', JSON.stringify({ os: codigo, erro: erro }))
    }

    return e.json(200, {
      ok: enviado,
      enviado: enviado,
      erro: erro,
      telefone: telefone,
      previa: texto,
      message: enviado
        ? 'Aviso enviado no WhatsApp de ' + primeiroNome + '.'
        : 'Nao consegui enviar: ' + erro,
    })
  },
  $apis.requireAuth(),
)
