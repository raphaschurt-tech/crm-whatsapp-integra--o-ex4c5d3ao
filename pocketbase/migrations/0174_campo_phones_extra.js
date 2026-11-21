migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0174] customers nao encontrada:', String(err).slice(0, 150))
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

    // Um cliente pode ter varios numeros: celular do dono, celular da funcionaria,
    // fixo da oficina. phone = principal (celular 9 digito), whatsapp_phone = o do
    // WhatsApp, phones_extra = os demais, separados por ';'.
    // Regra de identificacao: 11 digitos comecando por 9 apos o DDD = celular/WhatsApp;
    // 10 digitos = fixo.
    if (existentes['phones_extra']) {
      console.log('[MIGR-0174] phones_extra ja existia')
      return
    }

    try {
      col.fields.add(new TextField({ name: 'phones_extra', required: false }))
      app.save(col)
      console.log('[MIGR-0174] campo phones_extra criado em customers')
    } catch (e) {
      console.log('[MIGR-0174-ERR]', String(e).slice(0, 150))
    }
  },
  (app) => {
    console.log('[MIGR-0174] rollback: campo mantido de proposito')
  },
)
