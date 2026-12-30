// 0294 — Restaura o vinculo (bank_account_id) dos lancamentos que o sync Nibo
// apagou na reescrita das 09:00 de 30/12/2026.
// AUTOR: Sistemas (30/12/2026)
//
// O QUE ACONTECEU (medido em 30/12/2026):
//   O cron nibo-sync-diario (06:00 Brasilia / 09:00 UTC) reescreveu todos os
//   lancamentos Nibo (nibo_synced_at = 2026-12-30 09:00) e nessa reescrita o
//   campo bank_account_id foi limpo de TODOS eles: contagem antes do backfill
//   com bank_account_id preenchido = 0 (pago e pendente, pagar e receber).
//   O cartao Saldo e a tela Contas Bancarias calculam saldo por vinculo
//   (initial_balance + pagos/recebidos vinculados a conta), entao as 8 contas
//   foram todas a R$ 0.
//
// O QUE ESTA MIGRATION FAZ (e so isto):
//   Para cada lancamento de accounts_payable / accounts_receivable SEM
//   bank_account_id, tenta descobrir a conta de origem por regra deterministica
//   e preenche o vinculo. Regras, na ordem:
//     1. MAPA NIBO: se o registro tiver nibo_account_id de origem mapeado em
//        bank_accounts (de-para da 0261), usa a conta correspondente.
//     2. DESCRICAO: numero de conta no texto (ex.: "JUROS 0191.61251-4" ->
//        Itau 61251-4; "IOF 0191.61252-2/ C/C" -> Itau 61252-2; conta do
//        Mercado Pago 91817376120) ou apelido unicamente identificavel
//        ("mercado pago", "caixinha", "sicredi 71861", "sicredi 23144").
//        Se o texto aponta para MAIS DE UMA conta, nao vincula (ambiguo).
//
// O QUE ELA NAO FAZ (guard do dono, 30/12):
//   - NAO mexe em initial_balance de nenhuma conta (fica 0; saldos corretos =
//     os do cartao Saldo).
//   - NAO mexe em status, valor, data, categoria, fornecedor: SO o vinculo.
//   - NAO apaga nem troca um vinculo ja preenchido (so preenche vazio).
//   - Lancamentos sem prova deterministica da conta ficam sem vinculo: a
//     proxima rodada do cron (06:00) completa pelo accountId da baixa do Nibo
//     (guard novo no nibo_sync_cron.js / nibo_sync.js), que nunca apaga
//     vinculo preenchido.
//
// PROVA: no fim, loga [0294-BACKFILL] com a contagem de vinculados ANTES e
// DEPOIS por colecao/status e uma amostra dos registros re-vinculados.
migrate(
  (app) => {
    const resumo = {
      pagar: { antes: 0, depois: 0, total: 0, vinculados: 0 },
      receber: { antes: 0, depois: 0, total: 0, vinculados: 0 },
      amostra: [],
    }

    // ---- de-para de contas: nibo_account_id, numero e apelido -> id no CRM
    const contaPorNibo = {}
    const contaPorNumero = {}
    const contaPorApelido = {}
    let contas = []
    try {
      contas = app.findRecordsByFilter('bank_accounts', 'id != ""', '', 200, 0)
    } catch (err) {
      console.log('[0294-ERR] listar bank_accounts: ' + String(err).slice(0, 160))
    }
    for (let i = 0; i < contas.length; i++) {
      const c = contas[i]
      const nid = String(c.getString('nibo_account_id') || '').trim()
      if (nid) contaPorNibo[nid] = c.id
      const num = String(c.getString('account_number') || '').trim()
      if (num && num !== '-') contaPorNumero[num] = c.id
      const apelido = String(c.getString('nickname') || '')
        .trim()
        .toLowerCase()
      if (apelido) contaPorApelido[apelido] = c.id
      // apelidos extras que identificam UMA unica conta
      const banco = String(c.getString('bank_name') || '').toLowerCase()
      if (banco.indexOf('mercado pago') >= 0 || apelido.indexOf('mercado pago') >= 0)
        contaPorApelido['mercado pago'] = c.id
      if (apelido.indexOf('caixinha') >= 0 || banco.indexOf('dinheiro') >= 0)
        contaPorApelido['caixinha'] = c.id
    }

    // numeros de conta no formato NNNNN-N (ex.: 61251-4), em texto normalizado
    function numerosDeConta(texto) {
      const achados = []
      const re = /(\d{5})-(\d)/g
      let m
      while ((m = re.exec(texto)) !== null) {
        const antes = m.index > 0 ? texto.charAt(m.index - 1) : ''
        const depois = texto.charAt(m.index + m[0].length) || ''
        if (antes >= '0' && antes <= '9') continue
        if (depois >= '0' && depois <= '9') continue
        achados.push(m[0])
      }
      return achados
    }

    // decide a conta de um lancamento: '' quando nao ha prova deterministica
    function decideConta(rec) {
      // 1. mapa nibo_account_id -> conta (quando o registro traz a origem)
      const nid = String(rec.getString('nibo_account_id') || '').trim()
      if (nid && contaPorNibo[nid]) return contaPorNibo[nid]

      const desc = String(rec.getString('description') || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
      const forn = String(rec.getString('supplier_name') || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
      const texto = desc + ' ' + forn

      // 2a. numero de conta no texto (ex.: "JUROS 0191.61251-4")
      const nums = numerosDeConta(texto)
      const porNum = []
      for (let i = 0; i < nums.length; i++) {
        const id = contaPorNumero[nums[i]]
        if (id && porNum.indexOf(id) < 0) porNum.push(id)
      }
      // numero longo do Mercado Pago (91817376120)
      const mpNum = String(contas.length ? contaPorNumero['91817376120'] || '' : '')
      void mpNum
      if (texto.indexOf('91817376120') >= 0 && contaPorNumero['91817376120']) {
        if (porNum.indexOf(contaPorNumero['91817376120']) < 0)
          porNum.push(contaPorNumero['91817376120'])
      }
      if (porNum.length === 1) return porNum[0]
      if (porNum.length > 1) return '' // ambiguo: nao arrisca

      // 2b. apelido unicamente identificavel no texto
      const porApelido = []
      const chaves = Object.keys(contaPorApelido)
      for (let i = 0; i < chaves.length; i++) {
        const chave = chaves[i]
        if (!chave || chave.length < 5) continue
        if (texto.indexOf(chave) < 0) continue
        const id = contaPorApelido[chave]
        if (id && porApelido.indexOf(id) < 0) porApelido.push(id)
      }
      if (porApelido.length === 1) return porApelido[0]

      return '' // sem prova deterministica: fica para o cron (accountId da baixa)
    }

    function contaPreenchidas(col) {
      let n = 0
      try {
        n = app.findRecordsByFilter(col, 'bank_account_id != ""', '', 20000, 0).length
      } catch (_) {}
      return n
    }

    function backfill(col, chaveResumo) {
      const r = resumo[chaveResumo]
      r.antes = contaPreenchidas(col)
      let recs = []
      try {
        recs = app.findRecordsByFilter(col, 'bank_account_id = ""', 'created', 20000, 0)
      } catch (err) {
        console.log('[0294-ERR] listar ' + col + ': ' + String(err).slice(0, 160))
        return
      }
      for (let i = 0; i < recs.length; i++) {
        const rec = recs[i]
        r.total++
        const conta = decideConta(rec)
        if (!conta) continue
        rec.set('bank_account_id', conta)
        try {
          app.save(rec)
          r.vinculados++
          if (resumo.amostra.length < 12) {
            resumo.amostra.push({
              col: col,
              id: rec.id,
              desc: String(rec.getString('description') || '').slice(0, 60),
              status: rec.getString('status') || '',
              conta: conta,
            })
          }
        } catch (err) {
          console.log('[0294-ERR] gravar ' + col + '/' + rec.id + ': ' + String(err).slice(0, 160))
        }
      }
      r.depois = contaPreenchidas(col)
    }

    backfill('accounts_payable', 'pagar')
    backfill('accounts_receivable', 'receber')

    console.log('[0294-BACKFILL] ' + JSON.stringify(resumo))
  },
  (app) => {
    // Nao desfaz: o vinculo restaurado e' factual (numero de conta na
    // descricao ou de-para nibo). Refazer o backfill em um registro que ja tem
    // vinculo e' no-op (so preenche vazio).
    void app
  },
)
