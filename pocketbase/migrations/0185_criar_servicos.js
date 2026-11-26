migrate(
  (app) => {
    // SERVICO NO CRM (pedido do Raphael, 25/11)
    // Ele emite nota de servico e a OS do SOU.IS tem "F5 - Itens Servicos", mas o CRM
    // so tinha produto. Orcamento de oficina precisa de mao de obra: trocar bucha,
    // montar bandeja, alinhar, etc. Sem isso, o orcamento sai so com peca.
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('services')
    } catch (_) {
      existe = null
    }
    if (existe) {
      console.log('[MIGR-0185] services ja existe')
      return
    }

    const col = new Collection({
      name: 'services',
      type: 'base',
      listRule: '',
      viewRule: '',
      createRule: '',
      updateRule: '',
      deleteRule: '',
    })

    // Identificacao
    col.fields.add(new TextField({ name: 'name', required: true }))
    col.fields.add(new TextField({ name: 'description', required: false }))
    // Codigo do servico no SOU.IS (para casar com a OS e a nota)
    col.fields.add(new TextField({ name: 'souis_code', required: false }))
    // Grupo: "Bucha", "Bandeja", "Suspensao"... para agrupar no orcamento
    col.fields.add(new TextField({ name: 'service_group', required: false }))
    // Preco de mao de obra
    col.fields.add(new NumberField({ name: 'price', required: false, min: 0 }))
    col.fields.add(new NumberField({ name: 'cost', required: false, min: 0 }))
    // Tempo medio de execucao (minutos) — ajuda a montar o prazo
    col.fields.add(new NumberField({ name: 'duration_minutes', required: false, min: 0 }))
    col.fields.add(new BoolField({ name: 'active', required: false }))
    // A IA pode oferecer este servico ao cliente?
    col.fields.add(new BoolField({ name: 'ai_enabled', required: false }))
    col.fields.add(new TextField({ name: 'notes', required: false }))

    try {
      app.save(col)
      console.log('[MIGR-0185] colecao services criada')
    } catch (eCol) {
      console.log('[MIGR-0185-ERR]', String(eCol).slice(0, 200))
      return
    }

    // ------------------------------------------------------------------
    // Sementes: mao de obra que ele ja cobra (valores em branco — ele preenche)
    // Regra: preco vazio NAO e preco zero. A IA so oferece servico com preco.
    // ------------------------------------------------------------------
    const sementes = [
      [
        'Troca de bucha de bandeja',
        'Bucha',
        'Mao de obra para substituir as buchas da bandeja (por lado)',
      ],
      [
        'Montagem de bandeja completa',
        'Bandeja',
        'Montar a bandeja com buchas novas e instalar no veiculo',
      ],
      ['Troca de amortecedor', 'Suspensao', 'Substituir amortecedor (por unidade/lado)'],
      ['Troca de coxim de amortecedor', 'Suspensao', 'Substituir coxim/batente do amortecedor'],
      ['Troca de pivô de suspensao', 'Suspensao', 'Substituir pivo (por lado)'],
      ['Troca de terminal de direcao', 'Direcao', 'Substituir terminal (por lado)'],
      ['Alinhamento', 'Alinhamento', 'Alinhamento de direcao'],
      ['Balanceamento', 'Balanceamento', 'Balanceamento de rodas'],
      ['Troca de pastilha de freio', 'Freio', 'Substituir pastilhas (por eixo)'],
      ['Troca de disco de freio', 'Freio', 'Substituir discos (por eixo)'],
      ['Servico de torno / usinagem', 'Usinagem', 'Recuperacao de peca no torno'],
      [
        'Diagnostico / avaliacao',
        'Diagnostico',
        'Avaliacao do veiculo para identificar o problema',
      ],
    ]
    let criados = 0
    for (let i = 0; i < sementes.length; i++) {
      try {
        const rec = new Record(col)
        rec.set('name', sementes[i][0])
        rec.set('service_group', sementes[i][1])
        rec.set('description', sementes[i][2])
        rec.set('active', true)
        rec.set('ai_enabled', false)
        rec.set('price', 0)
        app.save(rec)
        criados++
      } catch (eSeed) {
        console.log('[MIGR-0185-SEED-ERR]', String(eSeed).slice(0, 120))
      }
    }
    console.log('[MIGR-0185] serviços criados: ' + criados)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('services')
      app.delete(col)
    } catch (_) {}
  },
)
