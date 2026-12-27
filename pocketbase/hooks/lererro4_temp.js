// STUB — rota `lererro4` desativada em 26/12/2026, logo apos o uso.
//
// Leu o erro do ciclo com a 0.0.992: "falha local: unable to get local issuer
// certificate". Causa: o Node nao tem a cadeia da Sefin (faltava o GlobalSign
// Root R46 e o intermediario AC SERPRO AR46), e o sefaz-ssl-ca.pem do worker
// trazia 10 certificados de 2021/2023, tres vencidos, nenhum deles util.
// Corrigido na 0.0.998 com a cadeia embutida no codigo.
//
// Apagar o arquivo NAO remove a rota. Por isso o stub 404.
routerAdd('GET', '/backend/v1/lererro4', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
