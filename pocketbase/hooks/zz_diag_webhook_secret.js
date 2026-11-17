// DESATIVADO — segredo já entregue ao dono. Stub inerte para sobrescrever a rota.
routerAdd('GET', '/backend/v1/admin/webhook-secret', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
