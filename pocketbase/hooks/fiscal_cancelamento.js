// Rotas do CANCELAMENTO das notas na SEFAZ — o CRM pede, o worker transmite
// POST /backend/v1/fiscal/proximo-cancelamento  -> o worker busca o pedido
// POST /backend/v1/fiscal/resultado-cancelamento -> o worker devolve o resultado
//
// POR QUE ESTE ARQUIVO EXISTE (28/12/2026):
// o dono pediu: "agora monta cancelamento das notas servico e produtos pelo
// botao cancela faturamento". A rota `orders/cancelar-faturamento` ja marcava
// `cancelamento_solicitado` na fila fiscal — MAS NADA TRANSMITIA. O worker so
// conhecia `fiscal/proximo`, que busca `status = "pendente"` (emissao). Sem
// estas duas rotas, a nota ficava "cancelamento pedido" para sempre, valida na
// SEFAZ e cancelada so no CRM. Era exatamente o risco que eu vinha avisando.
//
// SEPARACAO DE FILA — de proposito:
// o worker busca emissao e cancelamento em rotas DIFERENTES, e nao por um campo
// de tipo. Motivo: `fiscal/proximo` roda em producao desde 27/12 e eu nao quero
// tocar nele. Rota nova = risco zero para a emissao que ja funciona.
//
// AUTORIZACAO: token do worker (settings.dfe_worker_token), igual as outras.
//
// JSVM: tudo inline. Nada de helper de topo (cada rota roda em VM separada).

// ------------------------------------------------- worker busca o que cancelar
routerAdd('POST', '/backend/v1/fiscal/proximo-cancelamento', (e) => {
  let req = {}
  try {
    req = e.requestInfo().body || {}
  } catch (_) {
    req = {}
  }

  let tkPedido = String(req.token || '')
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.url.query().get('dfe_token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  let tkReal = ''
  try {
    const cfgL = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    tkReal = cfgL && cfgL.length > 0 ? String(cfgL[0].getString('dfe_worker_token') || '') : ''
  } catch (_) {
    tkReal = ''
  }
  if (!tkReal || String(tkPedido).trim() !== tkReal) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  // ── CORRIGIDO 29/12 00:40 — TRAVA SEM VOLTA ──
  //
  // Busca TAMBEM quem estourou no meio do caminho. Antes, `cancelamento_processando`
  // era um estado sem saida: se o worker morresse entre pegar o pedido e devolver o
  // resultado, a nota ficava presa para sempre — nenhum ciclo a retirava de novo, e
  // a tela girava sem fim. Foi um dos dois estados em que o PED-0013 travou.
  //
  // Ordena pelo pedido mais antigo: quem pediu primeiro e atendido primeiro.
  let fila = []
  try {
    fila = $app.findRecordsByFilter(
      'fiscal_queue',
      'status = "cancelamento_solicitado" || status = "cancelamento_processando"',
      '',
      50,
      0,
    )
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  if (!fila || fila.length === 0) {
    // Diagnostico util para mim: em que estado estao as notas vivas.
    let porStatus = {}
    try {
      const vivas = $app.findRecordsByFilter(
        'fiscal_queue',
        'status != "cancelada" && status != "rejeitada"',
        '',
        100,
        0,
      )
      for (let i = 0; i < vivas.length; i++) {
        const sv = String(vivas[i].getString('status') || '')
        porStatus[sv] = (porStatus[sv] || 0) + 1
      }
    } catch (_) {}
    return e.json(200, { ok: true, vazio: true, estados_na_fila: porStatus })
  }

  let rec = fila[0]
  let menor = '9999'
  for (let i = 0; i < fila.length; i++) {
    const f = fila[i]
    const quando = String(f.getString('cancelled_at') || f.getString('updated') || '9999')
    if (quando < menor) {
      menor = quando
      rec = f
    }
  }
  // TRAVA DE SEGURANCA: sem chave de acesso e sem protocolo nao existe evento
  // de cancelamento possivel — os dois sao obrigatorios na SEFAZ. Se faltar,
  // nao entrego o trabalho; devolvo erro para o pedido NAO ficar preso em
  // "processando" com a nota viva.
  const chave = String(rec.getString('access_key') || '').trim()
  const protocolo = String(rec.getString('protocol') || '').trim()
  const tipo = String(rec.getString('document_type') || '')
  if (!chave) {
    rec.set(
      'error_message',
      'Cancelamento nao transmitido: a nota nao tem chave de acesso gravada.',
    )
    $app.save(rec)
    return e.json(200, {
      ok: false,
      vazio: true,
      motivo: 'sem_chave',
      id: rec.id,
      error: 'registro ' + rec.id + ' sem access_key',
    })
  }
  if (tipo === 'nfe' && !protocolo) {
    rec.set(
      'error_message',
      'Cancelamento da NF-e nao transmitido: falta o protocolo de autorizacao, que o evento 110111 exige (campo nProt).',
    )
    $app.save(rec)
    return e.json(200, {
      ok: false,
      vazio: true,
      motivo: 'sem_protocolo',
      id: rec.id,
      error: 'registro ' + rec.id + ' sem protocol',
    })
  }

  // O motivo/justificativa vem do pedido. A SEFAZ exige justificativa de 15 a
  // 255 caracteres nos DOIS documentos. O `error_message` foi gravado pela rota
  // de cancelar faturamento com o motivo do dono; se vier curto, completo com
  // um texto minimo verdadeiro (nunca invento motivo fiscal).
  let just = String(rec.getString('error_message') || '').trim()
  just = just.replace(/^Cancelamento pedido junto com o faturamento da OS\s*/i, '').trim()
  if (just.length < 15) {
    just =
      just || 'Cancelamento do faturamento solicitado pelo emitente antes da entrega do servico.'
    if (just.length < 15) just = 'Cancelamento do faturamento solicitado pelo emitente.'
  }
  if (just.length > 255) just = just.slice(0, 255)

  rec.set('status', 'cancelamento_processando')
  try {
    rec.set('attempts', Number(rec.get('attempts') || 0) + 1)
  } catch (_) {}

  // Numero do evento: a SEFAZ usa nSeqEvento. Cancelamento aceita um so, entao
  // sempre 1. Gravo para o resultado poder conferir.
  //
  // ── DEFEITO CORRIGIDO 29/12 00:55 — A CAUSA DA NF-e 4083 ────────────────
  // Antes: se JA existisse QUALQUER nota da mesma OS com status 'cancelada', o
  // seq virava 2. Esse `2` ia no `nSeqEvento` da NF-e 4083, e a SEFAZ recusou:
  //   "O número de seqüencia do evento informado é maior que o permitido".
  // O erro de raciocinio: nSeqEvento conta eventos da MESMA NOTA, nao da OS. A
  // 4082 (cancelada em 28/12) nada tem a ver com a 4083. Cada nota aceita UM
  // cancelamento, e o numero dela e 1 — sempre.
  // Agora e constante: nenhuma nota recebe seq 2.
  const seq = 1

  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: 'nao consegui travar o registro: ' + String(err) })
  }

  console.log(
    '[FISCAL-CANCELAMENTO-PEDIDO]',
    JSON.stringify({ tipo: tipo, numero: Number(rec.get('number') || 0), chave: chave.slice(-8) }),
  )

  return e.json(200, {
    ok: true,
    trabalho: {
      id: rec.id,
      acao: 'cancelar',
      document_type: tipo,
      series: String(rec.getString('series') || ''),
      number: Number(rec.get('number') || 0),
      order_code: String(rec.getString('order_code') || ''),
      access_key: chave,
      protocol: protocolo,
      justificativa: just,
      nSeqEvento: seq,
    },
  })
})

// ---------------------------------------------- worker devolve o resultado
routerAdd('POST', '/backend/v1/fiscal/resultado-cancelamento', (e) => {
  let req = {}
  try {
    req = e.requestInfo().body || {}
  } catch (_) {
    req = {}
  }

  let tkPedido = String(req.token || '')
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.url.query().get('dfe_token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  let tkReal = ''
  try {
    const cfgL = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    tkReal = cfgL && cfgL.length > 0 ? String(cfgL[0].getString('dfe_worker_token') || '') : ''
  } catch (_) {
    tkReal = ''
  }
  if (!tkReal || String(tkPedido).trim() !== tkReal) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  const id = String(req.id || '').trim()
  const ok = req.ok === true || req.ok === 'true'
  if (!id) return e.json(400, { ok: false, error: 'id e obrigatorio' })

  let rec = null
  try {
    rec = $app.findRecordById('fiscal_queue', id)
  } catch (_) {
    return e.json(404, { ok: false, error: 'registro da fila nao encontrado' })
  }

  // ── CORRIGIDO 29/12 00:40 — O PEDIDO NÃO PODE MORRER AQUI ──
  //
  // Antes, em QUALQUER falha o registro voltava para `autorizada`. Como a rota
  // `proximo-cancelamento` só busca `cancelamento_solicitado`, o pedido deixava
  // de existir e o cancelamento morria em silêncio: a tela ficava girando, a
  // nota continuava VIVA na SEFAZ e o ciclo seguinte do worker respondia "fila
  // vazia". Medido no PED-0013: 12 ciclos sem uma linha de cancelamento.
  //
  // Agora: sem `ok`, volta para `cancelamento_solicitado` com o motivo gravado.
  // O worker pega de novo no ciclo seguinte e a tela mostra por quê. Continua
  // sendo verdade que a nota está viva na SEFAZ — quem diz isso é o status, não
  // o sumiço do pedido.
  if (ok) {
    rec.set('status', 'cancelada')
    rec.set('cancelled_at', new Date().toISOString())
    if (req.protocol) rec.set('cancel_protocol', String(req.protocol).slice(0, 60))
    if (req.response) rec.set('response', String(req.response).slice(0, 19000))
    rec.set('error_message', '')
  } else {
    // ── DEFEITO CORRIGIDO 29/12 00:45 (medido em 28/12 23:57) ──────────────
    // Antes: QUALQUER falha devolvia o registro para 'autorizada'. O efeito era
    // o pedido morrer em silencio — a nota voltava a parecer "normal", a fila
    // nao tinha mais nada a fazer e o operador nao via que o cancelamento tinha
    // sido TENTADO e RECUSADO. Foi assim que a NFS-e 7 ficou viva na SEFAZ com
    // "cancelamento pedido" no CRM.
    //
    // Agora: a nota continua VIVA na SEFAZ nos dois casos (nada muda no fisco),
    // mas o pedido segue na fila:
    //   tentativas <  LIMITE -> volta para 'cancelamento_solicitado' (nova
    //                          tentativa no proximo ciclo do worker)
    //   tentativas >= LIMITE -> 'autorizada' com o motivo gravado, para nao
    //                          girar para sempre num erro que nao se corrige
    //                          sozinho (chave errada, prazo vencido, etc.)
    // A justificativa (error_message) NAO e sobrescrita na retentativa: ela e o
    // texto que vai no evento da SEFAZ e precisa continuar verdadeira. O motivo
    // da falha fica em `response`, que e onde eu leio o erro real.
    const tentativas = Number(rec.get('attempts') || 0)
    const LIMITE = 5
    const motivo = String(req.error_message || 'sem motivo informado').slice(0, 500)
    if (tentativas >= LIMITE) {
      rec.set('status', 'autorizada')
      rec.set(
        'error_message',
        ('Cancelamento NAO homologado apos ' + tentativas + ' tentativas: ' + motivo).slice(0, 990),
      )
    } else {
      rec.set('status', 'cancelamento_solicitado')
    }
    if (req.response) rec.set('response', String(req.response).slice(0, 19000))
    if (!req.response && motivo) {
      rec.set('response', ('FALHA NA TENTATIVA ' + tentativas + ': ' + motivo).slice(0, 4000))
    }
  }

  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  // ---- OS: so fica "cancelado" quando TODAS as notas daquela OS estiverem
  // canceladas. Com nfse_nfe sao duas: cancelar uma e dizer "cancelada" na OS
  // faria a tela esconder uma nota que continua valida na SEFAZ.
  try {
    const oid = rec.getString('order')
    if (oid) {
      let daOs = []
      try {
        daOs = $app.findRecordsByFilter(
          'fiscal_queue',
          'order = {:o} && document_type != "romaneio"',
          '',
          20,
          0,
          { o: oid },
        )
      } catch (_) {
        daOs = []
      }
      const vivas = []
      const canceladas = []
      for (let i = 0; i < daOs.length; i++) {
        const s = String(daOs[i].getString('status') || '')
        if (s === 'cancelada') canceladas.push(daOs[i])
        else if (s !== 'rejeitada') vivas.push(daOs[i])
      }

      const o = $app.findRecordById('orders', oid)
      if (vivas.length === 0 && canceladas.length > 0) {
        o.set('fiscal_status', 'cancelado')
      } else if (vivas.length > 0) {
        o.set('fiscal_status', 'cancelamento_parcial')
      }
      $app.save(o)
    }
  } catch (_) {}

  console.log(
    '[FISCAL-CANCELAMENTO-RESULTADO]',
    JSON.stringify({
      tipo: rec.getString('document_type'),
      numero: Number(rec.get('number') || 0),
      ok: ok,
      protocolo: req.protocol || '',
    }),
  )

  return e.json(200, { ok: true })
})
