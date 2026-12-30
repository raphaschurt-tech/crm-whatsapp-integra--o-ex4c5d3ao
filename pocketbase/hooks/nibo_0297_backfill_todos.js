// [0297] Backfill DEFINITIVO do vinculo bancario (pedido do dono, 30/12/2026):
// vincular TODOS os lancamentos PAGOS (accounts_payable + accounts_receivable)
// que estao com bank_account_id vazio, pelo nibo_schedule_id de cada um contra
// a API do Nibo — a baixa (payments/receipts) e o proprio schedule trazem o
// accountId da conta de origem. O accountId tem que casar EXATAMENTE com o
// nibo_account_id de um registro de bank_accounts (sem hardcode de UUID).
//
// SUBSTITUI o nibo_0295_backfill_runner.js (que se restringia a conta RPA ITAU
// 71227-2 e so vinculou 2 registros). O cron dele e' aposentado e este assume
// o ciclo */3. O cron DIARIO de sync das 06:00 (nibo_sync_cron.js) NAO e'
// tocado — o guard do vinculo la (so escreve na criacao ou preenchendo vazio)
// continua intacto.
//
// REGRAS (guard do dono, 30/12/2026):
//  - SO preenche bank_account_id VAZIO. Nao apaga, nao troca, nao mexe em
//    vinculo ja preenchido.
//  - Nao mexe em initial_balance (fica 0), status, valor, data, categoria,
//    fornecedor, frontend nem nos hooks de sync.
//  - Sem nibo_schedule_id, ou Nibo sem prova inequivoca da conta de origem
//    (accountId vazio ou sem correspondencia em bank_accounts): fica SEM
//    vinculo e vai para a contagem/amostra "semProva" da prova gravada —
//    NUNCA adivinha por texto.
//  - Lancamentos PENDENTES sem vinculo NAO sao tocados (escopo do dono: pagos).
//
// PROVA: integration_tasks (title/area/state/source_note/next_step, campos
// reais da colecao), upsert por titulo fixo "0297-backfill:PROVA". Quando nao
// sobra nada sem processar viavel, grava a prova final e se desliga
// (cronRemove). Erro repetido de API (5+) grava "cancelado" e desliga.
cronAdd('nibo-0297-backfill-todos', '*/3 * * * *', () => {
  // ---- gate: prova final ja existe -> desliga o cron
  let prova = null
  try {
    prova = $app.findFirstRecordByFilter('integration_tasks', "title ~ '0297-backfill:PROVA'")
  } catch (_) {}
  if (prova) {
    try {
      cronRemove('nibo-0297-backfill-todos')
    } catch (_) {
      try {
        $cron.remove('nibo-0297-backfill-todos')
      } catch (_) {}
    }
    return
  }

  const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
  if (!token) {
    console.log('[0297] segredo NIBO_API_TOKEN ausente — sem backfill')
    return
  }

  // limite de tentativas com erro de API (evita loop eterno se o Nibo cair)
  let tentativasErro = 0
  try {
    tentativasErro = $app.findRecordsByFilter(
      'integration_tasks',
      "title ~ '0297-backfill:ERRO'",
      '',
      100,
      0,
    ).length
  } catch (_) {}
  if (tentativasErro >= 5) {
    try {
      const rec = new Record($app.findCollectionByNameOrId('integration_tasks'))
      rec.set('title', '0297-backfill:PROVA (cancelado por erro repetido do Nibo)')
      rec.set('area', 'banco')
      rec.set('state', 'cancelado')
      rec.set('priority', 'baixa')
      rec.set(
        'source_note',
        '0297-backfill:PROVA — 5+ tentativas com erro de API do Nibo; backfill cancelado sem vincular. Nada foi alterado.',
      )
      $app.save(rec)
    } catch (_) {}
    try {
      cronRemove('nibo-0297-backfill-todos')
    } catch (_) {}
    return
  }

  // ---- de-para de contas: nibo_account_id -> id no CRM (sem hardcode de UUID)
  const contaPorNibo = {}
  try {
    const bas = $app.findRecordsByFilter('bank_accounts', 'id != ""', '', 200, 0)
    for (let i = 0; i < bas.length; i++) {
      const nid = String(bas[i].getString('nibo_account_id') || '').trim()
      if (nid) contaPorNibo[nid] = bas[i].id
    }
  } catch (err) {
    console.log('[0297-ERR] listar bank_accounts: ' + String(err).slice(0, 160))
  }

  const resumo = {
    inicio: new Date().toISOString(),
    contasMapeadas: Object.keys(contaPorNibo).length,
    mapaSchedules: 0,
    fallbackConsultas: 0,
    amostra: [],
    pagar: { total: 0, semSchedule: 0, vinculados: 0, semProva: 0 },
    receber: { total: 0, semSchedule: 0, vinculados: 0, semProva: 0 },
    saldosPorConta: [],
    semProva: [],
  }

  // ---- API Nibo (mesmo mecanismo do nibo_sync.js: ApiToken, OData, 500/pag)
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

  // accountId na raiz do item (schedule ou baixa)
  const accDe = (item) =>
    String(
      item.accountId ||
        (item.account && item.account.id) ||
        (item.payment && item.payment.accountId) ||
        '',
    )

  // PASSO 1: varre a competencia inteira (2025-01..2026-12) e monta o mapa
  // nibo_schedule_id -> accountId Nibo (schedules + baixas, pagar e receber).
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
        if (apiErro) break
      }
      if (apiErro) break
    }
    if (apiErro) break
  }
  resumo.mapaSchedules = Object.keys(mapa).length

  // PASSO 2: para quem sobrou sem prova no mapa, consulta PELO PROPRIO
  // schedule (baixas filtradas por scheduleId — o caminho que sempre devolve).
  const provarPorSchedule = (sid) => {
    if (mapa[sid]) return mapa[sid]
    if (resumo.fallbackConsultas >= 800) return ''
    resumo.fallbackConsultas++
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

  // PASSO 3: vincula — SO pagos, SO vinculo vazio, SO com prova inequivoca
  // (accountId da baixa/schedule == nibo_account_id de uma conta em
  // bank_accounts). Pagos primeiro (escopo do dono); pendentes nem entram.
  const vincular = (col, chaveResumo, status) => {
    const r = resumo[chaveResumo]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(
        col,
        'bank_account_id = "" && nibo_schedule_id != "" && status = "' + status + '"',
        'created',
        50000,
        0,
      )
    } catch (err) {
      console.log('[0297-ERR] listar ' + col + ': ' + String(err).slice(0, 160))
      return
    }
    r.total += recs.length
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i]
      const sid = String(rec.getString('nibo_schedule_id') || '').trim()
      if (!sid) {
        r.semSchedule++
        continue
      }
      const accNibo = provarPorSchedule(sid)
      const contaCrm = accNibo ? contaPorNibo[accNibo] || '' : ''
      if (!contaCrm) {
        r.semProva++
        if (resumo.semProva.length < 40)
          resumo.semProva.push({
            col: col,
            id: rec.id,
            desc: String(rec.getString('description') || '').slice(0, 50),
            valor: rec.getFloat('amount'),
            sid: sid.slice(0, 12),
          })
        continue
      }
      rec.set('bank_account_id', contaCrm)
      try {
        $app.save(rec)
        r.vinculados++
        if (resumo.amostra.length < 20) {
          resumo.amostra.push({
            col: col,
            id: rec.id,
            desc: String(rec.getString('description') || '').slice(0, 60),
            valor: rec.getFloat('amount'),
            status: rec.getString('status') || '',
            conta: contaCrm,
          })
        }
      } catch (err) {
        console.log('[0297-ERR] gravar ' + col + '/' + rec.id + ': ' + String(err).slice(0, 160))
      }
    }
  }

  vincular('accounts_payable', 'pagar', 'pago')
  vincular('accounts_receivable', 'receber', 'pago')

  // PASSO 4: saldo calculado por conta (decisao do dono 30/12: saldos corretos
  // = initial_balance (0) + recebimentos pagos vinculados - pagamentos pagos
  // vinculados). So prova, nao altera nada.
  try {
    const bas = $app.findRecordsByFilter('bank_accounts', 'id != ""', '', 200, 0)
    for (let bi = 0; bi < bas.length; bi++) {
      const c = bas[bi]
      let totPag = 0
      let totRec = 0
      try {
        const pgs = $app.findRecordsByFilter(
          'accounts_payable',
          'bank_account_id = "' + c.id + '" && status = "pago"',
          '',
          50000,
          0,
        )
        for (let i = 0; i < pgs.length; i++) totPag += pgs[i].getFloat('amount')
        const rcs = $app.findRecordsByFilter(
          'accounts_receivable',
          'bank_account_id = "' + c.id + '" && status = "pago"',
          '',
          50000,
          0,
        )
        for (let i = 0; i < rcs.length; i++) totRec += rcs[i].getFloat('amount')
      } catch (_) {}
      resumo.saldosPorConta.push({
        id: c.id,
        apelido: c.getString('nickname') || '',
        numero: c.getString('account_number') || '',
        saldo: Math.round((totRec - totPag) * 100) / 100,
      })
    }
  } catch (err) {
    console.log('[0297-ERR] saldos: ' + String(err).slice(0, 160))
  }

  resumo.fim = new Date().toISOString()
  console.log('[0297-RUNNER] ' + JSON.stringify(resumo).slice(0, 1800))

  // ---- prova em integration_tasks (campos reais da colecao) e desativacao
  const restouSemProva = resumo.pagar.semProva + resumo.receber.semProva > 0
  const podeFinalizar = !apiErro && resumo.fallbackConsultas < 800
  const rec = new Record($app.findCollectionByNameOrId('integration_tasks'))
  if (apiErro && resumo.pagar.vinculados === 0 && resumo.receber.vinculados === 0) {
    // erro de API sem nenhum vinculo nesta rodada: registra tentativa, permite retry
    rec.set('title', '0297-backfill:ERRO#' + (tentativasErro + 1))
    rec.set('area', 'banco')
    rec.set('state', 'pendente')
    rec.set('priority', 'baixa')
    rec.set('source_note', '0297-backfill:ERRO — ' + apiErro)
  } else if (podeFinalizar) {
    rec.set('title', '0297-backfill:PROVA — vínculo bancário de todos os lançamentos pagos')
    rec.set('area', 'banco')
    rec.set('state', restouSemProva ? 'aguardando_terceiro' : 'concluido')
    rec.set('priority', 'baixa')
    rec.set('source_note', '0297-backfill:PROVA — ' + JSON.stringify(resumo).slice(0, 1400))
    rec.set(
      'next_step',
      restouSemProva
        ? resumo.pagar.semProva +
            resumo.receber.semProva +
            ' lancamento(s) pago(s) ficaram SEM prova no Nibo (lista no source_note) — nao vincular por adivinhacao'
        : 'Backfill concluído — conferir saldos no cartão Saldo/Contas Bancárias',
    )
    try {
      $app.save(rec)
    } catch (err) {
      console.log('[0297] falha ao gravar integration_tasks: ' + String(err).slice(0, 160))
    }
    // desliga so quando gravou a prova final (ou nao ha mais o que fazer)
    if (!apiErro) {
      try {
        cronRemove('nibo-0297-backfill-todos')
      } catch (_) {
        try {
          $cron.remove('nibo-0297-backfill-todos')
        } catch (_) {}
      }
    }
  } else {
    // com erro mas ja houve vinculo nesta rodada: grava progresso parcial e
    // deixa a proxima rodada do cron continuar (nao grava prova final)
    rec.set('title', '0297-backfill:ERRO#' + (tentativasErro + 1) + ' (parcial)')
    rec.set('area', 'banco')
    rec.set('state', 'em_andamento')
    rec.set('priority', 'baixa')
    rec.set(
      'source_note',
      '0297-backfill:ERRO (parcial) — ' +
        apiErro +
        ' | vinculados nesta rodada: ' +
        (resumo.pagar.vinculados + resumo.receber.vinculados),
    )
    try {
      $app.save(rec)
    } catch (_) {}
  }
})
