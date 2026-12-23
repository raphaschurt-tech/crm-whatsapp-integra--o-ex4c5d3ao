// TEMPORARIO — contas bancarias do CRM x contas do Nibo + amostra do extrato.
onBootstrap((e) => {
  e.next()
  try {
    const ba = $app.findRecordsByFilter('bank_accounts', 'id != ""', 'nickname', 200, 0)
    const lista = []
    for (let i = 0; i < ba.length; i++) {
      const r = ba[i]
      lista.push({
        id: r.id,
        nick: r.getString('nickname'),
        bank: r.getString('bank_name'),
        ag: r.getString('agency'),
        cc: r.getString('account_number'),
        nibo: r.getString('nibo_account_id') || '',
      })
    }
    console.log('[NBK] crm ' + JSON.stringify(lista))

    const st = $app.findFirstRecordByFilter('settings', "id != ''")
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
      bank: a.bank && a.bank.name ? a.bank.name : '',
      ag: a.branchNumber || a.agency || '',
      cc: a.accountNumber || '',
      saldo: a.openBalance,
      tipo: a.type,
    }))
    console.log('[NBK] nibo ' + JSON.stringify(acc).slice(0, 3000))

    const primeiro = (j.items || [])[0]
    if (primeiro) {
      const ex = $http.send({
        url:
          'https://api.nibo.com.br/empresas/v1/accounts/' +
          encodeURIComponent(String(primeiro.id)) +
          '/views/statement?startDate=2026-11-01&endDate=2026-11-30',
        method: 'GET',
        headers: { ApiToken: token },
        timeout: 45,
      })
      const ej = ex.json || {}
      const its = ej.items || []
      console.log('[NBK] extrato status=' + ex.statusCode + ' n=' + its.length)
      console.log('[NBK] extratoAmostra ' + JSON.stringify(its.slice(0, 3)).slice(0, 1500))
    }
  } catch (err) {
    console.log('[NBK-ERR] ' + String(err).slice(0, 300))
  }
})
