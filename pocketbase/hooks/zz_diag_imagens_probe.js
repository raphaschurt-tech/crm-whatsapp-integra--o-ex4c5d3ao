// DESATIVADA em 26/11/2026 — a integração de fotos está pronta (campo products.images
// carregado com 1.402 produtos / 1.770 fotos). Apagar o arquivo NÃO desregistra a rota,
// por isso ela é reescrita como stub 404.
routerAdd('GET', '/backend/v1/souis/imagens-probe', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
