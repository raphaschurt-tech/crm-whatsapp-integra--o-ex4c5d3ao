// STUB — rota desativada em 26/12/2026, logo apos o uso.
//
// Esta rota (`GET /backend/v1/reenfileirar`) devolveu o PED-0011 a fila,
// autorizada pelo dono as 22:52 ("pode reenfileirar"). Resultado: item voltou
// para `pendente`, NFS-e n 4 serie 2, mesmo payload, tentativas 0.
//
// Uma rota capaz de mexer na fila fiscal NAO fica aberta no repositorio: se
// alguem descobrisse a chave, poderia reenfileirar nota a vontade. Se um dia
// precisar de novo, escreva outra, com chave nova e autorizacao do dono.
//
// LIÇÃO DE 25/12: apagar o arquivo NAO remove a rota (o roteador do Skip
// reconstroi o registro que ja subiu). Por isso fica o stub respondendo 404.
routerAdd('GET', '/backend/v1/reenfileirar', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
