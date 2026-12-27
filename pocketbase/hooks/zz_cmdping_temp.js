// TEMPORARIO — teste de registro de rota. Removido logo apos a verificacao.
routerAdd('POST', '/backend/v1/cmdping', (e) => {
  return e.json(200, { ok: true, pong: true })
})

routerAdd('GET', '/backend/v1/cmdping', (e) => {
  return e.json(200, { ok: true, pong: true, metodo: 'GET' })
})
