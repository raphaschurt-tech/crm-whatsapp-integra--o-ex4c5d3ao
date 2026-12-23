// POST /backend/v1/nibo/push
//
// Envia do CRM para o Nibo um lancamento de contas a pagar ou a receber
// (agendamento) e, se ja estiver pago aqui, registra tambem a baixa.
//
// PEDIDO (23/12/2026, Raphael): "quero tambem mandar do CRM para o Nibo".
//
// O Nibo EXIGE na criacao:
//   conta a pagar   -> POST /v1/schedules/debit   { stakeholderId, value, scheduleDate, dueDate, categoryId }
//   conta a receber -> POST /v1/schedules/credit  { stakeholderId, scheduleDate, dueDate, categories:[{categoryId, value}] }
//   baixa paga      -> POST /v1/schedules/debit/{scheduleId}/payments { accountId, date, value }
//                      POST /v1/schedules/credit/{scheduleId}/receipts { accountId, date, value }
// Por isso o envio depende do de-para (nibo_links): categoria, fornecedor/cliente e conta.
// Sem o de-para a rota NAO inventa: responde o que falta.
//
// NUNCA duplica: se o registro ja tem nibo_schedule_id, nao reenvia.
// A baixa so e enviada se houver conta bancaria ligada (bank_accounts.nibo_account_id).
//
// REGRA DO JSVM: tudo inline dentro do callback.
routerAdd(
  'POST',
  '/backend/v1/nibo/push',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    // TRAVADO (23/12/2026): a onzset liberou a chave com a condicao "somente
    // consulta, nao crie, altere nem apague nada no Nibo sem combinar com a
    // onzset". Enquanto esse contrato valer, esta rota nao escreve no Nibo.
    // A liberacao e por segredo de ambiente (NIBO_ESCRITA_LIBERADA = "sim"),
    // para nao precisar de nova publicacao quando a onzset autorizar.
    const liberado = String($secrets.get('NIBO_ESCRITA_LIBERADA') || '').trim() === 'sim'
    if (!liberado) {
      return e.json(403, {
        ok: false,
        enviar_bloqueado: true,
        error:
          'Envio desligado: o acesso ao Nibo e somente leitura por orientacao da onzset. Para habilitar, fale com a onzset e a libere a escrita.',
      })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {}

    const col = String(body.collection || '')
    const id = String(body.id || '')
    const confirmar = body.confirmar === true
    if (col !== 'accounts_payable' && col !== 'accounts_receivable') {
      return e.json(400, {
        ok: false,
        error: 'Informe collection = accounts_payable ou accounts_receivable.',
      })
    }
    if (!id) return e.json(400, { ok: false, error: 'Informe o lancamento (id).' })

    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Chave do Nibo ausente: configure o segredo NIBO_API_TOKEN no ambiente do CRM.',
      })
    }

    let rec = null
    try {
      rec = $app.findRecordById(col, id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Lancamento nao encontrado.' })
    }

    if (String(rec.getString('nibo_schedule_id') || '').trim()) {
      return e.json(409, {
        ok: false,
        error:
          'Este lancamento ja foi enviado ao Nibo (scheduleId ' +
          rec.getString('nibo_schedule_id') +
          ').',
      })
    }

    // ---- de-para: categoria, contato (fornecedor/cliente) e conta
    const links = []
    try {
      links.push.apply(links, $app.findRecordsByFilter('nibo_links', 'id != ""', '', 2000, 0))
    } catch (_) {}
    function acharLink(tipo, crmId) {
      for (let i = 0; i < links.length; i++) {
        if (links[i].getString('tipo') === tipo && links[i].getString('crm_id') === String(crmId)) {
          return String(links[i].getString('nibo_id') || '')
        }
      }
      return ''
    }

    const faltas = []
    const catCrm = String(rec.getString('category') || '')
    const catNibo = catCrm ? acharLink('categoria', catCrm) : ''
    if (!catCrm) faltas.push('categoria (o lancamento esta sem categoria)')
    else if (!catNibo) faltas.push('categoria: sem de-para com o Nibo (Financeiro > Categorias)')

    const contatoCrm =
      col === 'accounts_payable'
        ? String(rec.getString('supplier') || '')
        : String(rec.getString('customer') || '')
    const tipoContato = col === 'accounts_payable' ? 'fornecedor' : 'cliente'
    const contatoNibo = contatoCrm
      ? acharLink(tipoContato, contatoCrm) ||
        acharLink('fornecedor', contatoCrm) ||
        acharLink('cliente', contatoCrm)
      : ''
    if (!contatoCrm)
      faltas.push(tipoContato + ' (o lancamento esta sem ' + tipoContato + ' ligado)')
    else if (!contatoNibo) faltas.push(tipoContato + ': sem de-para com o Nibo')

    const pago = String(rec.getString('status') || '') === 'pago'
    const contaCrm = String(rec.getString('bank_account_id') || '')
    let contaNibo = ''
    if (pago) {
      if (!contaCrm) faltas.push('conta bancaria (o lancamento esta pago mas sem conta)')
      else {
        try {
          contaNibo = String(
            $app.findRecordById('bank_accounts', contaCrm).getString('nibo_account_id') || '',
          )
        } catch (_) {}
        if (!contaNibo) faltas.push('conta bancaria: sem nibo_account_id (Contas Bancarias)')
      }
    }

    const valor = Number(rec.get('amount') || 0)
    if (!(valor > 0)) faltas.push('valor (o lancamento esta zerado)')
    const venc = String(rec.getString('due_date') || '').slice(0, 10)
    if (!venc) faltas.push('vencimento')

    if (faltas.length > 0) {
      return e.json(200, {
        ok: false,
        pode_enviar: false,
        faltando: faltas,
        mensagem: 'Falta o de-para antes de enviar: ' + faltas.join('; '),
      })
    }

    // ---- preview (sem confirmar) ou envio
    const base = 'https://api.nibo.com.br/empresas/v1'
    const headers = { ApiToken: token, 'Content-Type': 'application/json' }
    const hoje = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)

    const corpo = {
      stakeholderId: contatoNibo,
      description: String(rec.getString('description') || '').slice(0, 200),
      value: valor,
      scheduleDate: hoje,
      dueDate: venc,
    }
    if (col === 'accounts_payable') {
      corpo.categoryId = catNibo
    } else {
      corpo.categories = [{ categoryId: catNibo, value: valor }]
    }

    if (!confirmar) {
      return e.json(200, {
        ok: true,
        pode_enviar: true,
        previa: {
          rota:
            col === 'accounts_payable' ? 'POST /v1/schedules/debit' : 'POST /v1/schedules/credit',
          corpo: corpo,
          baixa: pago
            ? 'POST baixa com accountId + date ' +
              String(rec.getString('paid_at') || '').slice(0, 10) +
              ' + value ' +
              valor
            : '',
        },
      })
    }

    // ---- 1) agendamento
    const rota = col === 'accounts_payable' ? '/schedules/debit' : '/schedules/credit'
    let r1 = null
    try {
      r1 = $http.send({
        url: base + rota,
        method: 'POST',
        headers: headers,
        body: JSON.stringify(corpo),
        timeout: 45,
      })
    } catch (err) {
      const msg = String(err).slice(0, 300)
      rec.set('nibo_sync_status', 'erro')
      rec.set('nibo_sync_error', msg)
      try {
        $app.save(rec)
      } catch (_) {}
      return e.json(502, { ok: false, error: 'Falha de rede ao falar com o Nibo: ' + msg })
    }

    if (r1.statusCode < 200 || r1.statusCode >= 300) {
      const msg = 'HTTP ' + r1.statusCode + ' ' + JSON.stringify(r1.json || {}).slice(0, 200)
      rec.set('nibo_sync_status', 'erro')
      rec.set('nibo_sync_error', msg)
      try {
        $app.save(rec)
      } catch (_) {}
      return e.json(200, { ok: false, error: 'O Nibo recusou o agendamento: ' + msg })
    }

    const j1 = r1.json || {}
    const scheduleId = String(j1.scheduleId || (j1.value && j1.value.scheduleId) || '')
    if (!scheduleId) {
      rec.set('nibo_sync_status', 'erro')
      rec.set('nibo_sync_error', 'Resposta sem scheduleId: ' + JSON.stringify(j1).slice(0, 200))
      try {
        $app.save(rec)
      } catch (_) {}
      return e.json(200, { ok: false, error: 'O Nibo respondeu sem scheduleId.' })
    }

    rec.set('nibo_schedule_id', scheduleId)
    rec.set('nibo_sync_status', 'enviado')
    rec.set('nibo_sync_error', '')
    rec.set('nibo_synced_at', new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000Z')
    try {
      $app.save(rec)
    } catch (_) {}

    // ---- 2) baixa, se ja esta pago aqui
    let baixa = ''
    if (pago) {
      const rotaBaixa =
        col === 'accounts_payable'
          ? '/schedules/debit/' + encodeURIComponent(scheduleId) + '/payments'
          : '/schedules/credit/' + encodeURIComponent(scheduleId) + '/receipts'
      const corpoBaixa = {
        accountId: contaNibo,
        date: String(rec.getString('paid_at') || hoje).slice(0, 10),
        value: valor,
        identifier: String(rec.getString('description') || '').slice(0, 200),
      }
      let r2 = null
      try {
        r2 = $http.send({
          url: base + rotaBaixa,
          method: 'POST',
          headers: headers,
          body: JSON.stringify(corpoBaixa),
          timeout: 45,
        })
      } catch (err) {
        baixa = 'agendado, mas a baixa falhou: ' + String(err).slice(0, 150)
      }
      if (r2) {
        if (r2.statusCode >= 200 && r2.statusCode < 300) {
          baixa = 'baixa registrada no Nibo'
        } else {
          baixa = 'agendado, mas o Nibo recusou a baixa: HTTP ' + r2.statusCode
          rec.set('nibo_sync_error', baixa)
          try {
            $app.save(rec)
          } catch (_) {}
        }
      }
    }

    return e.json(200, {
      ok: true,
      scheduleId: scheduleId,
      baixa: baixa,
      mensagem: 'Enviado ao Nibo (agendamento ' + scheduleId + ')' + (baixa ? ' — ' + baixa : ''),
    })
  },
  $apis.requireAuth(),
)
