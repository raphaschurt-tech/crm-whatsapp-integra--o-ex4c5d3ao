migrate(
  (app) => {
    // 1. Garante o campo webhook_secret na coleção settings
    try {
      const settingsCol = app.findCollectionByNameOrId('settings')
      let existe = false
      try {
        settingsCol.fields.getByName('webhook_secret')
        existe = true
      } catch (_) {
        existe = false
      }
      if (!existe) {
        settingsCol.fields.add(new TextField({ name: 'webhook_secret', required: false }))
        app.save(settingsCol)
        console.log('[MIGR-WEBHOOK-SECRET] campo webhook_secret criado em settings')
      } else {
        console.log('[MIGR-WEBHOOK-SECRET] campo webhook_secret ja existia')
      }
    } catch (colErr) {
      console.log('[MIGR-WEBHOOK-SECRET-ERR]', String(colErr).slice(0, 200))
      return
    }

    // 2. Gera e grava um segredo aleatório, se ainda não houver
    try {
      const recs = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (!recs || recs.length === 0) {
        console.log('[MIGR-WEBHOOK-SECRET] settings vazio — segredo nao gravado')
        return
      }
      const rec = recs[0]
      const atual = String(rec.getString('webhook_secret') || '').trim()
      if (atual) {
        console.log('[MIGR-WEBHOOK-SECRET] segredo ja existia — mantido')
        return
      }
      const alfabeto = 'abcdefghijklmnopqrstuvwxyz0123456789'
      let novo = ''
      for (let i = 0; i < 40; i++) {
        novo += alfabeto.charAt(Math.floor(Math.random() * alfabeto.length))
      }
      rec.set('webhook_secret', novo)
      app.save(rec)
      console.log(
        '[MIGR-WEBHOOK-SECRET] segredo gerado (guarde no painel da Z-API). Prefiro nao imprimir o valor inteiro.',
        JSON.stringify({ tamanho: novo.length, inicio: novo.slice(0, 6) + '...' }),
      )
    } catch (genErr) {
      console.log('[MIGR-WEBHOOK-SECRET-ERR2]', String(genErr).slice(0, 200))
    }
  },
  (app) => {
    console.log('[MIGR-WEBHOOK-SECRET] rollback: campo mantido de proposito')
  },
)
