// STUB — rota `reenf3` desativada em 26/12/2026, logo apos o uso.
//
// Devolveu o PED-0011 a fila para o ciclo com a versao 0.0.992 do worker.
// Rota que mexe na fila fiscal NAO fica aberta: se alguem descobrisse a chave,
// poderia reenfileirar nota a vontade.
//
// Apagar o arquivo NAO remove a rota (o roteador do Skip reconstroi o registro
// que ja subiu). Por isso o stub respondendo 404.
routerAdd('GET', '/backend/v1/reenf3', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
