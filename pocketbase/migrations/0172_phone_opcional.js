migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (err) {
      console.log('[MIGR-0172] customers nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    // 2.237 clientes do relatorio do SOU.IS nao tem telefone cadastrado.
    // O campo 'phone' era obrigatorio e impedia importar esses registros.
    // Ele continua sendo a chave de vinculo com o WhatsApp: quando o cliente
    // aparecer, o numero entra no cadastro que ja existe.
    let mudou = false
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        const f = campos[i]
        if (f && f.name === 'phone' && f.required) {
          f.required = false
          mudou = true
        }
      }
    } catch (e) {
      console.log('[MIGR-0172-ERR]', String(e).slice(0, 150))
    }

    if (mudou) {
      app.save(col)
      console.log('[MIGR-0172] phone passou a ser opcional em customers')
    } else {
      console.log('[MIGR-0172] phone ja era opcional')
    }
  },
  (app) => {
    console.log('[MIGR-0172] rollback: phone mantido opcional')
  },
)
