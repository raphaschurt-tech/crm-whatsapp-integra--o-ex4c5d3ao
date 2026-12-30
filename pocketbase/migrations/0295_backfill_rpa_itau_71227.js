// 0295 — Backfill DIRIGIDO: vincula os lancamentos da conta RPA ITAU 71227-2
// (bank_accounts e37xaqf92twtybn, Nibo f8c07c51-90fc-4bac-b0e4-1e3eae104e74)
// que ficaram sem bank_account_id por terem descricao generica ("Ferias",
// "Vale", "2 Parcela", "Transferencia entre contas") — sem numero de conta no
// texto e sem nibo_account_id no lancamento, a migration 0294 nao teve prova
// para ligalos. AUTOR: Sistemas (30/12/2026), a pedido do dono.
//
// MECANISMO (o mesmo do nibo_sync.js, que ja funciona em producao): percorre
// mes a mes /schedules/debit e /schedules/credit (e as baixas /payments e
// /receipts) e verifica, NO CLIENTE, se o accountId do schedule (ou da baixa)
// e o da conta 71227-2. Nao depende de $filter por accountId na API. Schedule
// ou baixa apontando para a conta = prova inequivoca -> preenche o vinculo.
// Credencial: segredo NIBO_API_TOKEN (header ApiToken), como nos hooks.
//
// PROVA: grava o resumo (contagens ANTES/DEPOIS por colecao, amostra real,
// saldo calculado) em UMA tarefa de integracao (upsert por titulo) e loga
// [0295-BACKFILL] — o console de migration nao aparece no stream de hooks,
// entao a prova fica em integration_tasks, visivel ao dono.
//
// O QUE ELA NAO FAZ (guard do dono):
//   - NAO mexe em initial_balance de nenhuma conta (decisao 30/12: fica 0).
//   - NAO mexe em status, valor, data, categoria, fornecedor: SO o vinculo.
//   - NAO apaga nem troca vinculo ja preenchido (so preenche vazio).
//   - NAO toca em registros sem nibo_schedule_id nem em outras contas.
//   - Idempotente: em banco vazio/outras copias nao ha conta alvo (ou nao ha
//     lancamento Nibo) e ela termina sem alterar nada (no-op com motivo).
migrate(
  (app) => {
    const ALVO_CRM = 'e37xaqf92twtybn' // RPA ITAU 71227-2
    const ALVO_NIBO = 'f8c07c51-90fc-4bac-b0e4-1e3eae104e74'
    const SALDO_ESPERADO = -3259.61

    const resumo = {
      migration: '0295',
      conta: ALVO_CRM + ' (71227-2)',
      ok: false,
      motivo: '',
      schedules_da_conta: 0,
      pagar: { antes: 0, depois: 0, total: 0, vinculados: 0, erro_gravacao: 0 },
      receber: { antes: 0, depois: 0, total: 0, vinculados: 0, erro_gravacao: 0 },
      sem_prova: [],
      amostra: [],
      saldo: {
        initial_balance: 0,
        recebimentos_pagos: 0,
        pagamentos_pagos: 0,
        calculado: 0,
        esperado: SALDO_ESPERADO,
        fecha: false,
      },
      erros_api: [],
    }

    // grava o resumo em UMA tarefa de integracao (upsert por titulo) — canal de
    // prova visivel ao dono; em copia sem a colecao, apenas loga.
    function persistir(estado, proximoPasso) {
      try {
        const nota = JSON.stringify(resumo)
        let existente = null
        try {
          const achou = app.findRecordsByFilter(
            'integration_tasks',
            'title = "Backfill vinculo conta 71227-2 (0295)"',
            '',
            1,
            0,
          )
          if (achou.length > 0) existente = achou[0]
        } catch (_) {}
        if (existente) {
          existente.set('source_note', nota)
          existente.set('state', estado)
          existente.set('next_step', proximoPasso)
          app.save(existente)
        } else {
          const rec = new Record(app.findCollectionByNameOrId('integration_tasks'))
          rec.set('title', 'Backfill vinculo conta 71227-2 (0295)')
          rec.set('area', 'banco')
          rec.set('state', estado)
          rec.set('owner_name', 'Sistema — migration 0295')
          rec.set('source_note', nota)
          rec.set('next_step', proximoPasso)
          app.save(rec)
        }
      } catch (err) {
        console.log('[0295-ERR] persistir resumo: ' + String(err).slice(0, 200))
      }
      console.log('[0295-BACKFILL] ' + JSON.stringify(resumo))
    }

    // ---- 1. confirma o de-para contra o registro real da conta
    let contaOk = false
    try {
      const c = app.findRecordById('bank_accounts', ALVO_CRM)
      contaOk =
        String(c.getString('nibo_account_id') || '').trim() === ALVO_NIBO &&
        String(c.getString('account_number') || '').trim() === '71227-2'
    } catch (err) {
      resumo.motivo = 'conta alvo ausente: ' + String(err).slice(0, 120)
    }
    if (!contaOk) {
      if (!resumo.motivo) resumo.motivo = 'nibo_account_id/account_number divergentes na conta alvo'
      persistir('aguardando_terceiro', 'Conta alvo nao encontrada com nibo_account_id esperado')
      return
    }

    // ---- 2. credencial (mesmo segredo dos hooks de sync)
    let token = ''
    try {
      token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    } catch (err) {
      resumo.motivo = 'segredo NIBO_API_TOKEN indisponivel: ' + String(err).slice(0, 120)
      persistir('aguardando_terceiro', 'Configurar segredo NIBO_API_TOKEN e reaplicar')
      return
    }
    if (!token) {
      resumo.motivo = 'segredo NIBO_API_TOKEN vazio'
      persistir('aguardando_terceiro', 'Configurar segredo NIBO_API_TOKEN e reaplicar')
      return
    }

    // ---- 3. pull Nibo mes a mes (padrao do nibo_sync.js) e prova por accountId
    const base = 'https://api.nibo.com.br/empresas/v1'
    const headers = { ApiToken: token, 'Content-Type': 'application/json' }
    function chamar(rota, filtro, orderby) {
      const out = []
      let skip = 0
      for (let p = 0; p < 20; p++) {
        let url =
          base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(orderby)
        if (filtro) url += '&$filter=' + encodeURIComponent(filtro)
        let res = null
        try {
          res = $http.send({ url: url, method: 'GET', headers: headers, timeout: 45 })
        } catch (err) {
          resumo.erros_api.push('rede ' + rota + ': ' + String(err).slice(0, 120))
          return out
        }
        if (res.statusCode !== 200) {
          resumo.erros_api.push('HTTP ' + res.statusCode + ' em ' + rota)
          return out
        }
        const itens = (res.json || {}).items || []
        for (let i = 0; i < itens.length; i++) out.push(itens[i])
        if (itens.length < 500) break
        skip += 500
      }
      return out
    }

    const prova = {} // nibo_schedule_id -> colecao CRM
    const agora = new Date()
    for (let off = -6; off <= 1; off++) {
      const d = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() + off, 1))
      const ano = d.getUTCFullYear()
      const mes = d.getUTCMonth() + 1
      const filtro = 'year(dueDate) eq ' + ano + ' AND month(dueDate) eq ' + mes

      const pares = [
        {
          rota: '/schedules/debit',
          baixa: '/payments',
          col: 'accounts_payable',
          campoData: 'date',
        },
        {
          rota: '/schedules/credit',
          baixa: '/receipts',
          col: 'accounts_receivable',
          campoData: 'date',
        },
      ]
      for (let pi = 0; pi < pares.length; pi++) {
        const p = pares[pi]
        // baixas do mes: scheduleId -> accountId (fonte extra de prova)
        const baixas = {}
        try {
          const bs = chamar(p.baixa, 'year(date) eq ' + ano + ' AND month(date) eq ' + mes, 'date')
          for (let i = 0; i < bs.length; i++) {
            const sid = String(bs[i].scheduleId || '')
            if (sid && !baixas[sid]) baixas[sid] = String(bs[i].accountId || '')
          }
        } catch (_) {}
        const itens = chamar(p.rota, filtro, 'dueDate')
        for (let i = 0; i < itens.length; i++) {
          const item = itens[i]
          const sid = String(item.scheduleId || '')
          if (!sid) continue
          const acc = String(
            item.accountId || (item.account && item.account.id) || baixas[sid] || '',
          )
          if (acc === ALVO_NIBO) prova[sid] = p.col
        }
      }
    }
    resumo.schedules_da_conta = Object.keys(prova).length
    if (resumo.erros_api.length > 0) {
      resumo.motivo = 'API do Nibo respondeu erro: ' + resumo.erros_api[0]
      persistir('aguardando_terceiro', 'Revisar erro de API do Nibo e reaplicar a migration 0295')
      return
    }
    if (resumo.schedules_da_conta === 0) {
      resumo.motivo =
        'Nibo nao devolveu schedule nenhum com accountId da conta 71227-2 na janela consultada'
      persistir('aguardando_terceiro', 'Conferir no Nibo a conta da 71227-2 e reaplicar se mudar')
      return
    }

    // ---- 4. contagem ANTES e backfill (so preenche vinculo vazio)
    function contar(col, filtro) {
      try {
        return app.findRecordsByFilter(col, filtro, '', 20000, 0).length
      } catch (_) {
        return -1
      }
    }
    function backfill(col, chave) {
      const r = resumo[chave]
      r.antes = contar(col, 'bank_account_id != ""')
      let recs = []
      try {
        recs = app.findRecordsByFilter(
          col,
          'bank_account_id = "" && nibo_schedule_id != ""',
          'created',
          20000,
          0,
        )
      } catch (err) {
        resumo.erros_api.push('listar ' + col + ': ' + String(err).slice(0, 120))
        return
      }
      for (let i = 0; i < recs.length; i++) {
        const rec = recs[i]
        const sid = String(rec.getString('nibo_schedule_id') || '').trim()
        if (prova[sid] !== col) {
          if (resumo.sem_prova.length < 20) {
            resumo.sem_prova.push({
              col: col,
              id: rec.id,
              desc: String(rec.getString('description') || '').slice(0, 50),
              valor: Number(rec.getNumber('amount') || 0),
              sid: sid.slice(0, 8) + '…',
              motivo: 'Nibo nao apontou essa schedule para a conta 71227-2',
            })
          }
          continue
        }
        r.total++
        rec.set('bank_account_id', ALVO_CRM)
        try {
          app.save(rec)
          r.vinculados++
          if (resumo.amostra.length < 12) {
            resumo.amostra.push({
              col: col,
              id: rec.id,
              desc: String(rec.getString('description') || '').slice(0, 50),
              valor: Number(rec.getNumber('amount') || 0),
              status: rec.getString('status') || '',
              conta: ALVO_CRM,
            })
          }
        } catch (err) {
          r.erro_gravacao++
          resumo.erros_api.push('gravar ' + col + '/' + rec.id + ': ' + String(err).slice(0, 120))
        }
      }
      r.depois = contar(col, 'bank_account_id != ""')
    }
    backfill('accounts_payable', 'pagar')
    backfill('accounts_receivable', 'receber')

    // ---- 5. saldo calculado da 71227-2 (initial_balance 0 + movimento pago)
    function somarPago(col) {
      let total = 0
      try {
        const recs = app.findRecordsByFilter(
          col,
          'status = "pago" && bank_account_id = "' + ALVO_CRM + '"',
          '',
          20000,
          0,
        )
        for (let i = 0; i < recs.length; i++) total += Number(recs[i].getNumber('amount') || 0)
      } catch (_) {}
      return Math.round(total * 100) / 100
    }
    resumo.saldo.recebimentos_pagos = somarPago('accounts_receivable')
    resumo.saldo.pagamentos_pagos = somarPago('accounts_payable')
    resumo.saldo.calculado =
      Math.round((resumo.saldo.recebimentos_pagos - resumo.saldo.pagamentos_pagos) * 100) / 100
    resumo.saldo.fecha = Math.abs(resumo.saldo.calculado - SALDO_ESPERADO) < 0.01
    resumo.ok = true

    if (resumo.saldo.fecha) {
      persistir('concluido', 'Saldo conferido: conferir o cartao Saldo da conta no CRM')
    } else {
      persistir(
        'pendente',
        'Saldo calculado diverge de -3.259,61 — NAO forcado; conferir lancamentos faltantes no Nibo',
      )
    }
  },
  (app) => {
    // Nao desfaz: o vinculo vem da fonte (Nibo apontou o schedule para a conta
    // 71227-2). Reaplicar e no-op: so preenche vinculo vazio com prova nova.
    void app
  },
)
