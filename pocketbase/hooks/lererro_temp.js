// STUB — rota desativada em 26/12/2026, logo apos o uso.
//
// Leu o motivo da falha do envio a Sefin: "falha local: Unsupported PKCS12 PFX
// data". O .pfx exportado pelo Windows usa criptografia que o OpenSSL do Node
// nao abre; o node-forge (JS puro) abre. Correcao aplicada em fiscalModule.js.
//
// LIÇÃO DE 25/12: apagar o arquivo NAO remove a rota. Por isso o stub 404.
routerAdd('GET', '/backend/v1/lererro', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
