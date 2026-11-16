// TEMPORARIO — inspeciona as linhas cruas da view do SOU.IS para SKUs específicos.
routerAdd('GET', '/backend/v1/souis/inspect', (e) => {
  const q = e.requestInfo().query
  if (String(q['t'] || '') !== 'diag7f3a91') return e.json(403, { ok: false })
  const alvo = String(q['skus'] || '3948,2986,5504,8364')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s)

  let url = ''
  let token = ''
  try {
    url = String($os.getenv('SOIS_BRIDGE_URL') || '')
    token = String($os.getenv('SOIS_BRIDGE_TOKEN') || '')
  } catch (envErr) {
    return e.json(500, { ok: false, error: String(envErr) })
  }
  if (!url || !token) {
    return e.json(200, {
      ok: false,
      error: 'credenciais ausentes',
      url: Boolean(url),
      token: Boolean(token),
    })
  }

  let rows = []
  try {
    const res = $http.send({
      url: url.replace(/\/$/, '') + '/produtos/all',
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
    rows = js.produtos || js.items || js.data || (Array.isArray(js) ? js : [])
  } catch (httpErr) {
    return e.json(200, { ok: false, error: String(httpErr) })
  }

  const achados = []
  const nomesColunas = {}
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {}
    const cod = String(r.COD_PROD || r.cod_prod || r.sku || '').trim()
    if (alvo.indexOf(cod) === -1) continue
    for (const k in r) {
      if (Object.prototype.hasOwnProperty.call(r, k)) nomesColunas[k] = true
    }
    achados.push({
      cod: cod,
      nome: String(r.NOME_PROD || r.nome_prod || '').slice(0, 60),
      PRECO: r.PRECO,
      LISTA_PRECO: r.lista_preco !== undefined ? r.lista_preco : r.LISTA_PRECO,
      tabela: r.tabela,
      saldo: r.saldo_prod,
    })
  }
  console.log(
    '[SOUIS-INSPECT]',
    JSON.stringify({ pedidos: alvo, linhas: rows.length, achados: achados.length }),
  )
  return e.json(200, {
    ok: true,
    totalLinhas: rows.length,
    colunas: Object.keys(nomesColunas),
    achados: achados,
  })
})
