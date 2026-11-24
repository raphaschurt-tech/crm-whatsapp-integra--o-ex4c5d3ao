migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('chat_control')
    } catch (err) {
      console.log('[MIGR-0178] chat_control nao encontrada:', String(err).slice(0, 150))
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

    // Nota curta da última transferência: qual peça o cliente pediu e não tinha preço.
    // Vai no aviso de escalada para o dono saber o que resolver sem abrir a conversa.
    if (!existentes['transfer_note']) {
      try {
        col.fields.add(new TextField({ name: 'transfer_note', required: false }))
        app.save(col)
        console.log('[MIGR-0178] campo transfer_note criado')
      } catch (e) {
        console.log('[MIGR-0178-ERR]', String(e).slice(0, 150))
      }
    } else {
      console.log('[MIGR-0178] transfer_note ja existia')
    }
  },
  (app) => {
    console.log('[MIGR-0178] rollback: campo mantido de proposito')
  },
)
