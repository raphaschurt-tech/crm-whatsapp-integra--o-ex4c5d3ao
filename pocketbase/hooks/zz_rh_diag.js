// ROTA DESLIGADA (2026-12-01)
// Este era o diagnóstico temporário dos anexos do Gmail. Cumpriu o papel:
// mostrou que o conector devolve os arquivos em `attachmentList` (não em
// payload.parts) e que o download vem por `display_url` (não em base64).
//
// Apagar o arquivo NÃO derruba a rota no Skip Cloud — ela continua viva em
// produção depois do publish. O único jeito de matar é reescrever como stub,
// que é o que este arquivo faz agora.
routerAdd('GET', '/backend/v1/zz_rh_diag', (e) => {
  return e.json(404, { erro: 'rota desativada' })
})
