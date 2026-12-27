// STUB — rota `reenf6` desativada em 27/12/2026, logo apos o uso.
// Devolveu o PED-0011 a fila para o ciclo com a 0.0.1000 (sem grupo IBSCBS).
// Rota que mexe na fila fiscal nao fica aberta. Stub 404.
routerAdd('GET', '/backend/v1/reenf6', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
