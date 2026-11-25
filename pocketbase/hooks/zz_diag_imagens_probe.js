// TEMPORÁRIO — sonda de leitura da view VW_PRODUTO_IMAGENS pelo bridge SOU.IS.
// Desligar (stub 404) assim que a integração de fotos estiver provada.
// O token do bridge é lido de settings no servidor e NÃO é devolvido na resposta.
routerAdd('GET', '/backend/v1/souis/imagens-probe', (e) => {
  const DIAG_TOKEN = 'diag7f3a91'
  const given = String(e.request.url.query().get('token') || '')
  if (given !== DIAG_TOKEN) {
    return e.json(404, { ok: false, motivo: 'rota_desativada' })
  }

  function cut(v) {
    const s = typeof v === 'string' ? v : JSON.stringify(v)
    if (!s) return ''
    return s.length > 1200 ? s.substring(0, 1200) + '...' : s
  }

  let bridgeUrl = ''
  let bridgeToken = ''
  try {
    const setting = $app.findFirstRecordByFilter('settings', "id != ''")
    if (setting) {
      const rawUrl = setting.getString('stock_api_url')
      const rawToken = setting.getString('stock_api_token')
      if (rawUrl && !rawUrl.trim().startsWith('{')) bridgeUrl = rawUrl.trim()
      if (rawToken) bridgeToken = rawToken.trim()
    }
  } catch (errS) {
    return e.json(200, { ok: false, etapa: 'settings', erro: cut(errS) })
  }

  bridgeUrl = bridgeUrl.replace(/\/+$/, '')
  if (!bridgeUrl) return e.json(200, { ok: false, etapa: 'settings', erro: 'stock_api_url vazia' })

  const headers = { 'Content-Type': 'application/json' }
  if (bridgeToken) headers['X-Bridge-Token'] = bridgeToken

  function call(path) {
    try {
      const res = $http.send({
        url: bridgeUrl + path,
        method: 'GET',
        headers: headers,
        timeout: 60,
      })
      return {
        status: res.statusCode,
        body: cut(res.body),
        json: res.json || null,
      }
    } catch (err) {
      return { status: 0, body: 'ERRO: ' + String(err), json: null }
    }
  }

  const schema = call('/diag/schema?busca=IMAGENS')
  const amostra = call('/diag/amostra?tabela=VW_PRODUTO_IMAGENS&linhas=5')

  let contagem = null
  const todas = call('/diag/amostra?tabela=VW_PRODUTO_IMAGENS&linhas=50')
  if (todas.json) {
    const arr = Array.isArray(todas.json)
      ? todas.json
      : todas.json.rows || todas.json.data || todas.json.linhas || null
    if (arr) contagem = { amostraLinhas: arr.length, primeira: cut(arr[0] || null) }
  }

  return e.json(200, {
    ok: true,
    bridgeHost: cut(bridgeUrl),
    temToken: Boolean(bridgeToken),
    schema: { status: schema.status, body: schema.body },
    amostra: { status: amostra.status, body: amostra.body },
    contagem: contagem,
  })
})
