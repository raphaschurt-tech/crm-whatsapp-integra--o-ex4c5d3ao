migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0173] customers nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    const existentes = {}
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name) existentes[campos[i].name] = true
      }
    } catch (_) {}

    // Uma empresa pode ter telefone fixo no ERP e celular no WhatsApp.
    // Separar os dois evita que o mesmo cliente vire dois cadastros e
    // permite que o sync do WhatsApp encontre o cadastro oficial pelo celular.
    if (existentes['whatsapp_phone']) {
      console.log('[MIGR-0173] whatsapp_phone ja existia')
      return
    }

    try {
      col.fields.add(new TextField({ name: 'whatsapp_phone', required: false }))
      app.save(col)
      console.log('[MIGR-0173] campo whatsapp_phone criado em customers')
    } catch (e) {
      console.log('[MIGR-0173-ERR]', String(e).slice(0, 150))
    }
  },
  (app) => {
    console.log('[MIGR-0173] rollback: campo mantido de proposito')
  },
)
