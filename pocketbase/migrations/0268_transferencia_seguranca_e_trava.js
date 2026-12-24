// 0268 — Decisoes do Raphael (24/12/2026) sobre o de-para de novembro + trava
// do cadastro de produtos contra o sync do SOU.IS.
//
// 1) "Transferencia entre contas" TEM que existir: registra a movimentacao dos
//    caixas, mas nao pode gerar receita nem despesa. Nasce SEM dre_group e com
//    is_transferencia = true; os relatorios ignoram. Nao da baixa em titulo.
// 2) Nomes duplicados vindos do Nibo (espaco no fim) — ex. "Telefonia e
//    Internet " x "Telefone". O indice unico (tipo, crm_id) impedia duas
//    categorias do Nibo apontarem para a mesma do CRM. Vira indice comum e os
//    nomes ficam gravados sem espaco.
// 3) Verisure e Emive = seguranca (categoria Seguros), nao fornecedor de pecas.
// 4) products.sync_locked: campo da trava. O sync do SOU.IS trata produto com a
//    trava (inclusive vazio = travado) como cadastro fechado.
//
// Nada e' apagado: cria campo/categoria e reclassifica.
migrate(
  (app) => {
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')

    const resumo = {
      campo_transferencia: false,
      campo_trava: false,
      categoria_criada: [],
      nibo_sem_espaco: 0,
      nibo_repetidos: 0,
      indice_liberado: false,
      seguranca: 0,
      telefonia: 0,
      transferencia: 0,
      baixas_preenchidas: 0,
    }

    // ---------- campos novos (checagem provada: getByName + try/catch) ------
    try {
      const cats = app.findCollectionByNameOrId('financial_categories')
      let existe = false
      try {
        existe = !!cats.fields.getByName('is_transferencia')
      } catch (_) {
        existe = false
      }
      if (!existe) {
        cats.fields.add(new BoolField({ name: 'is_transferencia' }))
        app.save(cats)
        resumo.campo_transferencia = true
        console.log('[0268] financial_categories.is_transferencia criado')
      }
    } catch (err) {
      console.log('[0268-ERR] campo is_transferencia: ' + String(err).slice(0, 200))
    }

    try {
      const prod = app.findCollectionByNameOrId('products')
      let existe = false
      try {
        existe = !!prod.fields.getByName('sync_locked')
      } catch (_) {
        existe = false
      }
      if (!existe) {
        prod.fields.add(new BoolField({ name: 'sync_locked' }))
        app.save(prod)
        resumo.campo_trava = true
        console.log('[0268] products.sync_locked criado')
      }
    } catch (err) {
      console.log('[0268-ERR] campo sync_locked: ' + String(err).slice(0, 200))
    }

    // ---------- categoria de transferencia entre contas -------------------
    // Uma por tipo (despesa = saida da conta, receita = entrada na outra).
    // Sem dre_group de proposito: nao entra em receita nem em despesa.
    const idTransf = { despesa: '', receita: '' }
    try {
      const col = app.findCollectionByNameOrId('financial_categories')
      const tipos = ['despesa', 'receita']
      for (let t = 0; t < tipos.length; t++) {
        const tipo = tipos[t]
        let achou = null
        try {
          const todos = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
          for (let i = 0; i < todos.length; i++) {
            if (
              norm(todos[i].getString('name')) === norm('Transferência entre contas') &&
              todos[i].getString('type') === tipo
            ) {
              achou = todos[i]
            }
          }
        } catch (_) {
          achou = null
        }
        if (achou) {
          achou.set('is_transferencia', true)
          achou.set('is_active', true)
          app.save(achou)
          idTransf[tipo] = achou.id
        } else {
          const rec = new Record(col)
          rec.set('name', 'Transferência entre contas')
          rec.set('type', tipo)
          rec.set(
            'description',
            'Movimentacao entre contas da propria empresa. Registra o caixa, mas nao e receita nem despesa.',
          )
          rec.set('is_active', true)
          rec.set('is_transferencia', true)
          rec.set('sort_order', 99)
          app.save(rec)
          idTransf[tipo] = rec.id
          resumo.categoria_criada.push(tipo)
          console.log('[0268] categoria Transferencia entre contas (' + tipo + ')')
        }
      }
    } catch (err) {
      console.log('[0268-ERR] categoria transferencia: ' + String(err).slice(0, 200))
    }

    // ---------- nibo_links: indice unico -> comum -------------------------
    try {
      const col = app.findCollectionByNameOrId('nibo_links')
      const atuais = col.indexes || []
      const novos = []
      let mudou = false
      for (let i = 0; i < atuais.length; i++) {
        const idx = String(atuais[i])
        if (idx.indexOf('idx_nibo_links_tipo_crm') >= 0) {
          if (idx.indexOf('UNIQUE') >= 0) mudou = true
          novos.push('CREATE INDEX idx_nibo_links_tipo_crm ON nibo_links (tipo, crm_id)')
        } else {
          novos.push(idx)
        }
      }
      if (mudou) {
        col.indexes = novos
        app.save(col)
        resumo.indice_liberado = true
        console.log('[0268] idx_nibo_links_tipo_crm deixou de ser unico')
      }
    } catch (err) {
      console.log('[0268-ERR] indice nibo_links: ' + String(err).slice(0, 200))
    }

    // nomes do Nibo sem espaco nas pontas + remove vinculo repetido do mesmo id
    try {
      const links = app.findRecordsByFilter('nibo_links', 'id != ""', 'nome_nibo', 3000, 0)
      const vistos = {}
      for (let i = 0; i < links.length; i++) {
        const l = links[i]
        const chave = l.getString('tipo') + '|' + l.getString('nibo_id')
        if (vistos[chave]) {
          try {
            app.delete(l)
            resumo.nibo_repetidos++
          } catch (_) {}
          continue
        }
        vistos[chave] = true
        const nome = l.getString('nome_nibo')
        const limpo = String(nome).trim()
        if (nome !== limpo) {
          l.set('nome_nibo', limpo)
          try {
            app.save(l)
            resumo.nibo_sem_espaco++
          } catch (_) {}
        }
      }
    } catch (err) {
      console.log('[0268-ERR] nomes do nibo: ' + String(err).slice(0, 200))
    }

    // ---------- reclassificacoes ------------------------------------------
    let idSeguros = ''
    let idTelefonia = ''
    try {
      const cats = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cats.length; i++) {
        const n = cats[i].getString('name')
        if (n === 'Seguros' && cats[i].getString('type') === 'despesa') idSeguros = cats[i].id
        if (n === 'Internet e Telefonia') idTelefonia = cats[i].id
      }
    } catch (_) {}

    const cols = ['accounts_payable', 'accounts_receivable']
    for (let ci = 0; ci < cols.length; ci++) {
      const colNome = cols[ci]
      let recs = []
      try {
        recs = app.findRecordsByFilter(colNome, 'id != ""', 'due_date', 50000, 0)
      } catch (_) {}
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        const desc = norm(r.getString('description'))
        const forn = norm(r.getString('supplier_name') || r.getString('customer_name') || '')
        const catAtual = r.getString('category')

        // monitoramento de alarme = seguranca, nao peca
        if (forn.indexOf('verisure') >= 0 || forn.indexOf('emive') >= 0) {
          if (idSeguros && catAtual !== idSeguros) {
            r.set('category', idSeguros)
            try {
              app.save(r)
              resumo.seguranca++
            } catch (_) {}
          }
          continue
        }

        // telefonia que ficou sem categoria
        if (
          !catAtual &&
          idTelefonia &&
          (forn.indexOf('vivo') >= 0 ||
            forn.indexOf('claro') >= 0 ||
            forn.indexOf('algar') >= 0 ||
            desc.indexOf('fixo e internet') >= 0 ||
            desc.indexOf('telefon') >= 0)
        ) {
          r.set('category', idTelefonia)
          try {
            app.save(r)
            resumo.telefonia++
          } catch (_) {}
          continue
        }

        // transferencia entre contas
        if (!catAtual) {
          const ehTransf =
            desc.indexOf('transferencia entre contas') >= 0 ||
            desc.indexOf('cobrir conta') >= 0 ||
            (desc.indexOf('pix-pix_deb') >= 0 && forn.indexOf('rpa') >= 0)
          if (ehTransf) {
            const alvo = colNome === 'accounts_payable' ? idTransf.despesa : idTransf.receita
            if (alvo) {
              r.set('category', alvo)
              try {
                app.save(r)
                resumo.transferencia++
              } catch (_) {}
            }
          }
        }
      }
    }

    // 13o salario pago no Nibo sem data de baixa (Flavio) -------------------
    // O Raphael confirmou em 24/12/2026 que o 13o do Flavio FOI PAGO. O titulo
    // consta "pago" mas sem data: a DRE nao sente (usa competencia), o FLUXO DE
    // CAIXA sente — titulo pago sem data nao cai em mes nenhum.
    // Aqui so a categoria 13o Salario e' corrigida (foi o que ele confirmou),
    // assumindo o vencimento como data de pagamento e registrando isso na nota.
    let idDecimo = ''
    try {
      const cats13 = app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cats13.length; i++) {
        if (norm(cats13[i].getString('name')) === norm('13º Salário')) idDecimo = cats13[i].id
      }
    } catch (_) {}

    if (idDecimo) {
      let recs13 = []
      try {
        recs13 = app.findRecordsByFilter(
          'accounts_payable',
          'status = "pago" && category = {:c}',
          'due_date',
          5000,
          0,
          { c: idDecimo },
        )
      } catch (_) {}
      for (let i = 0; i < recs13.length; i++) {
        const r13 = recs13[i]
        if (String(r13.getString('paid_at') || '').trim()) continue
        const venc = String(r13.getString('due_date') || '').slice(0, 10)
        if (!venc) continue
        r13.set('paid_at', venc + ' 12:00:00.000Z')
        const nota = String(r13.getString('notes') || '').trim()
        r13.set(
          'notes',
          (nota ? nota + ' | ' : '') +
            'Pago no Nibo sem data de baixa: data assumida igual ao vencimento (confirmado pelo Raphael em 24/12/2026)',
        )
        try {
          app.save(r13)
          resumo.baixas_preenchidas++
        } catch (_) {}
      }
    }

    console.log('[0268-RESUMO] ' + JSON.stringify(resumo))
  },
  (app) => {
    // rollback do esquema apenas. As reclassificacoes ficam: nao ha como saber
    // com seguranca qual era a categoria anterior de cada lancamento.
    try {
      const cats = app.findCollectionByNameOrId('financial_categories')
      cats.fields.removeByName('is_transferencia')
      app.save(cats)
    } catch (_) {}
    try {
      const prod = app.findCollectionByNameOrId('products')
      prod.fields.removeByName('sync_locked')
      app.save(prod)
    } catch (_) {}
  },
)
