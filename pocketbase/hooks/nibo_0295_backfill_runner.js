// [0295-RUNNER] Backfill dirigido (pedido do dono, 30/12/2026): vincular os
// lancamentos SEM bank_account_id da conta RPA ITAU 71227-2 usando o
// nibo_schedule_id contra a API do Nibo — a baixa (payments/receipts) e o
// proprio schedule trazem o accountId; mesmo mecanismo e credenciais do
// nibo_sync.js (segredo NIBO_API_TOKEN, header "ApiToken", OData).
//
// NAO TOCA em mais nada (guard do dono): sem frontend, sem alterar os hooks
// de sync (guard 0.0.1166 fica intocado), sem initial_balance (fica 0 em
// todas as contas — decisao 30/12), sem status/valor/data/categoria, sem
// outras contas, sem tocar em vinculos ja preenchidos (JUROS/IOF
// 61251-4/61252-2, Mercado Pago). SO preenche bank_account_id vazio e somente
// quando a prova e inequivoca (schedule/baixa apontando para a conta Nibo da
// 71227-2).
//
// POR QUE HOOK E NAO MIGRATION: o callback migrate() do JSVM NAO tem
// $http.send nem $secrets.get (0295 tentou e rodou sem efeito). O cron roda
// em janela de 2 minutos, executa UMA vez e a re-execucao e bloqueada pela
// prova gravada em integration_tasks (idempotente: rodar de novo = 0
// mudanca, pois so preenche vinculo vazio).
//
// PROVA: console.log [0295-RUNNER] + registro em integration_tasks
// (source = '0295-backfill') com contagem antes/depois por colecao, amostra
// real e saldo calculado comparado ao esperado (-3.259,61).
cronAdd('nibo-0295-backfill-once', '*/2 * * * *', () => {
  // gate anti-reprocessamento: se a prova de conclusao ja existe, desliga
  let prova = null
  try {
    prova = $app.findFirstRecordByFilter('integration_tasks', "source = '0295-backfill'")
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

  // conta alvo: RPA ITAU 71227-2 (id confirmado no registro de bank_accounts;
  // nibo_account_id vem do proprio registro, sem hardcode)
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
    saldoCalculado: null,
    saldoEsperado: -3259.61,
  }

  const contar = (col) => {
    try {
      return $app.countRecords(col, 'bank_account_id = {:c}', { c: contaAlvoId })
    } catch (err) {
      console.log('[0295-ERR] contar ' + col + ': ' + String(err).slice(0, 160))
      return 0
    }
  }
  resumo.pagar.antes = contar('accounts_payable')
  resumo.receber.antes = contar('accounts_receivable')

  const base = 'https://api.nibo.com.br/empresas/v1'
  const headers = { ApiToken: token, 'Content-Type': 'application/json' }
  // paginacao OData: no maximo 500 itens por pagina e $orderby obrigatorio
  // (mesmo padrao do nibo_sync.js)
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
        return { erro: String(err).slice(0, 200), itens: out }
      }
      if (res.statusCode !== 200)
        return { erro: 'HTTP ' + res.statusCode + ' em ' + rota, itens: out }
      const itens = (res.json && res.json.items) || []
      for (let i = 0; i < itens.length; i++) out.push(itens[i])
      if (itens.length < 500) break
      skip += 500
    }
    return { erro: '', itens: out }
  }

  // MESMO MECANISMO do nibo_sync.js (upsert): accountId vem da raiz do item
  // (item.accountId / item.account.id) e, nas baixas, de payments/receipts
  const accDe = (item) => String(item.accountId || (item.account && item.account.id) || '')

  // mapa nibo_schedule_id -> accountId Nibo, varrendo a competencia dos
  // lancamentos importados (jan/2025 a jan/2026, janela ampla a pedido do dono)
  const mapa = {}
  for (let ano = 2025; ano <= 2026; ano++) {
    for (let mes = 1; mes <= 12; mes++) {
      if (ano === 2026 && mes > 1) break
      const fSched = 'year(dueDate) eq ' + ano + ' AND month(dueDate) eq ' + mes
      const d = chamar('/schedules/debit', fSched, 'dueDate')
      for (let i = 0; i < d.itens.length; i++) {
        const sid = String(d.itens[i].scheduleId || '')
        const acc = accDe(d.itens[i])
        if (sid && acc) mapa[sid] = acc
      }
      const c = chamar('/schedules/credit', fSched, 'dueDate')
      for (let i = 0; i < c.itens.length; i++) {
        const sid = String(c.itens[i].scheduleId || '')
        const acc = accDe(c.itens[i])
        if (sid && acc) mapa[sid] = acc
      }
      const p = chamar('/payments', 'year(date) eq ' + ano + ' AND month(date) eq ' + mes, 'date')
      for (let i = 0; i < p.itens.length; i++) {
        const sid = String(p.itens[i].scheduleId || '')
        const acc = String(p.itens[i].accountId || '')
        if (sid && acc && !mapa[sid]) mapa[sid] = acc
      }
      const r = chamar('/receipts', 'year(date) eq ' + ano + ' AND month(date) eq ' + mes, 'date')
      for (let i = 0; i < r.itens.length; i++) {
        const sid = String(r.itens[i].scheduleId || '')
        const acc = String(r.itens[i].accountId || '')
        if (sid && acc && !mapa[sid]) mapa[sid] = acc
      }
    }
  }
  resumo.mapaSchedules = Object.keys(mapa).length

  const vincular = (col, chaveResumo) => {
    const r = resumo[chaveResumo]
    let recs = []
    try {
      recs = $app.findRecordsByFilter(
        col,
        'bank_account_id = "" && nibo_schedule_id != ""',
        'created',
        20000,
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
      const acc = sid ? mapa[sid] || '' : ''
      if (acc !== niboContaAlvo) continue // sem prova inequivoca: nao vincula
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

  // saldo calculado da 71227-2 (decisao do dono 30/12): initial_balance 0 +
  // recebimentos pagos vinculados - pagamentos pagos vinculados
  let totPag = 0
  let totRec = 0
  try {
    const pgs = $app.findRecordsByFilter(
      'accounts_payable',
      'bank_account_id = {:c} && status = "pago"',
      '',
      20000,
      0,
      { c: contaAlvoId },
    )
    for (let i = 0; i < pgs.length; i++) totPag += pgs[i].getDouble('amount')
    const rcs = $app.findRecordsByFilter(
      'accounts_receivable',
      'bank_account_id = {:c} && status = "pago"',
      '',
      20000,
      0,
      { c: contaAlvoId },
    )
    for (let i = 0; i < rcs.length; i++) totRec += rcs[i].getDouble('amount')
  } catch (_) {}
  resumo.saldoCalculado = Math.round((totRec - totPag) * 100) / 100
  resumo.fim = new Date().toISOString()

  console.log('[0295-RUNNER] ' + JSON.stringify(resumo).slice(0, 1800))

  // prova legivel pelo dono na tela de tarefas de integracao (e gate do cron)
  const rec = new Record($app.findCollectionByNameOrId('integration_tasks'))
  rec.set('title', 'Backfill 0295 — vínculo bancário RPA ITAU 71227-2 (concluído)')
  rec.set('description', 'Resumo: ' + JSON.stringify(resumo).slice(0, 1500))
  rec.set('status', 'done')
  rec.set('source', '0295-backfill')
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
