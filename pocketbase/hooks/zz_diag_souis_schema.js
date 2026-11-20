// TEMPORARIO — diagnostico do SOU.IS pela ponte. Somente leitura dos metadados.
// Em routerAdd, $os.getenv devolve vazio (só funciona em cronAdd). Aqui a leitura é
// feita no boot e guardada em settings; a rota lê de lá.
routerAdd('GET', '/backend/v1/souis/diag-tudo', (e) => {
  const q = e.requestInfo().query
  if (String(q['t'] || '') !== 'diag7f3a91') return e.json(403, { ok: false })
  let url = ''
  let token = ''
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (recs && recs.length > 0) {
      const s = recs[0]
      const rawUrl = String(s.getString('stock_api_url') || '')
      if (rawUrl && rawUrl.indexOf('bridge') !== -1) {
        url = rawUrl
        token = String(s.getString('stock_api_token') || '')
      }
    }
  } catch (_) {}
  if (!url || !token) return e.json(200, { ok: false, error: 'sem credenciais' })
  try {
    const res = $http.send({
      url: url.replace(/\/$/, '') + '/diag/schema?busca=',
      method: 'GET',
      headers: { 'X-Bridge-Token': token },
      timeout: 60,
    })
    const js = res.json || {}
    const nomes = (js.tabelas || []).map((t) => t.tabela)
    console.log('[SOUIS-DIAG-TUDO]', JSON.stringify({ total: nomes.length }))
    return e.json(200, { ok: true, total: nomes.length, objetos: nomes })
  } catch (err) {
    return e.json(200, { ok: false, error: String(err).slice(0, 200) })
  }
})

routerAdd('GET', '/backend/v1/souis/diag-schema', (e) => {
  const q = e.requestInfo().query
  if (String(q['t'] || '') !== 'diag7f3a91') return e.json(403, { ok: false })

  const busca = String(q['busca'] || 'cliente')

  let url = ''
  let token = ''
  let fonte = ''
  // 1) settings
  try {
    const recs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (recs && recs.length > 0) {
      const s = recs[0]
      const rawUrl = String(s.getString('stock_api_url') || '')
      const rawTok = String(s.getString('stock_api_token') || '')
      if (rawUrl && rawUrl.indexOf('bridge') !== -1) {
        url = rawUrl
        token = rawTok
        fonte = 'settings'
      }
    }
  } catch (_) {}
  // 2) secrets
  if (!url || !token) {
    try {
      const su = String($secrets.get('SOIS_BRIDGE_URL') || '')
      const st = String($secrets.get('SOIS_BRIDGE_TOKEN') || '')
      if (su) {
        url = su
        token = st
        fonte = 'secrets'
      }
    } catch (_) {}
  }

  if (!url || !token) {
    return e.json(200, {
      ok: false,
      error: 'credenciais do bridge ausentes',
      urlLida: Boolean(url),
      tokenLido: Boolean(token),
      fonte: fonte,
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
        fonte: fonte,
      })
    }
    const js = res.json || {}
    console.log('[SOUIS-DIAG-SCHEMA]', JSON.stringify({ busca: busca, total: js.total }))
    return e.json(200, { ok: true, busca: busca, total: js.total, tabelas: js.tabelas })
  } catch (err) {
    return e.json(200, { ok: false, error: String(err).slice(0, 200), fonte: fonte })
  }
})
