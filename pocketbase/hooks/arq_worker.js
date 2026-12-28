// Rota: /backend/v1/arq_worker  (GET e POST)
//
// AUTOR: Sistemas (27/12/2026), autorizado pelo dono no mesmo dia.
//
// POR QUE EXISTE: a fila de comandos (server_commands) transporta NOMES de acao
// de uma lista fechada — nao transporta arquivo. Por isso cada versao nova do
// worker exigia uma linha digitada pelo dono na VPS. Esta rota fecha isso: o
// arquivo fica guardado aqui e o AGENTE da VPS busca sozinho, confere o sha256
// e instala. Depois da primeira instalacao do agente novo, ninguem digita nada.
//
// AUTENTICACAO: o MESMO token do worker (settings.dfe_worker_token), aceito no
// cabecalho, no corpo ou na query — igual as rotas fiscais e a fila. Nao criei
// um segundo segredo.
//
// O QUE ESTA ROTA GUARDA: arquivos .js do worker, marcados com o solicitante
// 'sistemas-file'. O agente da VPS NUNCA enfileira nada aqui; so le. Quem
// escreve sou eu.
//
// SEGURANCA — o que esta rota NAO faz: nao executa nada, nao aceita caminho de
// arquivo, nao aceita URL. So devolve bytes de um registro da colecao.
//
// JSVM: nada declarado no topo do arquivo — cada callback tem tudo inline.

routerAdd('GET', '/backend/v1/arq_worker', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
  const q = e.request.url.query()
  if (!token) token = String(q.get('dfe_token') || '').trim()

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
  const esperado = String(st.getString('dfe_worker_token') || '').trim()
  if (!esperado || token !== esperado) return e.json(401, { ok: false, error: 'token invalido' })

  const op = String(q.get('op') || 'atual')

  // ------------------------------------------------------------- atual
  // Qual e o arquivo mais recente que eu publiquei. O agente compara a versao
  // que ja tem instalada com esta e so troca se for diferente — barato o
  // bastante para rodar em --loop de 60s.
  if (op === 'atual') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 50, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    if (!ms || ms.length === 0) return e.json(200, { ok: true, vazio: true })
    // ORDEM DE PUBLICACAO: campo `versao_seq` (migration 0282), que eu
    // incremento a cada publicacao. NAO usar 'created'/'updated' (nao vem por
    // getString no JSVM) nem a ordem natural do findRecordsByFilter (que me fez
    // instalar a v1001 em vez da v1007 em 27/12).
    let melhor = null
    let maiorSeq = -1
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      // SO fiscalModule aqui. Sem este filtro, ao publicar o nfeModule.js o
      // op=atual passou a devolve-lo como se fosse o fiscalModule, e o agente
      // baixou o conteudo errado e recusou por sha (medido 28/12 05:09).
      // Os auxiliares sao servidos por op=arquivos.
      if (!/^fiscalModule/i.test(String(r.getString('parametro') || ''))) continue
      // parseInt, nao Number: neste JSVM Number() de valor vindo do record nao
      // converte como esperado e a comparacao dava sempre falso (escolhido null).
      const seq = parseInt(String(r.get('versao_seq') || '0'), 10) || 0
      if (seq > maiorSeq) {
        maiorSeq = seq
        melhor = r
      }
    }
    // DIAGNOSTICO TEMPORARIO — remover depois de achar a causa
    if (q.get('diag') === '1') {
      const insp = []
      for (let j = 0; j < ms.length; j++) {
        const rr = ms[j]
        insp.push({
          nome: rr.getString('parametro'),
          raw: String(rr.get('versao_seq')),
          tipo: typeof rr.get('versao_seq'),
          int: rr.getInt('versao_seq'),
          metaLen: String(rr.getString('meta') || '').length,
        })
      }
      return e.json(200, { ok: true, diag: insp })
    }
    if (!melhor) return e.json(200, { ok: true, vazio: true })
    // A VERSAO vem da PROPRIA MARCA dentro do arquivo, nao de um campo extra.
    // Motivo medido em 27/12: o campo `meta` (migration 0281) nao aceita
    // gravacao aqui — `set('meta', ...)` volta vazio, igual ao que aconteceu
    // com 'error_message'. Depender de campo novo que nao grava me custou uma
    // regressao do worker (instalou a v1001). Ler a marca do proprio conteudo
    // nao depende de nada: se o arquivo tem VERSAO_WORKER, eu sei a versao.
    const conteudoMelhor = String(melhor.getString('saida') || '')
    const mVersao = conteudoMelhor.match(/VERSAO_WORKER\s*=\s*'([^']+)'/)
    const versaoArquivo = mVersao ? mVersao[1] : ''
    let meta = {}
    try {
      meta = JSON.parse(melhor.getString('meta') || '{}')
    } catch (_) {
      meta = {}
    }
    return e.json(200, {
      ok: true,
      id: melhor.id,
      nome: melhor.getString('parametro'),
      // `arquivo` diz ao agente QUAL arquivo instalar. Antes ele so sabia trocar
      // o fiscalModule.js, o que deixou o danfe.js de fora (27/12) e manteve o
      // nfeModule.js na versao com o bug do emitente (28/12).
      // O nome gravado em `parametro` ja e o arquivo real.
      arquivo: melhor.getString('parametro'),
      versao: versaoArquivo || String(meta.versao || ''),
      sha256: String(meta.sha256 || ''),
      bytes: conteudoMelhor.length,
    })
  }

  // ------------------------------------------------------------ arquivos
  // Versao ATUAL de CADA arquivo publicado (o de maior `versao_seq` para cada
  // nome). Existe porque `op=atual` devolve so o mais recente de todos, e com
  // mais de um arquivo para sincronizar (fiscalModule.js + nfeModule.js +
  // agente) o agente ficava preso num so. Medido 28/12 05:09: ele baixou o
  // nfeModule como se fosse o fiscalModule e recusou por sha.
  if (op === 'arquivos') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 200, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const porNome = {}
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      const nome = String(r.getString('parametro') || '')
      if (!nome) continue
      // SO o nome canonico de cada arquivo. No historico ha 12 versoes
      // 'fiscalModule-v####.js'; sem este filtro o agente tentaria instalar
      // todas e poderia terminar com uma antiga por cima da atual.
      if (!/^(fiscalModule|nfeModule|danfe|agente-crm)\.js$/.test(nome)) continue
      const seq = parseInt(String(r.get('versao_seq') || '0'), 10) || 0
      const atual = porNome[nome]
      if (!atual || seq > atual.seq) {
        const cont = String(r.getString('saida') || '')
        const mv = cont.match(/VERSAO_WORKER\s*=\s*'([^']+)'/)
        let meta = {}
        try {
          meta = JSON.parse(r.getString('meta') || '{}')
        } catch (_) {
          meta = {}
        }
        porNome[nome] = {
          arquivo: nome,
          id: r.id,
          seq: seq,
          versao: mv ? mv[1] : String(meta.versao || ''),
          sha256: String(meta.sha256 || ''),
          bytes: cont.length,
        }
      }
    }
    const lista = []
    for (const k in porNome) lista.push(porNome[k])
    return e.json(200, { ok: true, total: lista.length, arquivos: lista })
  }

  // -------------------------------------------------------------- get
  if (op === 'get') {
    const id = String(q.get('id') || '').trim()
    if (!/^[a-z0-9]{15}$/.test(id)) return e.json(400, { ok: false, error: 'id invalido' })
    let rec = null
    try {
      rec = $app.findRecordById('server_commands', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'arquivo nao encontrado' })
    }
    if (rec.getString('solicitante') !== 'sistemas-file') {
      return e.json(403, { ok: false, error: 'registro nao e arquivo' })
    }
    const conteudo = rec.getString('saida')
    if (!conteudo) return e.json(404, { ok: false, error: 'arquivo vazio' })
    e.response.header().set('Content-Type', 'text/plain; charset=utf-8')
    return e.string(200, conteudo)
  }

  // ------------------------------------------------------------ lista
  if (op === 'lista') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 50, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      const cont = String(r.getString('saida') || '')
      const mv = cont.match(/VERSAO_WORKER\s*=\s*'([^']+)'/)
      out.push({
        id: r.id,
        nome: r.getString('parametro'),
        seq: parseInt(String(r.getString('versao_seq') || '0'), 10) || 0,
        versao: mv ? mv[1] : '',
        bytes: cont.length,
      })
    }
    return e.json(200, { ok: true, total: out.length, arquivos: out })
  }

  return e.json(400, { ok: false, error: 'op invalida' })
})

routerAdd('POST', '/backend/v1/arq_worker', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) token = String(corpo.token).trim()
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
  if (!esperado || token !== esperado) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  const nome = String((corpo && corpo.nome) || '').trim()
  const conteudo = String((corpo && corpo.conteudo) || '')
  const sha = String((corpo && corpo.sha256) || '').trim()
  const versao = String((corpo && corpo.versao) || '').trim()

  if (!/^[A-Za-z0-9._-]+\.js$/.test(nome)) {
    return e.json(400, { ok: false, error: 'nome invalido: use algo.js' })
  }
  if (!conteudo || conteudo.length > 200000) {
    return e.json(400, { ok: false, error: 'conteudo vazio ou grande demais (limite 200000)' })
  }

  // Um registro por nome: reaproveita o existente para nao crescer sem fim.
  let rec = null
  try {
    const achados = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-file' && parametro = '" + nome + "'",
      '',
      1,
      0,
    )
    if (achados && achados.length > 0) rec = achados[0]
  } catch (_) {
    rec = null
  }
  if (!rec) {
    const col = $app.findCollectionByNameOrId('server_commands')
    rec = new Record(col)
    rec.set('acao', 'ver_log')
    rec.set('parametro', nome)
    rec.set('status', 'concluido')
    rec.set('solicitante', 'sistemas-file')
  }
  rec.set('saida', conteudo)
  // sha256 e versao viajam no campo 'meta' (migration 0281).
  rec.set('meta', JSON.stringify({ sha256: sha, versao: versao }))

  // ORDEM DE PUBLICACAO: `versao_seq` (migration 0282). Cada publicacao ganha
  // o maior valor existente + 1, para o agente saber qual e o mais novo sem
  // depender de campo autodate (que nao funciona aqui).
  let maior = 0
  try {
    const todos = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-file'",
      '',
      200,
      0,
    )
    for (let i = 0; i < todos.length; i++) {
      const v = parseInt(String(todos[i].get('versao_seq') || '0'), 10) || 0
      if (v > maior) maior = v
    }
  } catch (_) {}
  rec.set('versao_seq', maior + 1)
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  return e.json(200, { ok: true, id: rec.id, nome: nome, bytes: conteudo.length })
})
