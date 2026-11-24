migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('settings')
    } catch (err) {
      console.log('[MIGR-0180] settings nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    let existentes = {}
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name) existentes[campos[i].name] = true
      }
    } catch (_) {}

    if (!existentes['ai_auto_close_silent']) {
      try {
        col.fields.add(new BoolField({ name: 'ai_auto_close_silent', required: false }))
        app.save(col)
        console.log('[MIGR-0180] campo ai_auto_close_silent criado')
      } catch (e) {
        console.log('[MIGR-0180-ERR]', String(e).slice(0, 150))
      }
    } else {
      console.log('[MIGR-0180] ai_auto_close_silent ja existia')
    }

    // Liga o encerramento silencioso: a IA retoma o atendimento sem avisar o cliente.
    // Decisao do dono (24/11): o cliente nao precisa saber que "uma maquina encerrou";
    // ele ja recebia "Atendimento encerrado por inatividade" no meio de uma conversa real.
    try {
      const list = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (list && list.length > 0) {
        const rec = list[0]
        rec.set('ai_auto_close_silent', true)
        app.save(rec)
        console.log('[MIGR-0180] ai_auto_close_silent = true')
      }
    } catch (e) {
      console.log('[MIGR-0180-ERR] set', String(e).slice(0, 150))
    }
  },
  (app) => {
    console.log('[MIGR-0180] rollback: campo mantido de proposito')
  },
)
