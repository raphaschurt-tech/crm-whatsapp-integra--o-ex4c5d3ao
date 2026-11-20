// DESATIVADO — levantamento concluído em 20/11. Stub inerte para sobrescrever as rotas.
routerAdd('GET', '/backend/v1/souis/diag-schema', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})

routerAdd('GET', '/backend/v1/souis/diag-tudo', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
