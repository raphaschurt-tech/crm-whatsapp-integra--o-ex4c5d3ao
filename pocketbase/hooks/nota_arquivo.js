// Rota: /backend/v1/nota_arquivo  (recebe e guarda o PDF do DANFE)
// Rota: /backend/v1/nota_pdf      (link PUBLICO ASSINADO — o cliente abre no celular)
//
// PEDIDO DO DONO (28/12): "quando enviar a nota tem que ser o pdf que vem todas
// informacao, o que enviou e codigo".
//
// POR QUE EXISTE A ROTA PUBLICA `nota_pdf`:
// medi, no JSVM do Skip, as tres formas de anexar arquivo no e-mail do
// PocketBase (array de {filename,path}, mapa nome->leitor, mapa nome->string) e
// AS TRES recusam com "Go struct conversion error: could not convert ... to
// io.Reader". Ou seja: ANEXAR PDF NO E-MAIL NAO E POSSIVEL por hook neste
// ambiente. A saida e um LINK que abre o PDF no celular.
//
// ┌──────────────────────────────────────────────────────────────────────────┐
// │ DEFEITO GRAVE QUE O DONO ACHOU (28/12) E A CAUSA RAIZ                   │
// │                                                                          │
// │ Ele abriu a nota pelo link e viu o PDF SEM O LOGO e com acento quebrado  │
// │ ("SÃ‰RIE"). O arquivo guardado estava CERTO — o defeito era na ENTREGA.  │
// │                                                                          │
// │ Causa: a rota devolvia `e.string(200, bin)`, onde `bin = atob(b64)`.     │
// │ `atob` devolve uma string onde cada caractere tem o codigo do byte       │
// │ (0-255). O `e.string` grava essa string em UTF-8, e todo byte acima de   │
// │ 0x7F vira DOIS bytes. Resultado: PDF de 30.967 bytes servido como 40.144 │
// │ — cada acento e cada byte do JPEG da logo foram inflados.                │
// │   - acento: C9 (Latin-1, certo) -> C3 89 (UTF-8) -> leitor WinAnsi mostra │
// │     "Ã‰";                                                                 │
// │   - logo: o JPEG comeca em FF D8 FF e chegou como C3 BF C3 98 C3 BF ...  │
// │     O leitor descarta o XObject quebrado e imprime a pagina SEM a logo.  │
// │                                                                          │
// │ Prova: pegar os 40.144 bytes servidos, decodificar UTF-8 e reencodar     │
// │ Latin-1 devolve 30.967 bytes, com `S\xC9RIE` e o JPEG comecando em FF D8 │
// │ FF — e esse PDF renderiza COM logo e acento certo.                       │
// │                                                                          │
// │ Correcao: devolver BYTES (`e.blob`), nunca string. `atob` -> Uint8Array. │
// └──────────────────────────────────────────────────────────────────────────┘
//
// SEGURANCA DO LINK: token = sha256(os + '|' + parametro + segredo), 32 chars.
//
// ONDE GUARDA: `server_commands` com `solicitante = 'sistemas-nota'`, campo
// `saida` (limite 100.000 caracteres). DANFE de ~31 KB vira ~41 KB em base64.
//
// ARMADILHA: `findRecordsByFilter` em `server_commands` com sort `-created`
// devolve VAZIO SEM ERRO. Por isso NENHUMA consulta aqui usa sort.
//
// JSVM: tudo inline, sem helper de topo.

// NOTA (armadilha do JSVM): funcao de TOPO nao e visivel dentro do callback do
// routerAdd — cada rota roda em pool de VM separado. Por isso a conversao de
// base64 para bytes e feita INLINE em cada rota que serve o PDF. Nao criar
// helper de topo aqui: ja quebrou o financeiro em 26/12.

routerAdd('POST', '/backend/v1/nota_arquivo', (e) => {
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }

  let token = String(corpo.token || '').trim()
  if (!token) {
    try {
      token = String(e.request.url.query().get('dfe_token') || '').trim()
    } catch (_) {
      token = ''
    }
  }

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
  const esperado = String(st.getString('dfe_worker_token') || '').trim()
  if (!esperado || token !== esperado) return e.json(401, { ok: false, error: 'token invalido' })

  const orderCode = String(corpo.order_code || '').trim()
  const chave = String(corpo.chave || '').trim()
  const tipo = String(corpo.tipo || 'danfe').trim()
  const nome = String(corpo.nome || '').trim()
  const b64 = String(corpo.pdf_base64 || '')

  if (!orderCode) return e.json(400, { ok: false, error: 'order_code obrigatorio' })
  if (!b64) return e.json(400, { ok: false, error: 'pdf_base64 vazio' })
  if (b64.length > 98000) {
    return e.json(413, {
      ok: false,
      error:
        'PDF grande demais para o campo (limite 98000 em base64, recebido ' +
        b64.length +
        '). Nao guardado — nao entregar PDF truncado ao cliente.',
    })
  }
  let inicio = ''
  try {
    inicio = atob(b64.slice(0, 8))
  } catch (_) {
    inicio = ''
  }
  if (inicio && inicio.indexOf('%PDF') !== 0) {
    return e.json(400, { ok: false, error: 'conteudo nao comeca com %PDF' })
  }

  const parametro = orderCode + '|' + chave + '|' + tipo
  let rec = null
  try {
    const achados = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-nota' && parametro = {:p}",
      '',
      1,
      0,
      { p: parametro },
    )
    if (achados && achados.length > 0) rec = achados[0]
  } catch (_) {
    rec = null
  }

  if (!rec) {
    const col = $app.findCollectionByNameOrId('server_commands')
    rec = new Record(col)
    rec.set('acao', 'ver_log')
    rec.set('parametro', parametro)
    rec.set('status', 'concluido')
    rec.set('solicitante', 'sistemas-nota')
  }
  rec.set('saida', b64)
  try {
    rec.set('meta', JSON.stringify({ nome: nome, chave: chave, tipo: tipo, bytes_b64: b64.length }))
  } catch (_) {}
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  console.log('[NOTA-ARQUIVO]', JSON.stringify({ os: orderCode, tipo: tipo, b64: b64.length }))
  return e.json(200, { ok: true, id: rec.id, os: orderCode, tipo: tipo, bytes_b64: b64.length })
})

// --------------------------------------------------------------- link publico
// SEM requireAuth DE PROPOSITO: quem abre e o cliente, que nao tem login.
// A protecao e o token de assinatura, nao a sessao.
routerAdd('GET', '/backend/v1/nota_pdf', (e) => {
  const q = e.request.url.query()
  const os = String(q.get('os') || '').trim()
  const tk = String(q.get('t') || '').trim()
  if (!os) return e.json(400, { ok: false, error: 'os obrigatorio' })
  if (!tk) return e.json(400, { ok: false, error: 'token obrigatorio' })

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
  const segredo = String(st.getString('dfe_worker_token') || '').trim()
  if (!segredo) return e.json(500, { ok: false, error: 'sem segredo configurado' })

  let rec = null
  try {
    const achados = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-nota' && parametro ~ {:o}",
      '',
      1,
      0,
      { o: os },
    )
    if (achados && achados.length > 0) rec = achados[0]
  } catch (_) {
    rec = null
  }
  if (!rec) return e.json(404, { ok: false, error: 'nota nao encontrada' })

  const parametro = String(rec.getString('parametro') || '')
  const esperado = $security.sha256(os + '|' + parametro + '|' + segredo).slice(0, 32)
  if (tk !== esperado) return e.json(403, { ok: false, error: 'link invalido' })

  const b64 = String(rec.getString('saida') || '')
  if (!b64) return e.json(404, { ok: false, error: 'PDF vazio' })

  let bytes = null
  try {
    const s = atob(b64)
    bytes = new Uint8Array(s.length)
    for (let k = 0; k < s.length; k++) bytes[k] = s.charCodeAt(k) & 0xff
  } catch (_) {
    return e.json(500, { ok: false, error: 'base64 invalido' })
  }
  let meta = {}
  try {
    meta = JSON.parse(rec.getString('meta') || '{}')
  } catch (_) {
    meta = {}
  }
  const nomeArq = String(meta.nome || '') || 'nota-' + os + '.pdf'

  e.response
    .header()
    .set(
      'Content-Disposition',
      'inline; filename="' + nomeArq.replace(/[^A-Za-z0-9._-]/g, '') + '"',
    )
  // BYTES, nao string. `e.string` grava em UTF-8 e destroi binario.
  return e.blob(200, 'application/pdf', bytes)
})

// ------------------------------------------------- versao para o usuario logado
routerAdd('GET', '/backend/v1/nota_arquivo', (e) => {
  const q = e.request.url.query()
  const op = String(q.get('op') || 'pegar')

  let token = String(q.get('dfe_token') || '').trim()
  let autorizado = false
  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  const esperado = st ? String(st.getString('dfe_worker_token') || '').trim() : ''
  if (token && esperado && token === esperado) autorizado = true
  if (!autorizado) {
    try {
      if (e.auth && e.auth.id) autorizado = true
    } catch (_) {}
  }
  if (!autorizado) return e.json(401, { ok: false, error: 'nao autorizado' })

  if (op === 'lista') {
    const osFiltro = String(q.get('order_code') || '').trim()
    let filtro = "solicitante = 'sistemas-nota'"
    const params = {}
    if (osFiltro) {
      filtro += ' && parametro ~ {:o}'
      params.o = osFiltro
    }
    let recs = []
    try {
      recs = $app.findRecordsByFilter('server_commands', filtro, '', 20, 0, params)
    } catch (_) {
      recs = []
    }
    const out = []
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]
      let meta = {}
      try {
        meta = JSON.parse(r.getString('meta') || '{}')
      } catch (_) {
        meta = {}
      }
      out.push({
        id: r.id,
        parametro: r.getString('parametro'),
        tipo: meta.tipo || '',
        chave: meta.chave || '',
        nome: meta.nome || '',
      })
    }
    return e.json(200, { ok: true, total: out.length, arquivos: out })
  }

  const id = String(q.get('id') || '').trim()
  const osCode = String(q.get('order_code') || '').trim()

  let rec = null
  try {
    if (id) {
      rec = $app.findRecordById('server_commands', id)
      if (rec.getString('solicitante') !== 'sistemas-nota') {
        return e.json(403, { ok: false, error: 'registro nao e nota' })
      }
    } else if (osCode) {
      const achados = $app.findRecordsByFilter(
        'server_commands',
        "solicitante = 'sistemas-nota' && parametro ~ {:p}",
        '',
        1,
        0,
        { p: osCode },
      )
      if (achados && achados.length > 0) rec = achados[0]
    }
  } catch (_) {
    rec = null
  }
  if (!rec) return e.json(404, { ok: false, error: 'PDF nao encontrado para esta OS' })

  const b64 = String(rec.getString('saida') || '')
  if (!b64) return e.json(404, { ok: false, error: 'PDF vazio' })

  let bytes = null
  try {
    const s2 = atob(b64)
    bytes = new Uint8Array(s2.length)
    for (let k2 = 0; k2 < s2.length; k2++) bytes[k2] = s2.charCodeAt(k2) & 0xff
  } catch (_) {
    return e.json(500, { ok: false, error: 'base64 invalido' })
  }
  e.response.header().set('Content-Disposition', 'inline; filename="' + rec.id + '.pdf"')
  return e.blob(200, 'application/pdf', bytes)
})
