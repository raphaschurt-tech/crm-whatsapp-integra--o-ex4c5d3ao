// TEMPORARIO — testa a rota /nibo/extrato de ponta a ponta (superusuario).
onBootstrap((e) => {
  e.next()
  try {
    const tok = $secrets.get('PB_SUPERUSER_TOKEN') || ''
    const base = String($secrets.get('PB_INSTANCE_URL') || '').replace(/\/$/, '')
    if (!tok || !base) {
      console.log('[NEXTST] sem superuser url/token')
      return
    }
    const contas = $app.findRecordsByFilter('bank_accounts', 'account_number = "23144-0"', '', 1, 0)
    if (!contas.length) {
      console.log('[NEXTST] conta nao achada')
      return
    }
    const res = $http.send({
      url: base + '/api/collections/bank_accounts/records/' + contas[0].id,
      method: 'GET',
      headers: { Authorization: tok },
      timeout: 20,
    })
    console.log('[NEXTST] api status=' + res.statusCode)

    // chama a rota real
    const r = $http.send({
      url: 'http://127.0.0.1:8090/backend/v1/nibo/extrato',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: tok },
      body: JSON.stringify({ conta: contas[0].id, mes: '2026-12' }),
      timeout: 90,
    })
    console.log(
      '[NEXTST] rota status=' + r.statusCode + ' body=' + JSON.stringify(r.json).slice(0, 900),
    )
  } catch (err) {
    console.log('[NEXTST-ERR] ' + String(err).slice(0, 300))
  }
})
