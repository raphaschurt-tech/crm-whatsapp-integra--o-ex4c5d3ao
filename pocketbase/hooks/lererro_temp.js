// STUB — rota desativada em 26/12/2026.
routerAdd('GET', '/backend/v1/lererro', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
