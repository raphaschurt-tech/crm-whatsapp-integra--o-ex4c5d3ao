// 0258 — Integracao com o Nibo (leitura e envio).
//
// PEDIDO (23/12/2026, Raphael): "podemos conectar com api do nibo e termos
// todos os dados atualizados e ajustar conforme nossa necessidade" e, na
// sequencia, "quero tambem mandar do CRM para o Nibo".
//
// O QUE ESTA MIGRATION FAZ (so esquema; nenhuma tela):
//
// 1) settings: guarda o token do Nibo (admin only, a colecao ja e do admin) e
//    o estado do ultimo sync.
//
// 2) accounts_payable e accounts_receivable: o vinculo com o Nibo.
//      nibo_schedule_id  -> id do agendamento no Nibo (chave de ida e volta)
//      nibo_sync_status  -> importado | enviado | erro
//      nibo_sync_error   -> ultima mensagem de erro do envio
//      nibo_synced_at    -> quando foi sincronizado
//    E o valor 'nibo' no campo origin (para o relatorio saber a procedencia).
//
// 3) nibo_links: o de-para entre o CRM e o Nibo, que e o que falta para o
//    envio funcionar (o Nibo exige stakeholderId e categoryId na criacao):
//      tipo = categoria | fornecedor | cliente | conta
//      crm_id   -> id no CRM (financial_categories / customers / bank_accounts)
//      nibo_id  -> id no Nibo
//
// 4) bank_accounts.nibo_account_id (conta do Nibo ligada a conta do CRM).
//
// O QUE NAO MUDA: nenhum valor, nenhuma regra de acesso (as colecoes ja sao
// admin only), nenhum registro existente e alterado.
migrate(
  (app) => {
    // ---------- 1) settings
    try {
      const st = app.findCollectionByNameOrId('settings')
      let mudou = false
      const novos = [
        { name: 'nibo_token', type: 'text', max: 200 },
        { name: 'nibo_enabled', type: 'bool' },
        { name: 'nibo_sync_paused', type: 'bool' },
        { name: 'nibo_last_sync_at', type: 'date' },
        { name: 'nibo_last_sync_status', type: 'text', max: 40 },
        { name: 'nibo_last_sync_message', type: 'text', max: 500 },
      ]
      for (let i = 0; i < novos.length; i++) {
        const n = novos[i]
        if (!st.fields.getByName(n.name)) {
          st.fields.add(new TextField({ name: n.name, max: n.max || 0 }))
          mudou = true
        }
      }
      if (mudou) {
        app.save(st)
        console.log('[0258] settings: campos do Nibo criados')
      }
    } catch (e1) {
      console.log('[0258-ERR-SETTINGS]', String(e1).slice(0, 200))
    }

    // ---------- 2) contas a pagar e a receber
    const colecoes = ['accounts_payable', 'accounts_receivable']
    for (let c = 0; c < colecoes.length; c++) {
      try {
        const col = app.findCollectionByNameOrId(colecoes[c])
        let mudou = false
        if (!col.fields.getByName('nibo_schedule_id')) {
          col.fields.add(new TextField({ name: 'nibo_schedule_id', max: 60 }))
          mudou = true
        }
        if (!col.fields.getByName('nibo_sync_status')) {
          col.fields.add(
            new SelectField({
              name: 'nibo_sync_status',
              maxSelect: 1,
              values: ['importado', 'enviado', 'erro'],
            }),
          )
          mudou = true
        }
        if (!col.fields.getByName('nibo_sync_error')) {
          col.fields.add(new TextField({ name: 'nibo_sync_error', max: 500 }))
          mudou = true
        }
        if (!col.fields.getByName('nibo_synced_at')) {
          col.fields.add(new DateField({ name: 'nibo_synced_at' }))
          mudou = true
        }
        // origin ganha 'nibo' (para o relatorio saber a procedencia)
        try {
          const origin = col.fields.getByName('origin')
          if (origin && origin.values && origin.values.indexOf('nibo') === -1) {
            const vals = []
            for (let i = 0; i < origin.values.length; i++) vals.push(origin.values[i])
            vals.push('nibo')
            origin.values = vals
            col.fields.add(origin)
            mudou = true
          }
        } catch (_) {}

        if (mudou) {
          app.save(col)
          console.log('[0258] ' + colecoes[c] + ': campos do Nibo criados')
        }
      } catch (e2) {
        console.log('[0258-ERR-' + colecoes[c] + ']', String(e2).slice(0, 200))
      }
    }

    // ---------- 3) nibo_links (de-para CRM <-> Nibo)
    try {
      if (!app.findCollectionByNameOrId('nibo_links')) {
        const admin = "@request.auth.id != '' && @request.auth.role = 'admin'"
        const col = new Collection({
          name: 'nibo_links',
          type: 'base',
          listRule: admin,
          viewRule: admin,
          createRule: admin,
          updateRule: admin,
          deleteRule: admin,
          fields: [
            {
              name: 'tipo',
              type: 'select',
              maxSelect: 1,
              required: true,
              values: ['categoria', 'fornecedor', 'cliente', 'conta'],
            },
            { name: 'crm_id', type: 'text', max: 60 },
            { name: 'nibo_id', type: 'text', required: true, max: 80 },
            { name: 'nome_crm', type: 'text', max: 200 },
            { name: 'nome_nibo', type: 'text', max: 200 },
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          indexes: [
            'CREATE UNIQUE INDEX idx_nibo_links_tipo_crm ON nibo_links (tipo, crm_id)',
            'CREATE INDEX idx_nibo_links_nibo ON nibo_links (tipo, nibo_id)',
          ],
        })
        app.save(col)
        console.log('[0258] colecao nibo_links criada')
      }
    } catch (e3) {
      console.log('[0258-ERR-NIBO_LINKS]', String(e3).slice(0, 200))
    }

    // ---------- 4) bank_accounts.nibo_account_id
    try {
      const ba = app.findCollectionByNameOrId('bank_accounts')
      if (!ba.fields.getByName('nibo_account_id')) {
        ba.fields.add(new TextField({ name: 'nibo_account_id', max: 80 }))
        app.save(ba)
        console.log('[0258] bank_accounts.nibo_account_id criado')
      }
    } catch (e4) {
      console.log('[0258-ERR-BANK_ACCOUNTS]', String(e4).slice(0, 200))
    }

    // ---------- 5) indice para achar pelo id do Nibo
    try {
      for (let c = 0; c < colecoes.length; c++) {
        const col = app.findCollectionByNameOrId(colecoes[c])
        const idx = 'idx_nibo_schedule_' + colecoes[c]
        const tem = String(col.indexes || '').indexOf(idx) !== -1
        if (!tem) {
          col.indexes.push(
            'CREATE INDEX ' +
              idx +
              ' ON ' +
              colecoes[c] +
              " (nibo_schedule_id) WHERE nibo_schedule_id != ''",
          )
          app.save(col)
        }
      }
      console.log('[0258] indices do nibo_schedule_id criados')
    } catch (e5) {
      console.log('[0258-ERR-INDEX]', String(e5).slice(0, 200))
    }
  },
  (app) => {
    // Desfaz so o esquema. Os registros importados ficam: sao dado de trabalho.
    try {
      const links = app.findCollectionByNameOrId('nibo_links')
      if (links) app.delete(links)
    } catch (_) {}
    const colecoes = ['accounts_payable', 'accounts_receivable']
    for (let c = 0; c < colecoes.length; c++) {
      try {
        const col = app.findCollectionByNameOrId(colecoes[c])
        const campos = ['nibo_schedule_id', 'nibo_sync_status', 'nibo_sync_error', 'nibo_synced_at']
        for (let i = 0; i < campos.length; i++) {
          if (col.fields.getByName(campos[i])) col.fields.removeByName(campos[i])
        }
        app.save(col)
      } catch (_) {}
    }
    try {
      const st = app.findCollectionByNameOrId('settings')
      const campos = [
        'nibo_token',
        'nibo_enabled',
        'nibo_sync_paused',
        'nibo_last_sync_at',
        'nibo_last_sync_status',
        'nibo_last_sync_message',
      ]
      for (let i = 0; i < campos.length; i++) {
        if (st.fields.getByName(campos[i])) st.fields.removeByName(campos[i])
      }
      app.save(st)
    } catch (_) {}
    try {
      const ba = app.findCollectionByNameOrId('bank_accounts')
      if (ba.fields.getByName('nibo_account_id')) {
        ba.fields.removeByName('nibo_account_id')
        app.save(ba)
      }
    } catch (_) {}
  },
)
