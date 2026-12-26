// STUB — rota desativada em 26/12/2026.
//
// Esta rota (`GET /backend/v1/diagfiscal`) existiu por alguns minutos apenas
// para eu ler do backend o motivo da rejeicao do PED-0011, porque eu nao tenho
// acesso a VPS nem a maquina do dono. Cumpriu o papel: o erro era
// "PKCS#12 MAC could not be verified. Invalid password?" — a senha do
// certificado A1 no config.json da VPS esta errada.
//
// LIÇÃO DE 25/12: APAGAR o arquivo do hook NAO remove a rota — ela volta a
// responder no proximo boot do backend, porque o roteador do Skip reconstroi o
// registro a partir do estado que ja subiu. Ja aconteceu com zz_tokenconf e
// zz_previa. Por isso o arquivo fica no repositorio, pequeno e inerte,
// respondendo 404 como qualquer rota que nao existe.
//
// Nao reative nem reescreva este corpo com consulta a colecao.
routerAdd('GET', '/backend/v1/diagfiscal', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
