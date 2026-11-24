migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('settings')
    } catch (err) {
      console.log('[MIGR-0177] settings nao encontrada:', String(err).slice(0, 150))
      return
    }
    if (!col) return

    // --- 1. Campo booleano que abre a IA para TODOS os numeros (decisao do dono, 23/11) ---
    let existentes = {}
    try {
      const campos = col.fields || []
      for (let i = 0; i < campos.length; i++) {
        if (campos[i] && campos[i].name) existentes[campos[i].name] = true
      }
    } catch (_) {}

    if (!existentes['ai_open_to_all']) {
      try {
        col.fields.add(new BoolField({ name: 'ai_open_to_all', required: false }))
        app.save(col)
        console.log('[MIGR-0177] campo ai_open_to_all criado')
      } catch (e) {
        console.log('[MIGR-0177-ERR] ai_open_to_all', String(e).slice(0, 150))
      }
    } else {
      console.log('[MIGR-0177] ai_open_to_all ja existia')
    }

    // --- 2. Liga a IA para todos + bloqueia os produtos de DEMONSTRACAO ---
    // Os SKUs abaixo vieram do seed de demonstracao do template (cosmeticos, moveis,
    // comida) e de pecas com nome de auto peca real que NAO existem no ERP.
    // Com a IA aberta para todos, ela poderia oferecer esses itens com preco e estoque.
    const DEMO_SKUS = [
      'FUR-BAT-WOO-015',
      'FUR-KNO-KNO-014',
      'SOU-AM-003',
      'KIT-ART-SUSP-PRO',
      'SOU-PF-004',
      'FRA-CHA-CHA-007',
      'SOU-TD-001',
      'FRA-DIO-DIO-008',
      'FRA-GUC-GUC-010',
      'FRA-DOL-DOL-009',
      'SOU-BE-002',
      'FRA-CAL-CAL-006',
      'CAP-ACO-01',
      'PIN-INOX-12',
      'CAP-TERM-02',
      'BEA-GLA-EYE-002',
      'PIN-ACO-12',
      'BEA-VEL-POW-003',
      'BEA-CHI-LIP-004',
      'BEA-ESS-ESS-001',
      'GRO-BRD-CHI-019',
      'BEA-NAI-NAI-005',
      'GRO-BRD-FOO-018',
      'GRO-BRD-COO-020',
    ]

    let rec = null
    try {
      const list = app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (list && list.length > 0) rec = list[0]
    } catch (e) {
      console.log('[MIGR-0177-ERR] leitura settings', String(e).slice(0, 150))
    }
    if (!rec) {
      console.log('[MIGR-0177] nenhum registro em settings')
      return
    }

    try {
      rec.set('ai_open_to_all', true)
      console.log('[MIGR-0177] ai_open_to_all = true')
    } catch (e) {
      console.log('[MIGR-0177-ERR] set ai_open_to_all', String(e).slice(0, 150))
    }

    // Preserva o que ja estiver na lista e acrescenta os de demonstracao (sem duplicar)
    try {
      const atual = String(rec.getString('ai_excluded_skus') || '').trim()
      const set = {}
      let lista = []
      if (atual) {
        const partes = atual.split(',')
        for (let i = 0; i < partes.length; i++) {
          const k = String(partes[i]).trim()
          if (k && !set[k.toLowerCase()]) {
            set[k.toLowerCase()] = 1
            lista.push(k)
          }
        }
      }
      let novos = 0
      for (let i = 0; i < DEMO_SKUS.length; i++) {
        const k = DEMO_SKUS[i]
        if (!set[k.toLowerCase()]) {
          set[k.toLowerCase()] = 1
          lista.push(k)
          novos++
        }
      }
      rec.set('ai_excluded_skus', lista.join(','))
      console.log('[MIGR-0177] skus excluidos: +' + novos + ' (total ' + lista.length + ')')
    } catch (e) {
      console.log('[MIGR-0177-ERR] ai_excluded_skus', String(e).slice(0, 150))
    }

    app.save(rec)
    console.log('[MIGR-0177] concluida')
  },
  (app) => {
    console.log('[MIGR-0177] rollback: campos e listas mantidos de proposito')
  },
)
