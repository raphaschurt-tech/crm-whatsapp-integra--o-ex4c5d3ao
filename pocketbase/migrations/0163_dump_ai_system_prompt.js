migrate(
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!records || records.length === 0) {
      console.log('[PROMPT-DUMP] settings vazio')
      return
    }
    const rec = records[0]
    const texto = String(rec.getString('ai_system_prompt') || '')
    console.log('[PROMPT-DUMP] len=' + texto.length)
    const PEDACO = 700
    for (let i = 0; i < texto.length; i += PEDACO) {
      console.log(
        '[PROMPT-DUMP-' +
          String(Math.floor(i / PEDACO) + 1).padStart(2, '0') +
          '] ' +
          texto.slice(i, i + PEDACO),
      )
    }
  },
  (app) => {
    console.log('[PROMPT-DUMP] rollback sem efeito')
  },
)
