// DESATIVADO — rota de diagnostico encerrada. Mantido como stub inerte para
// sobrescrever a versao que ficou viva no backend ao remover o arquivo.
routerAdd('GET', '/backend/v1/ai/dump-prompt', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
