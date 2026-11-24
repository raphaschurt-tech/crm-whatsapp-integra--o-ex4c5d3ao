migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('escalation_outbox')
    } catch (err) {
      console.log('[MIGR-0179] escalation_outbox nao encontrada:', String(err).slice(0, 150))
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

    // ID da mensagem do aviso de escalada enviada ao dono no WhatsApp.
    // Com ele o /r sabe, sem adivinhar, se o texto do dono é RESPOSTA àquele aviso
    // (a Z-API manda referenceMessageId na resposta). Sem isso, qualquer texto dele
    // virava mensagem ao cliente — foi como "Roger é fornecedor" chegou ao fornecedor.
    const novos = ['notice_message_id']
    let criados = 0
    for (let i = 0; i < novos.length; i++) {
      const n = novos[i]
      if (existentes[n]) continue
      try {
        col.fields.add(new TextField({ name: n, required: false }))
        criados++
      } catch (e) {
        console.log('[MIGR-0179-ERR]', n, String(e).slice(0, 120))
      }
    }
    if (criados > 0) {
      app.save(col)
      console.log('[MIGR-0179] campos criados: ' + criados)
    } else {
      console.log('[MIGR-0179] nenhum campo novo')
    }
  },
  (app) => {
    console.log('[MIGR-0179] rollback: campo mantido de proposito')
  },
)
