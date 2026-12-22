migrate(
  (app) => {
    // 0245 — chave de PAUSA do SOU.IS (pedido do Raphael, 22/12/2026).
    //
    // Ele pediu para desligar a comunicacao com o SOU.IS para o que o CRM
    // comecar a ser alterado a mao (endereco/estoque) nao ser sobrescrito
    // pelo sync — mas de forma REVERSIVEL: "se a gente precisasse retornar,
    // nao perderia nada e poderia voltar normalmente".
    //
    // Por isso e uma CHAVE em settings, nao apagar token nem URL:
    //   souis_sync_paused = true  -> sync automático e rotas param, nada e escrito
    //   souis_sync_paused = false -> volta ao comportamento anterior, sem reconfigurar nada
    const settingsCol = app.findCollectionByNameOrId('settings')
    let changed = false
    if (!settingsCol.fields.getByName('souis_sync_paused')) {
      settingsCol.fields.add(new BoolField({ name: 'souis_sync_paused' }))
      changed = true
    }
    if (!settingsCol.fields.getByName('souis_sync_paused_at')) {
      settingsCol.fields.add(new TextField({ name: 'souis_sync_paused_at' }))
      changed = true
    }
    if (changed) app.save(settingsCol)

    // Liga a pausa agora (o dono pediu para desligar nesta data)
    try {
      const s = app.findFirstRecordByFilter('settings', "id != ''")
      if (s) {
        s.set('souis_sync_paused', true)
        s.set('souis_sync_paused_at', new Date().toISOString())
        app.save(s)
      }
    } catch (_) {}
  },
  (app) => {
    try {
      const settingsCol = app.findCollectionByNameOrId('settings')
      if (settingsCol.fields.getByName('souis_sync_paused')) {
        settingsCol.fields.removeByName('souis_sync_paused')
      }
      if (settingsCol.fields.getByName('souis_sync_paused_at')) {
        settingsCol.fields.removeByName('souis_sync_paused_at')
      }
      app.save(settingsCol)
    } catch (_) {}
  },
)
