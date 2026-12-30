// [0295-RUNNER] Backfill dirigido (pedido do dono, 30/12/2026): vincular os
// lancamentos SEM bank_account_id da conta RPA ITAU 71227-2 usando o
// nibo_schedule_id contra a API do Nibo — a baixa (payments/receipts) e o
// proprio schedule trazem o accountId; mesmo mecanismo e credenciais do
// nibo_sync.js (segredo NIBO_API_TOKEN, header "ApiToken", OData).
//
// CORRECOES desta versao (rodada 30/12/2026, diagnostico por logs):
// 1. Contagem: $app.countRecords(col, "filtro string") NAO existe na JSVM
//    ("could not convert ... to dbx.Expression"). Conta agora via
//    findRecordsByFilter com filtro de STRING simples (mesmo padrao que
//    funciona no nibo_sync.js).
// 2. Janela Nibo: antes parava em jan/2026 — os lancamentos da 71227-2 sao de
//    nov/dez/2026. Agora varre 2025-01..2026-12 (schedules + baixas) E, para
//    todo schedule que sobrar sem prova, consulta a API PELO PROPRIO schedule
//    ($filter=scheduleId eq '...'), que e o caminho que sempre devolve.
// 3. Prova: integration_tasks NAO tem campos source/status/description — a
//    gravacao do registro de conclusao falhava e o cron nunca se desligava.
//    Agora usa title/source_note/state (campos reais) e o gate busca por
//    title ~ '0295-backfill:PROVA'. Depois de gravar, cronRemove.
//
// NAO TOCA em mais nada (guard do dono): sem frontend, sem alterar os hooks
// de sync (guard 0.0.1166 fica intocado), sem initial_balance (fica 0 em
// todas as contas — decisao 30/12), sem status/valor/data/categoria, sem
// outras contas, sem tocar em vinculos ja preenchidos. SO preenche
// bank_account_id vazio e somente quando a prova e inequivoca (accountId da
// baixa/schedule IGUAL ao nibo_account_id da 71227-2). Sem prova: fica sem
// vinculo e vai para a lista "semProva" da prova gravada — nada por
// adivinhacao.
cronAdd('nibo-0295-backfill-once', '*/3 * * * *', () => {
  // gate anti-reprocessamento: prova de conclusao ja existe -> desliga
  let prova = null
  try {
    prova = $app.findFirstRecordByFilter('integration_tasks', "title ~ '0295-backfill:PROVA'")
  } catch (_) {}
  if (prova) {
    try {
      cronRemove('nibo-0295-backfill-once')
    } catch (_) {
      try {
        $cron.remove('nibo-0295-backfill-once')
      } catch (_) {}
    }
    return
  }

  const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
  if (!token) {
    console.log('[0295] segredo NIBO_API_TOKEN ausente — sem backfill')
    return
  }

  // limite de tentativas com erro de API (evita loop eterno se o Nibo cair)
  let tentativasErro = 0
  try {
    tentativasErro = $app.findRecordsByFilter(
      'integration_tasks',
      "title ~ '0295-backfill:ERRO'",
      '',
      100,
      0,
    ).length
  } catch (_) {}
  if (tentativasErro >= 5) {
    try {
      const rec = new Record($app.findCollectionByNameOrId('integration_tasks'))
      rec.set('title', '0295-backfill:PROVA (cancelado por erro repetido do Nibo)')
      rec.set('area', 'banco')
      rec.set('state', 'cancelado')
      rec.set('priority', 'baixa')
      rec.set(
        'source_note',
        '0295-backfill:PROVA — 5+ tentativas com erro de API; backfill cancelado sem vincular. Nada foi alterado.',
      )
      $app.save(rec)
    } catch (_) {}
    try {
      cronRemove('nibo-0295-backfill-once')
    } catch (_) {}
    return
  }

  // conta alvo: RPA ITAU 71227-2 (id confirmado no registro de bank_accounts;
  // nibo_account_id vem do proprio registro, sem hardcode de UUID)
  const contaAlvoId = 'e37xaqf92twtybn'
  let contaAlvo = null
  try {
    contaAlvo = $app.findRecordById('bank_accounts', contaAlvoId)
  } catch (_) {}
  if (!contaAlvo) {
    console.log('[0295] conta alvo ' + contaAlvoId + ' nao encontrada — aborta')
    return
  }
  const niboContaAlvo = String(contaAlvo.getString('nibo_account_id') || '').trim()
  if (!niboContaAlvo) {
    console.log('[0295] conta alvo sem nibo_account_id — aborta')
    return
  }

  const resumo = {
    inicio: new Date().toISOString(),
    contaAlvoId: contaAlvoId,
    niboContaAlvo: niboContaAlvo,
    amostra: [],
    pagar: { antes: 0, total: 0, vinculados: 0, depois: 0 },
    receber: { antes: 0, total: 0, vinculados: 0, depois: 0 },
    semProva: [],
    saldoCalculado: null,
    saldoEsperado: -3259.61,
  }

  // contagem por filtro de STRING simples (padrao que funciona na JSVM)
  const contar = (col) => {
    try {
      return $app.findRecordsByFilter(col, 'bank_account_id = "' + contaAlvoId + '"', '', 50000, 0)
        .length
    } catch (err) {
      console.log('[0295-ERR] contar ' + col + ': ' + String(err).slice(0, 160))
      return -1
    }
  }
  resumo.pagar.antes = contar('accounts_payable')
  resumo.receber.antes = contar('accounts_receivable')

  const base = 'https://api.nibo.com.br/empresas/v1'
  const headers = { ApiToken: token, 'Content-Type': 'application/json' }
  let apiErro = ''
  const chamar = (rota, filtro, orderby) => {
    const out = []
    let skip = 0
    for (let p = 0; p < 20; p++) {
      let url = base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(orderby)
      if (filtro) url += '&$filter=' + encodeURIComponent(filtro)
      let res = null
      try {
        res = $http.send({ url: url, method: 'GET', headers: headers, timeout: 45 })
      } catch (err) {
        apiErro = String(err).slice(0, 200) + ' em ' + rota
        return { erro: apiErro, itens: out }
      }
      if (res.statusCode !== 200) {
        apiErro = 'HTTP ' + res.statusCode + ' em ' + rota
        return { erro: apiErro, itens: out }
      }
      const itens = (res.json && res.json.items) || []
      for (let i = 0; i < itens.length; i++) out.push(itens[i])
      if (itens.length < 500) break
      skip += 500
    }
    return { erro: '', itens: out }
  }

  // accountId na raiz do item (schedule) ou da baixa (payments/receipts)
  const accDe = (item) =>
    String(
      item.accountId ||
        (item.account && item.account.id) ||
        (item.payment && item.payment.accountId) ||
        '',
    )

  // PASSO 1: varre a competencia inteira (2025-01..2026-12) e monta o mapa
  // nibo_schedule_id -> accountId Nibo (schedules + baixas)
  const mapa = {}
  for (let ano = 2025; ano <= 2026; ano++) {
    for (let mes = 1; mes <= 12; mes++) {
      const fSched = 'year(dueDate) eq ' + ano + ' AND month(dueDate) eq ' + mes
      const fBaixa = 'year(date) eq ' + ano + ' AND month(date) eq ' + mes
      const rotas = [
        ['/schedules/debit', fSched, 'dueDate'],
        ['/schedules/credit', fSched, 'dueDate'],
        ['/payments', fBaixa, 'date'],
        ['/receipts', fBaixa, 'date'],
      ]
      for (let ri = 0; ri < rotas.length; ri++) {
        const r = chamar(rotas[ri][0], rotas[ri][1], rotas[ri][2])
        for (let i = 0; i < r.itens.length; i++) {
          const sid = String(r.itens[i].scheduleId || '')
          const acc = accDe(r.itens[i])
          if (sid && acc && !mapa[sid]) mapa[sid] = acc
        }
      }
      if (apiErro) break
    }
    if (apiErro) break
  }
  resumo.mapaSchedules = Object.keys(mapa).length

  // PASSO 2: consulta PELO PROPRIO schedule quem sobrou sem prova (o caminho
  // que sempre devolve: baixas filtradas por scheduleId)
  let fallbackConsultas = 0
  const provarPorSchedule = (sid) => {
    if (mapa[sid]) return mapa[sid]
    if (fallbackConsultas >= 600) return ''
    fallbackConsultas++
    const rotas = [
      ['/payments', "scheduleId eq '" + sid + "'"],
      ['/receipts', "scheduleId eq '" + sid + "'"],
    ]
    for (let ri = 0; ri < rotas.length; ri++) {
      const r = chamar(rotas[ri][0], rotas[ri][1], 'date')
      for (let i = 0; i < r.itens.length; i++) {
        const s = String(r.itens[i].scheduleId || sid)
        const acc = accDe(r.itens[i])
        if (s && acc && !mapa[s]) mapa[s] = acc
      }
      if (apiErro) return ''
    }
    return mapa[sid] || ''
  }

  const vincular = (col, chaveResumo) => {
    const r = resumo[chaveResumo]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(
        col,
        'bank_account_id = "" && nibo_schedule_id != ""',
        'created',
        50000,
        0,
      )
    } catch (err) {
      console.log('[0295-ERR] listar ' + col + ': ' + String(err).slice(0, 160))
      return
    }
    r.total = recs.length
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i]
      const sid = String(rec.getString('nibo_schedule_id') || '').trim()
      if (!sid) continue
      const acc = provarPorSchedule(sid)
      if (acc !== niboContaAlvo) {
        // sem prova inequivoca: nao vincula; registra ate 30 sem prova
        if (resumo.semProva.length < 30)
          resumo.semProva.push({
            col: col,
            id: rec.id,
            desc: String(rec.getString('description') || '').slice(0, 50),
            valor: rec.getDouble('amount'),
            sid: sid.slice(0, 12),
          })
        continue
      }
      rec.set('bank_account_id', contaAlvoId)
      try {
        $app.save(rec)
        r.vinculados++
        if (resumo.amostra.length < 12) {
          resumo.amostra.push({
            col: col,
            id: rec.id,
            desc: String(rec.getString('description') || '').slice(0, 60),
            valor: rec.getDouble('amount'),
            status: rec.getString('status') || '',
          })
        }
      } catch (err) {
        console.log('[0295-ERR] gravar ' + col + '/' + rec.id + ': ' + String(err).slice(0, 160))
      }
    }
    r.depois = contar(col)
  }

  vincular('accounts_payable', 'pagar')
  vincular('accounts_receivable', 'receber')
  resumo.fallbackConsultas = fallbackConsultas

  // saldo calculado da 71227-2 (decisao do dono 30/12): initial_balance (0) +
  // recebimentos pagos vinculados - pagamentos pagos vinculados
  let totPag = 0
  let totRec = 0
  try {
    const pgs = $app.findRecordsByFilter(
      'accounts_payable',
      'bank_account_id = "' + contaAlvoId + '" && status = "pago"',
      '',
      50000,
      0,
    )
    for (let i = 0; i < pgs.length; i++) totPag += pgs[i].getDouble('amount')
    const rcs = $app.findRecordsByFilter(
      'accounts_receivable',
      'bank_account_id = "' + contaAlvoId + '" && status = "pago"',
      '',
      50000,
      0,
    )
    for (let i = 0; i < rcs.length; i++) totRec += rcs[i].getDouble('amount')
  } catch (err) {
    console.log('[0295-ERR] saldo: ' + String(err).slice(0, 160))
  }
  resumo.saldoCalculado = Math.round((totRec - totPag) * 100) / 100
  resumo.saldoOk = Math.abs(resumo.saldoCalculado - resumo.saldoEsperado) < 0.01
  resumo.fim = new Date().toISOString()

  console.log('[0295-RUNNER] ' + JSON.stringify(resumo).slice(0, 1800))

  // prova em integration_tasks (campos REAIS da colecao: title/area/state/
  // source_note/priority) e desativacao do cron
  const rec = new Record($app.findCollectionByNameOrId('integration_tasks'))
  if (apiErro && resumo.pagar.vinculados === 0 && resumo.receber.vinculados === 0) {
    // erro de API sem nenhum vinculo: registra tentativa e permite retry
    rec.set('title', '0295-backfill:ERRO#' + (tentativasErro + 1))
    rec.set('area', 'banco')
    rec.set('state', 'pendente')
    rec.set('priority', 'baixa')
    rec.set('source_note', '0295-backfill:ERRO — ' + apiErro)
  } else {
    rec.set('title', '0295-backfill:PROVA — vínculo bancário RPA ITAU 71227-2')
    rec.set('area', 'banco')
    rec.set('state', resumo.semProva.length > 0 ? 'aguardando_terceiro' : 'concluido')
    rec.set('priority', 'baixa')
    rec.set('source_note', '0295-backfill:PROVA — ' + JSON.stringify(resumo).slice(0, 1400))
    rec.set(
      'next_step',
      resumo.semProva.length > 0
        ? resumo.semProva.length +
            ' lancamento(s) ficaram SEM prova no Nibo (lista no source_note) — nao vincular por adivinhacao'
        : 'Backfill concluído — conferir saldo da 71227-2 no cartão Saldo',
    )
  }
  try {
    $app.save(rec)
  } catch (err) {
    console.log('[0295] falha ao gravar integration_tasks: ' + String(err).slice(0, 160))
  }

  try {
    cronRemove('nibo-0295-backfill-once')
  } catch (_) {
    try {
      $cron.remove('nibo-0295-backfill-once')
    } catch (_) {}
  }
})
