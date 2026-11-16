migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('settings')
    } catch (err) {
      console.log('[MIGR-0168] settings nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) {
      console.log('[MIGR-0168] settings nula')
      return
    }

    // 1. Cria o campo (checagem por nome, tolerante)
    let jaTem = false
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name === 'webhook_secret') {
          jaTem = true
          break
        }
      }
    } catch (_) {}
    if (!jaTem) {
      try {
        col.fields.add(new TextField({ name: 'webhook_secret', required: false }))
        app.save(col)
        console.log('[MIGR-0168] campo webhook_secret ADICIONADO')
      } catch (addErr) {
        console.log('[MIGR-0168-ERR] falha ao adicionar campo:', String(addErr).slice(0, 200))
        return
      }
    } else {
      console.log('[MIGR-0168] campo webhook_secret ja existia')
    }

    // 2. Grava um segredo aleatório
    try {
      const recs = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (!recs || recs.length === 0) {
        console.log('[MIGR-0168] settings vazio — segredo nao gravado')
        return
      }
      const rec = recs[0]
      const atual = String(rec.getString('webhook_secret') || '').trim()
      if (atual) {
        console.log('[MIGR-0168] segredo ja existia, mantido. tamanho=' + atual.length)
        return
      }
      const alfa = 'abcdefghijklmnopqrstuvwxyz0123456789'
      let novo = ''
      for (let i = 0; i < 40; i++) {
        novo += alfa.charAt(Math.floor(Math.random() * alfa.length))
      }
      rec.set('webhook_secret', novo)
      app.save(rec)
      console.log(
        '[MIGR-0168] SEGREDO GRAVADO. Copie do painel Configuracoes. inicio=' + novo.slice(0, 6),
      )
    } catch (genErr) {
      console.log('[MIGR-0168-ERR2]', String(genErr).slice(0, 200))
    }
  },
  (app) => {
    console.log('[MIGR-0168] rollback: campo mantido de proposito')
  },
)
