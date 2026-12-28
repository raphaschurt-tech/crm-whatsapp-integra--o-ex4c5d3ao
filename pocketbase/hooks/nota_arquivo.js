// Rota: /backend/v1/nota_arquivo
//
// O PDF DO DANFE PRECISA CHEGAR AO CLIENTE — não a chave de acesso.
// PEDIDO DO DONO (28/12): "quando enviar a nota tem que ser o pdf que vem todas
// informação, o que enviou é código".
//
// O PROBLEMA REAL: quem gera o DANFE é o worker na VPS (fiscalModule.js grava
// /root/worker-dfe/danfe-<OS>-<chave>.pdf). O CRM não tem acesso a esse disco, e
// o agente da VPS só sabia BAIXAR arquivo, nunca PUBLICAR. Resultado: a nota
// autorizava, o PDF nascia na VPS e morria lá.
//
// O QUE ESTA ROTA FAZ:
//   POST  -> a VPS manda o PDF (base64) e o CRM guarda. O agente da VPS chama
//            isso sozinho depois de gerar o DANFE; ninguém digita nada.
//   GET   -> o CRM devolve o PDF para anexar no e-mail ou mandar no WhatsApp.
//            Aceita `?order_code=` ou `?id=`.
//
// AUTENTICAÇÃO: o MESMO token do worker (settings.dfe_worker_token), aceito no
// corpo ou na query — neste proxy o cabeçalho não chega (medido em 27/12).
//
// ONDE GUARDA: coleção `server_commands` com `solicitante = 'sistemas-nota'`,
// que é o campo que já existe. O conteúdo vai em `saida`, que é o único campo
// grande o bastante (limite 100.000 caracteres). Um PDF de DANFE tem ~31 KB, o
// que em base64 fica ~41 KB — cabe com folga.
//
// ATENÇÃO AO LIMITE: 100.000 caracteres no campo `saida`. Se um dia o DANFE
// passar disso, a rota recusa com erro claro em vez de truncar e entregar um
// PDF quebrado ao cliente.
//
// JSVM: tudo inline, sem helper de topo.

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
  if (!token) {
    try {
      const h = e.requestInfo().headers || {}
      token = String(h['x-dfe-token'] || '').trim()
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
        'PDF grande demais para o campo (limite 98000 caracteres em base64, recebido ' +
        b64.length +
        '). O DANFE nao foi guardado — nao entregar PDF truncado ao cliente.',
    })
  }
  // Confere que e PDF de verdade antes de gastar espaço: todo PDF comeca com %PDF
  let inicio = ''
  try {
    inicio = String(e.requestInfo().body.pdf_base64 || '').slice(0, 4)
  } catch (_) {}
  let decodificado = ''
  try {
    decodificado = atob(b64.slice(0, 8))
  } catch (_) {
    decodificado = ''
  }
  if (decodificado && decodificado.indexOf('%PDF') !== 0) {
    return e.json(400, {
      ok: false,
      error: 'o conteudo nao comeca com %PDF — parece nao ser um PDF',
    })
  }

  // Um registro por (OS + chave + tipo): republicar substitui, nao acumula.
  let rec = null
  try {
    const achados = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-nota' && parametro = {:p}",
      '',
      1,
      0,
      { p: orderCode + '|' + chave + '|' + tipo },
    )
    if (achados && achados.length > 0) rec = achados[0]
  } catch (_) {
    rec = null
  }

  if (!rec) {
    const col = $app.findCollectionByNameOrId('server_commands')
    rec = new Record(col)
    rec.set('acao', 'ver_log')
    rec.set('parametro', orderCode + '|' + chave + '|' + tipo)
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

  console.log(
    '[NOTA-ARQUIVO-GUARDADO]',
    JSON.stringify({ os: orderCode, tipo: tipo, b64: b64.length }),
  )
  return e.json(200, { ok: true, id: rec.id, guardado: b64.length, os: orderCode, tipo: tipo })
})

routerAdd('GET', '/backend/v1/nota_arquivo', (e) => {
  const q = e.request.url.query()
  const op = String(q.get('op') || 'pegar')

  let token = String(q.get('dfe_token') || '').trim()
  if (!token) {
    try {
      const h = e.requestInfo().headers || {}
      token = String(h['x-dfe-token'] || '').trim()
    } catch (_) {
      token = ''
    }
  }

  // Duas formas de acesso:
  //  1) o worker, com o token (op=lista para saber o que ja subiu);
  //  2) o usuario logado do CRM, para o envio anexar o PDF.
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
    } catch (_) {
      autorizado = false
    }
  }
  if (!autorizado) return e.json(401, { ok: false, error: 'nao autorizado' })

  if (op === 'lista') {
    const os = String(q.get('order_code') || '').trim()
    let filtro = "solicitante = 'sistemas-nota'"
    const params = {}
    if (os) {
      filtro += ' && parametro ~ {:o}'
      params.o = os
    }
    let recs = []
    try {
      recs = $app.findRecordsByFilter('server_commands', filtro, '-created', 20, 0, params)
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
        bytes_b64: Number(meta.bytes_b64 || 0),
      })
    }
    return e.json(200, { ok: true, total: out.length, arquivos: out })
  }

  // pegar um PDF
  const id = String(q.get('id') || '').trim()
  const osCode = String(q.get('order_code') || '').trim()
  const tipo = String(q.get('tipo') || '').trim()

  let rec = null
  try {
    if (id) {
      rec = $app.findRecordById('server_commands', id)
      if (rec.getString('solicitante') !== 'sistemas-nota') {
        return e.json(403, { ok: false, error: 'registro nao e nota' })
      }
    } else if (osCode) {
      const filtro = tipo
        ? "solicitante = 'sistemas-nota' && parametro = {:p}"
        : "solicitante = 'sistemas-nota' && parametro ~ {:p}"
      const p = tipo ? osCode + '|' + (q.get('chave') || '') + '|' + tipo : osCode
      const achados = $app.findRecordsByFilter('server_commands', filtro, '-created', 1, 0, {
        p: p,
      })
      if (achados && achados.length > 0) rec = achados[0]
    }
  } catch (_) {
    rec = null
  }
  if (!rec) return e.json(404, { ok: false, error: 'PDF nao encontrado para esta OS' })

  const b64 = String(rec.getString('saida') || '')
  if (!b64) return e.json(404, { ok: false, error: 'PDF vazio' })

  // Devolve os bytes crus do PDF. O cliente (navegador ou $http.send) recebe
  // application/pdf e pode salvar/anexar direto.
  let bin = ''
  try {
    bin = atob(b64)
  } catch (_) {
    return e.json(500, { ok: false, error: 'base64 invalido no registro' })
  }
  e.response.header().set('Content-Type', 'application/pdf')
  e.response
    .header()
    .set('Content-Disposition', 'inline; filename="' + (rec.id || 'danfe') + '.pdf"')
  return e.string(200, bin)
})
