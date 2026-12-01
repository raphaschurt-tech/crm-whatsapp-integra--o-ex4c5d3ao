// ROTA DESLIGADA — 2026-12-01
// Diagnóstico do download binário do anexo. Resultado: `$filesystem.fileFromURL`
// preserva os bytes (107.891 bytes, texto legível), enquanto `$http.send` +
// remontagem no JS destruía 45% do arquivo.
// Apagar arquivo não derruba rota no Skip Cloud — só stub 404.
routerAdd('GET', '/backend/v1/zz_bytes_diag', (e) => {
  return e.json(404, { erro: 'rota desativada' })
})
