// STUB — rota desativada em 26/12/2026, logo apos o uso.
// Reenfileirou o PED-0011 (2a vez). Rota que mexe na fila fiscal nao fica
// aberta; se precisar de novo, outra rota, com chave nova e autorizacao.
routerAdd('GET', '/backend/v1/reenf2', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
