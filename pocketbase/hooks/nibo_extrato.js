// POST /backend/v1/nibo/extrato
//
// Traz o EXTRATO de uma conta do Nibo (somente leitura no Nibo) e grava as
// linhas na conciliacao do CRM (bank_statement_lines), para o usuario conciliar
// na tela que ja existe (Financeiro > Conciliacao).
//
// PEDIDO (23/12/2026, Raphael): "quero caminho 1" — importar o extrato direto
// do Nibo em vez do XML extraido a mao.
//
// Nibo: GET /empresas/v1/accounts/{accountId}/views/statement
//        ?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
// A resposta traz items[] com:
//   type: "Entry" (movimento) ou "StartAccountBalance" (saldo de abertura)
//   value: numero COM sinal (positivo = credito, negativo = debito)
//   date, description, stakeholderName, entryId, scheduleId, isTransfer,
//   isReconciliated, currentBalance
//
// REGRAS:
//   - StartAccountBalance NAO vira linha (e saldo, nao movimento); volta no
//     resumo como saldo_inicial para conferencia.
//   - Idempotente: dedupe_hash = "nibo_" + entryId. Importar o mesmo mes duas
//     vezes nao duplica.
//   - Nao concilia sozinho: entra como status "pendente".
//   - Nao escreve nada no Nibo.
//
// REGRA DO JSVM: tudo inline dentro do callback.
routerAdd(
  'POST',
  '/backend/v1/nibo/extrato',
  (e) => {
    const auth = e.auth
    const ehSuper = Boolean(auth && auth.collection && auth.collection().name === '_superusers')
    const ehAdmin = Boolean(auth && String(auth.getString('role') || '') === 'admin')
    if (!ehSuper && !ehAdmin) {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {}

    const contaCrmId = String(body.conta || '')
    let de = String(body.de || '').slice(0, 10)
    let ate = String(body.ate || '').slice(0, 10)
    // aceita tambem {mes: '2026-12'} para facilitar a tela
    const mes = String(body.mes || '')
    if (/^\d{4}-\d{2}$/.test(mes)) {
      de = mes + '-01'
      const y = Number(mes.slice(0, 4))
      const m = Number(mes.slice(5, 7))
      const ultimo = new Date(y, m, 0).getDate()
      ate = mes + '-' + String(m).padStart(2, '0') + '-' + String(ultimo).padStart(2, '0')
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
      return e.json(400, { ok: false, error: 'Informe o mes (2026-12) ou de/ate em AAAA-MM-DD.' })
    }

    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Chave do Nibo ausente: configure o segredo NIBO_API_TOKEN no ambiente do CRM.',
      })
    }

    let conta = null
    try {
      conta = $app.findRecordById('bank_accounts', contaCrmId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Conta bancaria nao encontrada no CRM.' })
    }
    const niboId = String(conta.getString('nibo_account_id') || '').trim()
    if (!niboId) {
      return e.json(400, {
        ok: false,
        error: 'Esta conta do CRM nao esta ligada a uma conta do Nibo (campo nibo_account_id).',
      })
    }

    const base = 'https://api.nibo.com.br/empresas/v1'
    let res = null
    try {
      res = $http.send({
        url:
          base +
          '/accounts/' +
          encodeURIComponent(niboId) +
          '/views/statement?startDate=' +
          encodeURIComponent(de) +
          '&endDate=' +
          encodeURIComponent(ate),
        method: 'GET',
        headers: { ApiToken: token, 'Content-Type': 'application/json' },
        timeout: 60,
      })
    } catch (err) {
      return e.json(502, {
        ok: false,
        error: 'Falha de rede ao falar com o Nibo: ' + String(err).slice(0, 200),
      })
    }
    if (!res || res.statusCode < 200 || res.statusCode >= 300) {
      return e.json(200, {
        ok: false,
        error: 'O Nibo nao devolveu o extrato (HTTP ' + (res ? res.statusCode : '?') + ').',
      })
    }

    const itens = (res.json && res.json.items) || []
    const resumo = {
      ok: true,
      conta: conta.getString('nickname') || '',
      periodo: { de: de, ate: ate },
      lidos: itens.length,
      importados: 0,
      duplicados: 0,
      saldo_inicial: null,
      saldo_final: null,
      entradas: 0,
      saidas: 0,
      transferencias: 0,
      erros: [],
    }

    const colLinhas = $app.findCollectionByNameOrId('bank_statement_lines')
    const lote = 'nibo-' + de + '-a-' + ate + '-' + conta.id.slice(0, 6)

    // hash igual ao que o import de arquivo usa, mas com o entryId do Nibo:
    // garante idempotencia (rodar o mesmo mes duas vezes nao duplica).
    function normDesc(s) {
      return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '')
    }

    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      const tipoNibo = String(it.type || '')

      if (tipoNibo === 'StartAccountBalance') {
        resumo.saldo_inicial = Number(it.value || 0)
        continue
      }
      if (tipoNibo !== 'Entry') continue

      const valor = Number(it.value || 0)
      if (valor === 0) continue
      const dia = String(it.date || '').slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) continue

      const tipo = valor > 0 ? 'credito' : 'debito'
      const absCents = Math.round(Math.abs(valor) * 100)
      const entryId = String(it.entryId || '')
      const dedupe = entryId
        ? 'nibo_' + entryId
        : 'nibo_' +
          dia +
          '_' +
          (valor > 0 ? 'C' : 'D') +
          '_' +
          absCents +
          '_' +
          normDesc(it.description).slice(0, 30)

      // ja existe?
      let existe = false
      try {
        const achou = $app.findRecordsByFilter(
          'bank_statement_lines',
          'bank_account = {:b} && dedupe_hash = {:h}',
          '',
          1,
          0,
          { b: conta.id, h: dedupe },
        )
        existe = achou.length > 0
      } catch (_) {}
      if (existe) {
        resumo.duplicados++
        continue
      }

      const desc = String(
        it.description ||
          it.stakeholderName ||
          (it.isTransfer ? 'Transferencia entre contas' : 'Lancamento do Nibo'),
      ).slice(0, 300)

      try {
        const rec = new Record(colLinhas)
        rec.set('bank_account', conta.id)
        rec.set('date', dia + ' 12:00:00.000Z')
        rec.set('amount', Math.round(valor * 100) / 100)
        rec.set('type', tipo)
        rec.set('description', desc)
        rec.set('fitid', entryId.slice(0, 100))
        rec.set('dedupe_hash', dedupe)
        rec.set('status', 'pendente')
        rec.set('import_batch_id', lote)
        rec.set('source_file_name', 'Nibo extrato ' + de + ' a ' + ate)
        rec.set('notes', it.isTransfer ? 'Transferencia entre contas (Nibo)' : '')
        $app.save(rec)
        resumo.importados++
        if (tipo === 'credito') resumo.entradas++
        else resumo.saidas++
        if (it.isTransfer) resumo.transferencias++
      } catch (err) {
        resumo.erros.push(String(err).slice(0, 120))
      }

      resumo.saldo_final = Number(it.currentBalance || 0)
    }

    if (resumo.erros.length > 0) resumo.ok = false
    return e.json(200, resumo)
  },
  $apis.requireAuth(),
)
