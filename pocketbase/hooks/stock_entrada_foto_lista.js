// pocketbase/hooks/stock_entrada_foto_lista.js
//
// ANEXA À ENTRADA a foto que chegou pelo WhatsApp (pedido do Raphael, 22/12/2026):
//   "pode ser assim: quando meu whatsapp ou próprio whatsapp de atendimento
//    captura, e pode deixar disponível até conferência no fechamento depois
//    pode descartar"
//
// A foto fica em `stock_photo_inbox` (guardada pelo hook stock_foto_whatsapp.js
// no instante em que chega). Esta rota LIGA a foto à sessão de entrada
// (`stock_entry_sessions.photo_inbox`) e marca a foto como `usada` — o arquivo
// continua no lugar dele, não é copiado. A limpeza (30 dias) apaga a foto
// depois da conferência do fechamento.
//
// JSVM: tudo inline, uma rota por arquivo.
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/foto-da-lista',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const sessionId = String(req.session_id || '').trim()
    const fotoId = String(req.foto_id || '').trim()
    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })
    if (!fotoId) return e.json(400, { ok: false, error: 'foto_id obrigatorio' })

    let sessao = null
    try {
      sessao = $app.findRecordById('stock_entry_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao de entrada nao encontrada' })
    }
    let inbox = null
    try {
      inbox = $app.findRecordById('stock_photo_inbox', fotoId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Foto não encontrada na lista.' })
    }
    const nomeArquivo = String(inbox.getString('photo') || '').trim()
    if (!nomeArquivo) return e.json(400, { ok: false, error: 'Esta foto está sem arquivo.' })

    try {
      sessao.set('photo_inbox', inbox.id)
      sessao.set('photo_at', new Date().toISOString())
      $app.save(sessao)
    } catch (eSes) {
      return e.json(500, { ok: false, error: 'Erro ao ligar a foto à entrada: ' + String(eSes) })
    }

    try {
      inbox.set('status', 'usada')
      inbox.set('session', sessionId)
      $app.save(inbox)
    } catch (eInb) {
      console.log('[ENTRADA-FOTO-LISTA-STATUS-ERR]', String(eInb).slice(0, 140))
    }

    console.log(
      '[ENTRADA-FOTO-LISTA]',
      JSON.stringify({ sessao: sessionId, foto: inbox.id, arquivo: nomeArquivo }),
    )
    return e.json(200, {
      ok: true,
      foto_id: inbox.id,
      arquivo: nomeArquivo,
      url: '/api/files/stock_photo_inbox/' + inbox.id + '/' + nomeArquivo,
      photo_at: sessao.getString('photo_at'),
    })
  },
  $apis.requireAuth(),
)
