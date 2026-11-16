migrate(
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!records || records.length === 0) {
      console.log('[MIGR-MODELO-TERRA] settings vazio — nada a fazer')
      return
    }
    const rec = records[0]
    const antes = String(rec.get('ai_model') || '').trim()
    rec.set('ai_model', 'gpt-6.1-terra')
    app.save(rec)
    console.log(
      '[MIGR-MODELO-TERRA] ai_model atualizado',
      JSON.stringify({ antes: antes || '(vazio)', depois: 'gpt-6.1-terra' }),
    )
  },
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (records && records.length > 0) {
      records[0].set('ai_model', 'gpt-4o')
      app.save(records[0])
    }
    console.log('[MIGR-MODELO-TERRA] rollback: ai_model de volta para gpt-4o')
  },
)
