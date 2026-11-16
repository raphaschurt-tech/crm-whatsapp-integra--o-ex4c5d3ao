// DESATIVADO — rota de diagnostico encerrada. Stub inerte para sobrescrever
// a versao que ficou registrada no backend (apagar o arquivo nao desregistra a rota).
routerAdd('GET', '/backend/v1/souis/inspect', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
