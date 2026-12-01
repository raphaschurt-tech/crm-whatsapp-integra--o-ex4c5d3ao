// ROTA DESLIGADA — 2026-12-01
// Diagnóstico do anexo do Gmail. Cumpriu o papel: descobriu que o link do
// ARQUIVO é `data.file.s3url` (não `display_url`, que é a página da mensagem no
// Gmail e devolve o HTML do login do Google).
//
// Apagar arquivo não derruba rota no Skip Cloud — só stub 404.
routerAdd('GET', '/backend/v1/zz_att_diag', (e) => {
  return e.json(404, { erro: 'rota desativada' })
})
