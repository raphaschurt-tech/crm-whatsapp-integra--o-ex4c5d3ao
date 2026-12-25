// DESATIVADO em 25/12/2026 — mesmo motivo da zz_tokenconf: chave fixa no
// codigo. Esta rota montava e devolvia a DPS (o XML da nota de servico) de um
// item da fila fiscal, com nome e documento do tomador — dado fiscal de
// cliente — para quem mandasse `?k=dgp-2026-12-24`, senha escrita aqui e
// versionada num repositorio publico.
//
// Stub inerte porque apagar o arquivo NAO desregistra a rota no Skip Cloud.
routerAdd('GET', '/backend/v1/zz/previa', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
