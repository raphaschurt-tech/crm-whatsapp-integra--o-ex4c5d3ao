// TEMPORARIO — campos de conta do Nibo (agencia, conta, banco) para cadastrar no CRM.
onBootstrap((e) => {
  e.next()
  try {
    const token = $secrets.get('NIBO_API_TOKEN') || ''
    const res = $http.send({
      url: 'https://api.nibo.com.br/empresas/v1/accounts?$top=100&$orderby=name',
      method: 'GET',
      headers: { ApiToken: token },
      timeout: 40,
    })
    const j = res.json || {}
    const acc = (j.items || []).map((a) => ({
      id: a.id,
      name: a.name,
      bankNumber: a.bankNumber,
      bankAgency: a.bankAgency,
      bankAccount: a.bankAccount,
      dv: a.bankAccountVerificationNumber,
      tipo: a.type,
      saldo: a.openBalance,
      dataSaldo: a.dateOfOpenBalance,
      arquivada: a.isArchived,
    }))
    console.log('[NBK2] ' + JSON.stringify(acc).slice(0, 4000))
  } catch (err) {
    console.log('[NBK2-ERR] ' + String(err).slice(0, 200))
  }
})
