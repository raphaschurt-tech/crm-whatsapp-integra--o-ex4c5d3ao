/// <reference path="../pb_data/types.d.ts" />
// 0194 — RH: papel de funcionário + vale transporte na pessoa
//
// PEDIDO (30/11): "o funcionário é um cadastro, que pode ser cliente, fornecedor
// ou funcionário. Ou os três. Se ele tiver como funcionário, aparece no RH."
// E: "uma linha RH, dentro do RH estaria vale transporte, aí eu acharia o
// funcionário e colocaria o valor diário dele."
//
// DECISÃO DE DESENHO: NÃO se cria um cadastro de funcionário separado. A pessoa
// é UM registro em `customers`, com quantos papéis ela tiver — foi assim que ele
// decidiu em 16/11 ("cliente que também é fornecedor = UM registro com os dois
// papéis"). Criar outra tabela faria o mesmo Kennedy existir em dois lugares e
// um deles ficaria desatualizado.
//
// O QUE ESTA MIGRAÇÃO FAZ
// 1. Marca os três internos com o papel 'funcionario'.
// 2. Traz o valor do vale (que hoje vive solto em financial_recurring_templates)
//    para o próprio cadastro da pessoa.
// 3. Os campos antigos de financial_recurring_templates continuam lá — nada é
//    apagado — mas o RH passa a ser a fonte que ele edita.
migrate(
  (app) => {
    // ---------- campos de vale no cadastro da pessoa ----------
    let col = null
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (_) {
      console.log('[MIGR-0194] customers nao encontrada')
      return
    }

    const camposNovos = [
      ['vale_daily_rate', 'number', 'Vale transporte: valor por dia util (0 = nao usa)'],
      [
        'vale_fixed_amount',
        'number',
        'Vale transporte: valor fixo mensal (para quem nao e por dia)',
      ],
      ['vale_start_day', 'number', 'Vale: primeiro dia do mes que trabalha (ex.: 4 em janeiro)'],
      ['vale_end_day', 'number', 'Vale: ultimo dia do mes que trabalha (0 = ate o fim)'],
      ['vale_holidays', 'text', 'Vale: feriados que NAO se paga, AAAA-MM-DD separados por ;'],
      ['vale_active', 'bool', 'Recebe vale transporte'],
      ['hire_date', 'date', 'Data de admissao'],
    ]

    let existentes = {}
    try {
      const atuais = col.fields || []
      for (let i = 0; i < atuais.length; i++) {
        if (atuais[i] && atuais[i].name) existentes[atuais[i].name] = true
      }
    } catch (_) {}

    let criados = 0
    for (let i = 0; i < camposNovos.length; i++) {
      const nome = camposNovos[i][0]
      const tipo = camposNovos[i][1]
      const desc = camposNovos[i][2]
      if (existentes[nome]) continue
      try {
        if (tipo === 'number') {
          col.fields.add(new NumberField({ name: nome, required: false }))
        } else if (tipo === 'bool') {
          col.fields.add(new BoolField({ name: nome, required: false }))
        } else if (tipo === 'date') {
          col.fields.add(new DateField({ name: nome, required: false }))
        } else {
          col.fields.add(new TextField({ name: nome, required: false }))
        }
        criados++
      } catch (eF) {
        console.log('[MIGR-0194-ERR] campo ' + nome + ': ' + String(eF).slice(0, 120))
      }
    }
    if (criados > 0) {
      try {
        app.save(col)
        console.log('[MIGR-0194] campos criados: ' + criados)
      } catch (eS) {
        console.log('[MIGR-0194-ERR] save customers: ' + String(eS).slice(0, 150))
      }
    }

    // ---------- papel 'funcionario' nos internos ----------
    // ATENCAO: `roles` e um campo JSON (lista livre), NAO um select.
    // Conferido no schema real: {"name":"roles","type":"json"}.
    // Entao nao existe lista de valores permitidos — basta gravar o array.
    // Ler com get() e tratar o que vier; getStringSlice devolve vazio em JSON.

    // ---------- traz o vale dos templates para a pessoa ----------
    // Mapa nome no template -> telefone. O nome no template e texto livre
    // ("Vale transporte - Kennedy"), por isso a ligacao e pelo telefone.
    const mapa = [
      { nome: 'Kennedy', telefone: '5511954602345' },
      { nome: 'Caitano', telefone: '5511953531471' },
      { nome: 'Flavio', telefone: '5511947162596' },
    ]

    let templates = []
    try {
      templates = app.findRecordsByFilter('financial_recurring_templates', '', 'created', 100, 0)
    } catch (eT) {
      console.log('[MIGR-0194-ERR] templates: ' + String(eT).slice(0, 150))
    }

    let migrados = 0
    for (let i = 0; i < templates.length; i++) {
      const t = templates[i]
      const descricao = String(t.getString('description') || '').toLowerCase()
      if (descricao.indexOf('vale') === -1) continue

      // descobre de quem e este template
      let alvo = null
      for (let m = 0; m < mapa.length; m++) {
        const primeiroNome = mapa[m].nome.toLowerCase()
        if (descricao.indexOf(primeiroNome) !== -1) {
          alvo = mapa[m]
          break
        }
      }
      if (!alvo) continue

      // acha a pessoa pelo telefone
      let pessoa = null
      try {
        const semDdi = alvo.telefone.slice(2)
        const achados = app.findRecordsByFilter(
          'customers',
          'phone ~ {:t1} || phone ~ {:t2}',
          '-created',
          2,
          0,
          { t1: alvo.telefone, t2: semDdi },
        )
        if (achados && achados.length > 0) pessoa = achados[0]
      } catch (eB) {
        console.log('[MIGR-0194-ERR] busca ' + alvo.nome + ': ' + String(eB).slice(0, 120))
      }

      if (!pessoa) {
        console.log('[MIGR-0194] sem cadastro para ' + alvo.nome)
        continue
      }

      try {
        const porDia = Boolean(t.getBool('business_days_only'))
        pessoa.set('vale_active', true)
        if (porDia) {
          pessoa.set('vale_daily_rate', t.getFloat('daily_rate') || 0)
          pessoa.set('vale_fixed_amount', 0)
          pessoa.set('vale_start_day', t.getInt('start_day') || 1)
          pessoa.set('vale_end_day', t.getInt('end_day') || 0)
          pessoa.set('vale_holidays', String(t.getString('holidays') || ''))
        } else {
          pessoa.set('vale_daily_rate', 0)
          pessoa.set('vale_fixed_amount', t.getFloat('fixed_amount') || 0)
          pessoa.set('vale_start_day', 1)
          pessoa.set('vale_end_day', 0)
          pessoa.set('vale_holidays', '')
        }

        // papel de funcionario — roles e JSON, entao ler pelo get()
        let papeis = []
        try {
          const bruto = pessoa.get('roles')
          if (bruto && bruto.length !== undefined) {
            for (let b = 0; b < bruto.length; b++) papeis.push(String(bruto[b]))
          }
        } catch (_) {
          papeis = []
        }
        if (!papeis || papeis.length === 0) papeis = ['cliente']
        let temFunc = false
        for (let p = 0; p < papeis.length; p++) {
          if (String(papeis[p]).toLowerCase().indexOf('funcion') === 0) temFunc = true
        }
        if (!temFunc) papeis.push('funcionario')
        pessoa.set('roles', papeis)

        app.save(pessoa)
        migrados++
        console.log(
          '[MIGR-0194] vale migrado para ' +
            alvo.nome +
            ' (diario=' +
            (porDia ? t.getFloat('daily_rate') : 0) +
            ', fixo=' +
            (porDia ? 0 : t.getFloat('fixed_amount')) +
            ')',
        )
      } catch (eSave) {
        console.log('[MIGR-0194-ERR] save ' + alvo.nome + ': ' + String(eSave).slice(0, 150))
      }
    }

    console.log('[MIGR-0194] concluido: ' + migrados + ' vale(s) migrado(s)')
  },
  (app) => {
    // Rollback: os campos e valores migrados ficam (os templates originais
    // continuam intactos, entao nada se perde).
    console.log('[MIGR-0194] rollback: dados mantidos de proposito')
  },
)
