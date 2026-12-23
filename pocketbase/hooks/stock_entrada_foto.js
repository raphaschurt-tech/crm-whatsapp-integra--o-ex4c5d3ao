// pocketbase/hooks/stock_entrada_foto.js
//
// FOTO DA OS na sessao de entrada (pedido do Raphael 22/12/2026, noite:
// "pode: B — entrada pela foto da OS, com a trava de duplicidade").
//
// A OS vem FISICA junto com a peca. Ele fotografa, anexa na sessao e a foto
// fica guardada como prova do que chegou. A leitura automatica dos itens NAO
// existe nesta rota: o que o sistema le e o que ele bipa/digita.
//
// JSVM: tudo inline, uma rota por arquivo.
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/foto',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    let sessionId = String(req.session_id || '').trim()
    if (!sessionId) {
      try {
        sessionId = String(e.request.url.query().get('session_id') || '').trim()
      } catch (_) {}
    }
    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })

    let sessao = null
    try {
      sessao = $app.findRecordById('stock_entry_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao de entrada nao encontrada' })
    }

    let arquivos = []
    try {
      arquivos = e.findUploadedFiles('photo') || []
    } catch (_) {
      arquivos = []
    }
    if (!arquivos || arquivos.length === 0) {
      return e.json(400, { ok: false, error: 'Envie a foto no campo photo.' })
    }
    const foto = arquivos[0]
    const nome = String(foto.originalName || 'foto.jpg')
    const tamanho = Number(foto.size || 0)
    if (tamanho > 8 * 1024 * 1024) {
      return e.json(400, { ok: false, error: 'Foto maior que 8 MB. Tire outra mais leve.' })
    }

    try {
      sessao.set('photo', foto)
      sessao.set('photo_at', new Date().toISOString())
      $app.save(sessao)
    } catch (err) {
      console.log('[ENTRADA-FOTO-ERR]', String(err).slice(0, 200))
      return e.json(500, { ok: false, error: String(err) })
    }

    console.log(
      '[ENTRADA-FOTO]',
      JSON.stringify({ sessao: sessionId, arquivo: nome, bytes: tamanho }),
    )
    return e.json(200, {
      ok: true,
      photo: sessao.getString('photo'),
      photo_at: sessao.getString('photo_at'),
      nome: nome,
    })
  },
  $apis.requireAuth(),
)
