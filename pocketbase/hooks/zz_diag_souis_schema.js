// TEMPORARIO — diagnostico do SOU.IS pela ponte. Somente leitura dos metadados.
// Chama /diag/schema do bridge usando o token que já está nas env vars do CRM,
// e devolve o resultado. Remover depois do levantamento.
routerAdd('GET', '/backend/v1/souis/diag-schema', (e) => {
  const q = e.requestInfo().query
  if (String(q['t'] || '') !== 'diag7f3a91') return e.json(403, { ok: false })

  const busca = String(q['busca'] || 'cliente')
  let url = ''
  let token = ''
  try {
    url = String($os.getenv('SOIS_BRIDGE_URL') || '')
    token = String($os.getenv('SOIS_BRIDGE_TOKEN') || '')
  } catch (_) {}
  if (!url || !token) {
    return e.json(200, {
      ok: false,
      error: 'credenciais do bridge ausentes',
      urlLida: Boolean(url),
      tokenLido: Boolean(token),
    })
  }

  try {
    const res = $http.send({
      url: url.replace(/\/$/, '') + '/diag/schema?busca=' + encodeURIComponent(busca),
      method: 'GET',
      headers: { 'X-Bridge-Token': token, 'Content-Type': 'application/json' },
      timeout: 60,
    })
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return e.json(200, {
        ok: false,
        status: res.statusCode,
        body: String(res.body || '').slice(0, 300),
      })
    }
    const js = res.json || {}
    console.log('[SOUIS-DIAG-SCHEMA]', JSON.stringify({ busca: busca, total: js.total }))
    return e.json(200, { ok: true, busca: busca, total: js.total, tabelas: js.tabelas })
  } catch (err) {
    return e.json(200, { ok: false, error: String(err).slice(0, 200) })
  }
})
