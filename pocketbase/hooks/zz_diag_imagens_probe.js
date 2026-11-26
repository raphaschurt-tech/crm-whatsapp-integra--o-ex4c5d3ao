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

  // Passthrough restrito a /diag/* para testar limites do bridge sem republicar.
  const extraPath = String(e.request.url.query().get('path') || '')
  if (extraPath) {
    if (extraPath.indexOf('/diag/') !== 0) {
      return e.json(400, { ok: false, erro: 'path permitido apenas em /diag/' })
    }
    let raw = ''
    let st = 0
    try {
      const res = $http.send({
        url: bridgeUrl + extraPath,
        method: 'GET',
        headers: headers,
        timeout: 60,
      })
      st = res.statusCode
      raw = JSON.stringify(res.json || null)
      if (raw === 'null' && res.body) {
        // body pode vir como array de bytes; decodifica
        try {
          const arr = JSON.parse(String(res.body))
          if (Array.isArray(arr)) {
            let s = ''
            for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i])
            raw = s
          } else {
            raw = String(res.body)
          }
        } catch (errBody) {
          raw = String(res.body)
        }
      }
    } catch (errRaw) {
      raw = 'ERRO: ' + String(errRaw)
    }

    let codigos = []
    let total = null
    try {
      const j = JSON.parse(raw)
      const arr = Array.isArray(j) ? j : j.amostra || null
      if (arr) {
        total = arr.length
        for (let i = 0; i < arr.length && i < 25; i++) {
          codigos.push(String(arr[i].CODPROD) + '|' + String(arr[i].pasta))
        }
      } else if (j && j.linhas !== undefined) {
        total = j.linhas
      }
    } catch (errParse) {
      return e.json(200, {
        ok: false,
        status: st,
        erroParse: String(errParse),
        tamanho: raw.length,
        inicio: raw.substring(0, 600),
      })
    }

    return e.json(200, {
      ok: st === 200,
      status: st,
      temToken: Boolean(bridgeToken),
      total: total,
      tamanho: raw.length,
      codigos: codigos,
    })
  }

  const qtd = Number(e.request.url.query().get('linhas') || '100')

  const schema = call('/diag/schema?busca=IMAGENS')
  const amostra = call('/diag/amostra?tabela=VW_PRODUTO_IMAGENS&linhas=' + qtd)

  let linhas = []
  let erroAmostra = ''
  if (amostra.json && Array.isArray(amostra.json.amostra)) {
    linhas = amostra.json.amostra
  } else if (amostra.status !== 200) {
    erroAmostra = amostra.body
  }

  // Diagnóstico: código do produto x nome da pasta x nome do arquivo
  const porCod = {}
  let arquivoComExtensao = 0
  let arquivoSemExtensao = 0
  let pastaDifereDoCodigo = 0
  const exemplosDiferenca = []
  let semArquivo = 0

  for (let i = 0; i < linhas.length; i++) {
    const r = linhas[i] || {}
    const cod = String(r.CODPROD === undefined || r.CODPROD === null ? '' : r.CODPROD).trim()
    const pasta = String(r.pasta === undefined || r.pasta === null ? '' : r.pasta).trim()
    const arq = String(
      r.nomearquivo === undefined || r.nomearquivo === null ? '' : r.nomearquivo,
    ).trim()

    if (!arq) semArquivo++

    if (arq.indexOf('.') !== -1) arquivoComExtensao++
    else if (arq) arquivoSemExtensao++

    if (cod && pasta && cod !== pasta) {
      pastaDifereDoCodigo++
      if (exemplosDiferenca.length < 10) {
        exemplosDiferenca.push({ CODPROD: cod, pasta: pasta, arquivo: arq })
      }
    }

    const key = cod || '(vazio)'
    if (!porCod[key]) porCod[key] = { CODPROD: key, pasta: pasta, arquivos: [] }
    if (porCod[key].arquivos.length < 6) porCod[key].arquivos.push(arq)
  }

  // Modo codigos: recebe ?codigos=1,2,3 e devolve quais existem em products.sku
  const listaCodigos = String(e.request.url.query().get('codigos') || '')
  if (listaCodigos) {
    const arr = listaCodigos
      .split(',')
      .map(function (x) {
        return String(x).trim()
      })
      .filter(function (x) {
        return x !== ''
      })
    const achados = []
    const faltando = []
    for (let i = 0; i < arr.length; i++) {
      const cod = arr[i]
      let prod = null
      try {
        prod = $app.findFirstRecordByFilter('products', 'sku = {:s}', { s: cod })
      } catch (errC) {
        prod = null
      }
      if (prod) {
        achados.push({
          sku: cod,
          name: prod.getString('name'),
          brand: prod.getString('brand'),
        })
      } else {
        faltando.push(cod)
      }
    }
    return e.json(200, {
      ok: true,
      consultados: arr.length,
      existeNoCrm: achados.length,
      naoCadastrado: faltando.length,
      achados: achados,
      faltando: faltando,
    })
  }

  // Cruzamento com o CRM: cada CODPROD da amostra existe como products.sku?
  const conferencia = []
  let achouNoCrm = 0
  let naoAchouNoCrm = 0
  for (let i = 0; i < linhas.length && i < 20; i++) {
    const cod = String(linhas[i].CODPROD || '').trim()
    if (!cod) continue
    let prod = null
    try {
      prod = $app.findFirstRecordByFilter('products', 'sku = {:s}', { s: cod })
    } catch (errP) {
      prod = null
    }
    if (prod) {
      achouNoCrm++
      if (conferencia.length < 10) {
        conferencia.push({
          sku: cod,
          crm_name: prod.getString('name'),
          souis_name: String(linhas[i].nmprod || ''),
          pasta: linhas[i].pasta,
        })
      }
    } else {
      naoAchouNoCrm++
      if (conferencia.length < 10) {
        conferencia.push({
          sku: cod,
          crm_name: '(NAO EXISTE NO CRM)',
          souis_name: String(linhas[i].nmprod || ''),
          pasta: linhas[i].pasta,
        })
      }
    }
  }

  return e.json(200, {
    ok: true,
    temToken: Boolean(bridgeToken),
    achouNoCrm: achouNoCrm,
    naoAchouNoCrm: naoAchouNoCrm,
    conferencia: conferencia,
    schemaStatus: schema.status,
    amostraStatus: amostra.status,
    erroAmostra: cut(erroAmostra),
    linhasLidas: linhas.length,
    produtosDistintos: Object.keys(porCod).length,
    arquivoComExtensao: arquivoComExtensao,
    arquivoSemExtensao: arquivoSemExtensao,
    semArquivo: semArquivo,
    pastaDifereDoCodigo: pastaDifereDoCodigo,
    exemplosDiferenca: exemplosDiferenca,
    primeirasLinhas: linhas.slice(0, 15),
  })
})
