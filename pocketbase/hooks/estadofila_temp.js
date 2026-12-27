// STUB — rota `estadofila` desativada em 26/12/2026, logo apos o uso.
//
// Serviu para conferir o estado da fila antes e depois de reenfileirar o
// PED-0011. Rota que le a fila fiscal nao fica aberta.
//
// Apagar o arquivo NAO remove a rota (o roteador do Skip reconstroi o registro
// que ja subiu). Por isso o stub respondendo 404.
routerAdd('GET', '/backend/v1/estadofila', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
