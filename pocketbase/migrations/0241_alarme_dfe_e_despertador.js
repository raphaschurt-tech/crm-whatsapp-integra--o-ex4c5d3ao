/// <reference path="../pb_data/types.d.ts" />
// 0241 — campos do alarme do DF-e e do despertador do Almoxarifado
//
// PEDIDO (22/12, voz):
//  - "se der problema no Sefaz, eu acho que tinha que dar um alarme, uma
//    mensagem dizendo que não tá funcionando, porque o Sefaz parou e eu tô
//    achando que tava funcionando."
//  - "o agente... tem que trabalhar automaticamente, tem que trabalhar sozinho,
//    não preciso ficar dando comando pra ele fazer. Chegou alguma função pra
//    ele, ele vai lá e faz."
//
// O alarme precisa lembrar do último estado avisado, para não mandar mensagem
// a cada hora. O despertador precisa marcar em cada nota se o agente já passou
// por ela. Nada de campo novo em coleção que não usa — só os três aqui.
migrate(
  (app) => {
    // ---- settings: assinatura do último alarme enviado
    try {
      const s = app.findCollectionByNameOrId('settings')
      if (!s.fields.getByName('dfe_alarme_assinatura')) {
        s.fields.add(new TextField({ name: 'dfe_alarme_assinatura', required: false, max: 200 }))
        app.save(s)
        console.log('[0241] settings.dfe_alarme_assinatura criado')
      }
      if (!s.fields.getByName('almoxarifado_auto_ativo')) {
        s.fields.add(new BoolField({ name: 'almoxarifado_auto_ativo', required: false }))
        app.save(s)
        console.log('[0241] settings.almoxarifado_auto_ativo criado')
      }
      // liga por padrao: ele pediu que o agente trabalhe sozinho
      try {
        const st = app.findFirstRecordByFilter('settings', "id != ''")
        if (st && !st.getBool('almoxarifado_auto_ativo')) {
          st.set('almoxarifado_auto_ativo', true)
          app.save(st)
          console.log('[0241] almoxarifado_auto_ativo = true')
        }
      } catch (_) {}
    } catch (e) {
      console.log('[0241-SETTINGS-ERR]', String(e).slice(0, 200))
    }

    // ---- nfe_processed: marca de passagem do agente Almoxarifado
    try {
      const n = app.findCollectionByNameOrId('nfe_processed')
      let mudou = false
      if (!n.fields.getByName('almoxarifado_em')) {
        n.fields.add(new DateField({ name: 'almoxarifado_em', required: false }))
        mudou = true
      }
      if (!n.fields.getByName('almoxarifado_status')) {
        n.fields.add(new TextField({ name: 'almoxarifado_status', required: false, max: 40 }))
        mudou = true
      }
      if (!n.fields.getByName('almoxarifado_resposta')) {
        n.fields.add(new TextField({ name: 'almoxarifado_resposta', required: false, max: 4000 }))
        mudou = true
      }
      if (mudou) {
        app.save(n)
        console.log('[0241] nfe_processed: campos do almoxarifado criados')
      }
    } catch (e) {
      console.log('[0241-NFE-ERR]', String(e).slice(0, 200))
    }
  },
  (app) => {
    // não desfaz: são campos de dado, não configuração
  },
)
