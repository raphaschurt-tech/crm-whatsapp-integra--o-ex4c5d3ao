// TEMPORARIO — diagnostico do prompt do banco. Remover depois.
// Protegida por token simples; devolve o ai_system_prompt em pedacos.
routerAdd('GET', '/backend/v1/ai/dump-prompt', (e) => {
  const token = String(e.requestInfo().query['t'] || '')
  if (token !== 'diag7f3a91') {
    return e.json(403, { ok: false })
  }
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!recs || recs.length === 0) {
      return e.json(200, { ok: true, len: 0, texto: '', motivo: 'settings_vazio' })
    }
    const texto = String(recs[0].getString('ai_system_prompt') || '')
    console.log('[PROMPT-DUMP] len=' + texto.length)
    return e.json(200, { ok: true, len: texto.length, texto: texto })
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
})
