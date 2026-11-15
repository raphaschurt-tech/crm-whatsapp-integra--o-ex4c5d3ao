/// <reference path="../pb_data/types.d.ts" />
//
// 0160 — Remove do settings.ai_system_prompt as frases de cumprimento/apresentação
// ("CUMPRIMENTE o cliente...", "Você é o assistente virtual da RPA AUTO PARTS...",
// "Apresente-se..."), que iam concatenadas ANTES do toneRules no worker e venciam
// na prática o tom de voz novo (bug de 15/11). Preserva TODO o resto do prompt.
// Idempotente.

migrate(
  (app) => {
    const records = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!records || records.length === 0) {
      console.log('[MIGR-PROMPT-SAUDACAO] settings vazio — nada a fazer')
      return
    }
    const rec = records[0]
    const antes = String(rec.getString('ai_system_prompt') || '')
    const original = antes
    const depois = antes
      // frases de cumprimento/apresentação, em qualquer posição
      .replace(/CUMPRIMENTE[^.!?]*[.!?]\s*/gi, '')
      .replace(/Cumprimente[^.!?]*[.!?]\s*/gi, '')
      .replace(
        /Voc[êe]\s+[ée]\s+o\s+assistente\s+virtual\s+da\s+RPA\s+AUTO\s+PARTS[^.!?]*[.!?]\s*/gi,
        '',
      )
      .replace(/[Aa]presente-se[^.!?]*[.!?]\s*/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    if (depois === original) {
      console.log(
        '[MIGR-PROMPT-SAUDACAO] nenhuma frase de saudacao encontrada — nada alterado',
        JSON.stringify({ lenAntes: original.length }),
      )
      return
    }
    rec.set('ai_system_prompt', depois)
    app.save(rec)
    console.log(
      '[MIGR-PROMPT-SAUDACAO] prompt atualizado',
      JSON.stringify({
        lenAntes: original.length,
        lenDepois: depois.length,
        headDepois: depois.slice(0, 200),
      }),
    )
  },
  (app) => {
    // down: não restaura o texto antigo (não guardado); apenas registra
    console.log('[MIGR-PROMPT-SAUDACAO] rollback: prompt nao restaurado de proposito')
  },
)
