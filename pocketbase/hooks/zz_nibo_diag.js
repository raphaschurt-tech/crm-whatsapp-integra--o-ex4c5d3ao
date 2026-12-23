// TEMPORARIO — amostra do extrato do Nibo numa conta com movimento.
onBootstrap((e) => {
  e.next()
  try {
    const token = $secrets.get('NIBO_API_TOKEN') || ''
    const id = '57b83524-febd-4cce-b9c4-74a74ac66d09' // Itau 61251-4
    const ex = $http.send({
      url:
        'https://api.nibo.com.br/empresas/v1/accounts/' +
        encodeURIComponent(id) +
        '/views/statement?startDate=2026-11-01&endDate=2026-11-30',
      method: 'GET',
      headers: { ApiToken: token },
      timeout: 60,
    })
    const j = ex.json || {}
    const its = j.items || []
    const tipos = {}
    for (let i = 0; i < its.length; i++) {
      tipos[its[i].type] = (tipos[its[i].type] || 0) + 1
    }
    console.log(
      '[NEXT] status=' + ex.statusCode + ' n=' + its.length + ' tipos=' + JSON.stringify(tipos),
    )
    console.log('[NEXT] amostra ' + JSON.stringify(its.slice(0, 4)).slice(0, 1800))
    console.log('[NEXT] chaves ' + JSON.stringify(Object.keys(its[0] || {})))
  } catch (err) {
    console.log('[NEXT-ERR] ' + String(err).slice(0, 200))
  }
})
