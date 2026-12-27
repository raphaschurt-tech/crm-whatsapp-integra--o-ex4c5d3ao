// STUB — rota desativada em 26/12/2026.
//
// Esta rota (`GET /backend/v1/conferirpayload`) existiu por poucos minutos para
// eu conferir o payload do PED-0011 antes de reenfileirar. Resultado: payload
// completo (cTribNac 140101, NBS 120013900, tomador com CNPJ, valor e
// descricao) — a rejeicao nao veio dele, veio da senha do certificado.
//
// LIÇÃO DE 25/12: APAGAR o arquivo do hook NAO remove a rota — ela volta a
// responder porque o roteador do Skip reconstroi o registro que ja subiu. Ja
// aconteceu com zz_tokenconf, zz_previa e com diagfiscal em 26/12. Por isso o
// arquivo fica, inerte, respondendo 404.
//
// Nao reative nem coloque consulta a colecao neste corpo.
routerAdd('GET', '/backend/v1/conferirpayload', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
