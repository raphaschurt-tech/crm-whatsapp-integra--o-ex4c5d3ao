migrate(
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!records || records.length === 0) {
      console.log('[MIGR-MODELO-4O] settings vazio — nada a fazer')
      return
    }
    const rec = records[0]
    const antes = String(rec.get('ai_model') || '').trim()
    rec.set('ai_model', 'gpt-4o')
    app.save(rec)
    console.log(
      '[MIGR-MODELO-4O] ai_model atualizado',
      JSON.stringify({ antes: antes || '(vazio)', depois: 'gpt-4o' }),
    )
  },
  (app) => {
    console.log('[MIGR-MODELO-4O] rollback: ai_model nao restaurado de proposito')
  },
)
