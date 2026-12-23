// 0261 — cadastra no CRM as contas bancarias da RPA que vieram do Nibo.
//
// PEDIDO (23/12/2026, Raphael): "consegui extrair extrato xml e as contas
// cadastradas da rpa para cadastrar em nosso sistema?"
//
// O CRM tinha UMA conta ("RPA ITAU" 71227-2). O Nibo tem 8 contas ativas:
//   4 Itau (0191): 61251-4, 61252-2, 71227-2, 99799-8
//   2 Sicredi: 71861-3 (ag 0217) e 23144-0 (ag 0726)
//   1 Mercado Pago (323, ag 1, conta 91817376120)
//   1 Caixinha (dinheiro, sem banco)
//
// O que esta migration faz:
//   - liga a conta que ja existia"RPA ITAU" (71227-2) ao id do Nibo;
//   - cria as 7 que faltam com banco/agencia/conta como estao no Nibo,
//     is_active = true e nibo_account_id preenchido (chave do de-para).
// NAO mexe em saldo: `initial_balance` fica como esta (0) porque o
// `openBalance` do Nibo e' o saldo de HOJE, nao o saldo inicial; o saldo
// informado pelo Nibo vai para o campo notes com a data de leitura.
// Idempotente: casa por nibo_account_id (ou por banco+agencia+conta) e nao
// cria duas vezes.
migrate(
  (app) => {
    // Contas do Nibo lidas em 23/12/2026 as 15:55 BRT (GET /accounts).
    const contas = [
      {
        nibo: 'f8c07c51-90fc-4bac-b0e4-1e3eae104e74',
        nick: 'RPA ITAU',
        bank_code: '341',
        bank_name: 'Itaú Unibanco S.A.',
        agency: '0191',
        account_number: '71227-2',
        account_type: 'corrente',
        nibo_saldo: 0,
      },
      {
        nibo: '57b83524-febd-4cce-b9c4-74a74ac66d09',
        nick: 'Itaú 61251-4',
        bank_code: '341',
        bank_name: 'Itaú Unibanco S.A.',
        agency: '0191',
        account_number: '61251-4',
        account_type: 'corrente',
        nibo_saldo: -34438.59,
      },
      {
        nibo: '9e3dcc17-b4d3-4666-8a8d-2d7db6f13ed6',
        nick: 'Itaú 61252-2',
        bank_code: '341',
        bank_name: 'Itaú Unibanco S.A.',
        agency: '0191',
        account_number: '61252-2',
        account_type: 'corrente',
        nibo_saldo: 0,
      },
      {
        nibo: '09557168-127d-44b1-a38a-fe7305843c47',
        nick: 'Itaú 99799-8',
        bank_code: '341',
        bank_name: 'Itaú Unibanco S.A.',
        agency: '0191',
        account_number: '99799-8',
        account_type: 'corrente',
        nibo_saldo: 420,
      },
      {
        nibo: '29d36840-a26a-4278-8d2e-e8a85c0e0fa9',
        nick: 'Mercado Pago 1',
        bank_code: '323',
        bank_name: 'Mercado Pago',
        agency: '1',
        account_number: '91817376120',
        account_type: 'corrente',
        nibo_saldo: 1863.78,
      },
      {
        nibo: '17bbf6c2-b2e7-4807-ac1c-c23d700c007c',
        nick: 'Sicredi 71861-3',
        bank_code: '748',
        bank_name: 'Sicredi',
        agency: '0217',
        account_number: '71861-3',
        account_type: 'corrente',
        nibo_saldo: -354.15,
      },
      {
        nibo: '36304dde-15a1-481d-b4f1-e4d3e4cec034',
        nick: 'Sicredi 23144-0',
        bank_code: '748',
        bank_name: 'Sicredi',
        agency: '0726',
        account_number: '23144-0',
        account_type: 'corrente',
        nibo_saldo: 49836.53,
      },
      {
        nibo: 'b350b52f-5499-49f3-8030-690a51005a79',
        nick: 'Caixinha',
        bank_code: '000',
        bank_name: 'Dinheiro (caixa)',
        agency: '-',
        account_number: '-',
        account_type: 'caixa',
        nibo_saldo: 0,
      },
    ]

    let criadas = 0
    let ligadas = 0

    for (let i = 0; i < contas.length; i++) {
      const c = contas[i]
      let rec = null

      // 1) ja existe pelo id do Nibo?
      try {
        const achou = app.findRecordsByFilter('bank_accounts', 'nibo_account_id = {:n}', '', 1, 0, {
          n: c.nibo,
        })
        if (achou.length > 0) rec = achou[0]
      } catch (_) {}

      // 2) ja existe pelo numero da conta (a "RPA ITAU" que ja estava la)?
      if (!rec) {
        try {
          const achou = app.findRecordsByFilter(
            'bank_accounts',
            'account_number = {:a}',
            '',
            1,
            0,
            { a: c.account_number },
          )
          if (achou.length > 0) rec = achou[0]
        } catch (_) {}
      }

      if (rec) {
        // liga ao Nibo se ainda nao estiver
        if (String(rec.getString('nibo_account_id') || '') !== c.nibo) {
          rec.set('nibo_account_id', c.nibo)
          try {
            app.save(rec)
            ligadas++
          } catch (_) {}
        }
        continue
      }

      try {
        rec = new Record(app.findCollectionByNameOrId('bank_accounts'))
        rec.set('nickname', c.nick)
        rec.set('bank_code', c.bank_code)
        rec.set('bank_name', c.bank_name)
        rec.set('agency', c.agency)
        rec.set('account_number', c.account_number)
        rec.set('account_type', c.account_type)
        rec.set('is_active', true)
        rec.set('nibo_account_id', c.nibo)
        rec.set(
          'notes',
          'Cadastrada em 23/12/2026 a partir do Nibo. Saldo informado pelo Nibo na leitura: R$ ' +
            String(c.nibo_saldo).replace('.', ',') +
            " (nao e' saldo inicial).",
        )
        app.save(rec)
        criadas++
      } catch (e) {
        console.log('[0261-ERR] ' + c.nick + ': ' + String(e).slice(0, 200))
      }
    }

    console.log('[0261] contas: criadas=' + criadas + ' ligadas=' + ligadas)
  },
  (app) => {
    // Desfaz: apaga so as que esta migration criou (as que tem a marca nas
    // notas) e desliga o vinculo das outras.
    try {
      const ba = app.findRecordsByFilter('bank_accounts', 'id != ""', '', 200, 0)
      for (let i = 0; i < ba.length; i++) {
        const r = ba[i]
        if (String(r.getString('notes') || '').indexOf('a partir do Nibo') !== -1) {
          try {
            app.delete(r)
          } catch (_) {}
        } else if (r.getString('nibo_account_id')) {
          r.set('nibo_account_id', '')
          try {
            app.save(r)
          } catch (_) {}
        }
      }
    } catch (_) {}
  },
)
