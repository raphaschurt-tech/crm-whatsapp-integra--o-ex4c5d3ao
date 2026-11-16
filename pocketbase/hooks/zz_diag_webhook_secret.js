// TEMPORARIO — devolve o webhook_secret para configurar no painel da Z-API.
// Remover/neutralizar assim que o dono configurar o header.
routerAdd('GET', '/backend/v1/admin/webhook-secret', (e) => {
  if (String(e.requestInfo().query['t'] || '') !== 'diag7f3a91') {
    return e.json(403, { ok: false })
  }
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (!recs || recs.length === 0) return e.json(200, { ok: false, error: 'settings vazio' })
    const seg = String(recs[0].getString('webhook_secret') || '')
    return e.json(200, { ok: true, webhook_secret: seg, tamanho: seg.length })
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
})
