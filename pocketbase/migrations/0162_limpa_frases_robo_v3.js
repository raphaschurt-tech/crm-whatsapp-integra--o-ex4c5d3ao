migrate(
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!records || records.length === 0) {
      console.log('[MIGR-PROMPT-TOM3] settings vazio — nada a fazer')
      return
    }
    const rec = records[0]
    const antes = String(rec.getString('ai_system_prompt') || '')
    if (!antes) {
      console.log('[MIGR-PROMPT-TOM3] ai_system_prompt vazio — nada a fazer')
      return
    }
    const depois = antes
      .replace(/CUMPRIMENTE[^.!?]*[.!?]\s*/gi, '')
      .replace(/Cumprimente[^.!?]*[.!?]\s*/gi, '')
      .replace(
        /Voc[êe]\s+[ée]\s+o\s+assistente\s+virtual\s+da\s+RPA\s+AUTO\s+PARTS[^.!?]*[.!?]\s*/gi,
        '',
      )
      .replace(/[Aa]presente-se[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Cc]omo\s+posso\s+(te\s+)?ajudar[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Oo]\s+que\s+(voc[êe]\s+)?(precisa|deseja)\s+(hoje|agora)?[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Ss]e\s+(tiver|precisar)[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Ee]stou\s+[àa]\s+disposi[çc][ãa]o[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Ff]ico\s+[àa]\s+disposi[çc][ãa]o[^.!?]*[.!?]\s*/gi, '')
      .replace(/[Pp]osso\s+ajudar[^.!?]*[.!?]\s*/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    if (depois === antes) {
      console.log(
        '[MIGR-PROMPT-TOM3] nenhuma expressao encontrada — nada alterado',
        JSON.stringify({ lenAntes: antes.length, head: antes.slice(0, 300) }),
      )
      return
    }
    rec.set('ai_system_prompt', depois)
    app.save(rec)
    console.log(
      '[MIGR-PROMPT-TOM3] prompt limpo',
      JSON.stringify({
        lenAntes: antes.length,
        lenDepois: depois.length,
        headDepois: depois.slice(0, 300),
      }),
    )
  },
  (app) => {
    console.log('[MIGR-PROMPT-TOM3] rollback: prompt nao restaurado de proposito')
  },
)
