// pocketbase/hooks/stock_foto_whatsapp.js
//
// CAPTA A FOTO QUE CHEGA PELO WHATSAPP (pedido do Raphael, 22/12/2026 23:51):
//   "quando meu whatsapp ou próprio whatsapp de atendimento captura, e pode
//    deixar disponível até conferência no fechamento depois pode descartar"
//
// O link da foto da Z-API EXPIRA (~1 mês: imagem de 18/12 abre, as de outubro
// dão 404). Então a foto é baixada NA HORA em que chega e fica guardada em
// `stock_photo_inbox`. Na tela de Entrada de Estoque ele vê a lista e anexa a
// foto daquela entrada. A limpeza (30 dias) está em stock_foto_whatsapp_limpeza.js.
//
// Só imagem RECEBIDA (fromMe=false): é a foto que alguém manda para o número
// da empresa — o dono pelo celular dele ou o cliente/fornecedor.
//
// JSVM: tudo inline, um hook por arquivo.

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const tipo = String(rec.getString('attachment_type') || '').toLowerCase()
    const fromMe = Boolean(rec.get('fromMe'))
    if (tipo !== 'image') return
    if (fromMe) return // imagem que NÓS mandamos (aviso de férias etc.)

    let url = String(rec.getString('attachment_url') || '').trim()
    if (!url) {
      // quando a URL é maior que 5000 chars o webhook guarda em attachment_data
      const dados = String(rec.getString('attachment_data') || '')
      if (dados.indexOf('http') === 0) url = dados
    }
    if (!url) return

    const messageId = String(rec.getString('messageId') || '').trim()
    if (messageId) {
      try {
        const ja = $app.findRecordsByFilter(
          'stock_photo_inbox',
          'message_id = {:m}',
          '-created',
          1,
          0,
          { m: messageId },
        )
        if (ja && ja.length > 0) return
      } catch (_) {}
    }

    // Campos json no JSVM: get() devolve bytes — ler por getString() e parsear.
    // (Testado 22/12: com get() o phone veio vazio.)
    let phone = ''
    try {
      const s = String(rec.getString('phone') || '')
      if (s.indexOf('{') === 0) {
        const j = JSON.parse(s)
        phone = String((j && (j.phone || j.number || j.id || j.chatId)) || '')
      } else {
        phone = s
      }
    } catch (_) {}
    phone = phone.replace(/\D/g, '')

    let legenda = ''
    try {
      const s = String(rec.getString('text') || '')
      if (s.indexOf('{') === 0) {
        const j = JSON.parse(s)
        legenda = String((j && (j.message || j.caption)) || '')
      } else {
        legenda = s
      }
    } catch (_) {}
    legenda = legenda
      .replace('[FOTO RECEBIDA] o cliente enviou uma imagem', '')
      .trim()
      .slice(0, 500)

    // baixa na hora (Go faz o download; o binário não passa pelo JS)
    let arquivo = null
    try {
      arquivo = $filesystem.fileFromURL(url, 40)
    } catch (eDl) {
      console.log('[FOTO-WHATSAPP-DOWNLOAD-ERR]', String(eDl).slice(0, 160))
      arquivo = null
    }
    if (!arquivo || !arquivo.size || arquivo.size === 0) {
      console.log('[FOTO-WHATSAPP-VAZIA]', JSON.stringify({ messageId: messageId }))
      return
    }

    const col = $app.findCollectionByNameOrId('stock_photo_inbox')
    const novo = new Record(col)
    novo.set('photo', arquivo)
    novo.set('message_id', messageId)
    novo.set('phone', phone)
    novo.set('from_me', false)
    novo.set('caption', legenda)
    novo.set('received_at', String(rec.get('created') || new Date().toISOString()))
    novo.set('status', 'disponivel')
    novo.set('source_url', url.slice(0, 400))
    $app.save(novo)

    console.log(
      '[FOTO-WHATSAPP-GUARDADA]',
      JSON.stringify({ id: novo.id, bytes: arquivo.size || 0, phone: phone.slice(-4) }),
    )
  } catch (err) {
    console.log('[FOTO-WHATSAPP-ERR]', String(err).slice(0, 200))
  } finally {
    e.next()
  }
}, 'webhook_received')
