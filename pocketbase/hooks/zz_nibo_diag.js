// TEMPORARIO — confere as contas cadastradas e testa o extrato em dezembro.
onBootstrap((e) => {
  e.next()
  try {
    const ba = $app.findRecordsByFilter('bank_accounts', 'id != ""', 'nickname', 200, 0)
    const out = []
    for (let i = 0; i < ba.length; i++) {
      const r = ba[i]
      out.push(
        r.getString('nickname') +
          ' | ' +
          r.getString('agency') +
          ' | ' +
          r.getString('account_number') +
          ' | ' +
          r.getString('account_type') +
          ' | nibo=' +
          (r.getString('nibo_account_id') ? 'sim' : 'nao'),
      )
    }
    console.log('[NBK4] ' + out.length + ' contas :: ' + JSON.stringify(out))

    const token = $secrets.get('NIBO_API_TOKEN') || ''
    const ids = [
      ['Itau 61251-4', '57b83524-febd-4cce-b9c4-74a74ac66d09'],
      ['MercadoPago', '29d36840-a26a-4278-8d2e-e8a85c0e0fa9'],
      ['Sicredi 23144-0', '36304dde-15a1-481d-b4f1-e4d3e4cec034'],
    ]
    for (let k = 0; k < ids.length; k++) {
      const ex = $http.send({
        url:
          'https://api.nibo.com.br/empresas/v1/accounts/' +
          encodeURIComponent(ids[k][1]) +
          '/views/statement?startDate=2026-12-01&endDate=2026-12-23',
        method: 'GET',
        headers: { ApiToken: token },
        timeout: 60,
      })
      const j = ex.json || {}
      const its = j.items || []
      const tipos = {}
      for (let i = 0; i < its.length; i++) tipos[its[i].type] = (tipos[its[i].type] || 0) + 1
      console.log(
        '[NBK4] ' +
          ids[k][0] +
          ' status=' +
          ex.statusCode +
          ' n=' +
          its.length +
          ' ' +
          JSON.stringify(tipos),
      )
      if (its.length > 1)
        console.log('[NBK4] amostra ' + JSON.stringify(its.slice(0, 2)).slice(0, 900))
    }
  } catch (err) {
    console.log('[NBK4-ERR] ' + String(err).slice(0, 200))
  }
})
