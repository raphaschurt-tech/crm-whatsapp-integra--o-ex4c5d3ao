// Rota: POST /backend/v1/orders/enviar-pix
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Quando é Pix, podia deixar um campo para enviar o código Pix... um botão
//    pequeno junto no início da tela na OS. Cliente perguntar qual que é...
//    ou alguém teria que entrar aqui na OS e tem um botão aqui enviar código do
//    Pix, enviar pro cliente já com valor total."
//
// O que faz:
//   1. monta o BR Code (Pix Copia e Cola) do valor da OS, com a chave de
//      recebimento que está em settings.pix_key
//   2. se pedirem envio, manda pelo WhatsApp do CRM (Z-API) e grava a data/hora
//      e o txid na OS
//   3. responde com o código para a tela também mostrar (ele pode copiar)
//
// O BR Code segue o padrão do Banco Central (EMV): o CRC16 é calculado de
// verdade, senão o banco do cliente recusa o código.
routerAdd(
  'POST',
  '/backend/v1/orders/enviar-pix',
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
      return e.json(404, { ok: false, error: 'OS não encontrada: ' + String(err) })
    }

    // ---- dados de recebimento ----
    let chave = ''
    let nome = ''
    let cidade = ''
    try {
      const st = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (st && st.length > 0) {
        chave = String(st[0].getString('pix_key') || '').trim()
        nome = String(st[0].getString('pix_receipt_name') || '').trim()
        cidade = String(st[0].getString('pix_receipt_city') || '').trim()
      }
    } catch (_) {}

    if (!chave) {
      return e.json(400, {
        ok: false,
        error:
          'A chave Pix da empresa ainda não está cadastrada. Configure em Configurações para o código ser gerado.',
        precisa_configurar: true,
      })
    }

    const valor = Math.round(Number(order.get('total') || 0) * 100) / 100
    if (valor <= 0) {
      return e.json(400, { ok: false, error: 'Esta OS está com valor zero — não há Pix a gerar.' })
    }

    // ---- BR Code (EMV) ----
    const campo = (id, txt) => id + String(('00' + String(txt).length).slice(-2)) + String(txt)
    const so = (s, n) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9 ]/g, '')
        .toUpperCase()
        .slice(0, n)

    const txid = ('OS' + (order.getString('code') || orderId))
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 25)
    const conta =
      campo('00', 'br.gov.bcb.pix') +
      campo('01', chave) +
      campo('02', 'OS ' + (order.getString('code') || ''))

    let payload =
      campo('00', '01') +
      campo('26', conta) +
      campo('52', '0000') +
      campo('53', '986') +
      campo('54', valor.toFixed(2)) +
      campo('58', 'BR') +
      campo('59', so(nome || 'RPA AUTO PECAS', 25) || 'RPA AUTO PECAS') +
      campo('60', so(cidade || 'SAO PAULO', 15) || 'SAO PAULO') +
      campo('62', campo('05', txid))

    // CRC16/CCITT-FALSE
    const base = payload + '6304'
    let crc = 0xffff
    for (let i = 0; i < base.length; i++) {
      crc ^= base.charCodeAt(i) << 8
      for (let b = 0; b < 8; b++) {
        crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
      }
    }
    payload = base + ('000' + crc.toString(16).toUpperCase()).slice(-4)

    // ---- envio opcional pelo WhatsApp ----
    let enviado = false
    let erroEnvio = ''
    if (req.send_whatsapp) {
      let telefone = ''
      try {
        if (order.getString('customer_id')) {
          const cust = $app.findRecordById('customers', order.getString('customer_id'))
          telefone = String(cust.getString('whatsapp_phone') || cust.getString('phone') || '')
        }
      } catch (_) {}
      telefone = String(req.phone || telefone).replace(/\D/g, '')
      if (!telefone) {
        erroEnvio = 'Este cliente não tem telefone/WhatsApp cadastrado.'
      } else {
        if (telefone.length === 10 || telefone.length === 11) telefone = '55' + telefone

        let inst = ''
        let tk = ''
        let ct = ''
        try {
          const cfgs = $app.findRecordsByFilter(
            'settings',
            "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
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
          erroEnvio = 'WhatsApp (Z-API) não está configurado.'
        } else {
          const texto =
            'Pix da OS ' +
            (order.getString('code') || '') +
            ' — R$ ' +
            valor.toFixed(2).replace('.', ',') +
            '\n\n' +
            'Pix Copia e Cola:\n' +
            payload +
            '\n\nQualquer coisa é só chamar.'
          try {
            const res = $http.send({
              url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
              body: JSON.stringify({ phone: telefone, message: texto }),
              timeout: 20,
            })
            enviado = res.statusCode >= 200 && res.statusCode < 300
            if (!enviado) erroEnvio = 'Z-API respondeu ' + res.statusCode
          } catch (err) {
            erroEnvio = 'Falha ao enviar: ' + String(err)
          }
        }
      }

      if (enviado) {
        try {
          order.set('pix_sent_at', new Date().toISOString())
          order.set('pix_txid', txid)
          $app.save(order)
        } catch (_) {}
        console.log('[PIX-ENVIADO]', JSON.stringify({ os: order.getString('code'), valor: valor }))
      } else {
        console.log(
          '[PIX-FALHA-ENVIO]',
          JSON.stringify({ os: order.getString('code'), erro: erroEnvio }),
        )
      }
    }

    return e.json(200, {
      ok: true,
      pix: payload,
      valor: valor,
      txid: txid,
      enviado: enviado,
      erro_envio: erroEnvio,
      message: enviado
        ? 'Código Pix enviado no WhatsApp do cliente.'
        : 'Código Pix gerado. ' + (erroEnvio || ''),
    })
  },
  $apis.requireAuth(),
)
