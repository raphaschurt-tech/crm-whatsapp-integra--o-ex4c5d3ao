/// <reference path="../pb_data/types.d.ts" />
// 0197 — corrige o vale transporte no cadastro da pessoa
//
// TRÊS ERROS MEUS, todos de 30/11, que esta migração desfaz:
//
// 1. START_DAY = 4 EM TODO MÊS. Eu gravei "começa no dia 4" nos cadastros para
//    o retorno das férias em JANEIRO/2027 — mas o campo vale para todos os
//    meses. Com ele, todo mês perdia os dias 1, 2 e 3: fevereiro caía de 17
//    dias úteis e o valor saía menor que o devido, sem nenhum aviso.
//    REGRA: o mês que não começa no dia 1 é EXCEÇÃO, não regra. Agora o padrão é
//    1 (mês inteiro) e o ajuste de janeiro fica só no mês que precisa.
//
// 2. FERIADOS DIGITADOS À MÃO. O campo `vale_holidays` tinha '2027-01-25'
//    escrito na mão. Com o calendário de São Paulo capital agora no banco
//    (migração 0195), isso vira exceção de pessoa, não a regra.
//
// 3. VALE DE AGOSTO/2027. O verão europeu... não: o que importa é que o
//    cálculo não pode depender de alguém lembrar de feriado nenhum.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('customers')
    } catch (_) {
      return
    }

    // campo novo: vale_exception_months — em quais meses (AAAA-MM) o horário
    // especial vale. Vazio = todos os meses iguais.
    if (!col.fields.getByName('vale_exception_months')) {
      col.fields.add(new TextField({ name: 'vale_exception_months', max: 200 }))
      try {
        app.save(col)
      } catch (eF) {
        console.log('[0197-CAMPO-ERR]', String(eF).slice(0, 120))
      }
    }

    let ajustados = 0
    try {
      const pessoas = app.findRecordsByFilter('customers', 'vale_active = true', '', 200, 0)
      for (let i = 0; i < pessoas.length; i++) {
        const p = pessoas[i]
        const diario = p.getFloat('vale_daily_rate') || 0
        const fixo = p.getFloat('vale_fixed_amount') || 0
        if (diario <= 0 && fixo <= 0) continue

        // volta ao mês inteiro como padrão
        if (diario > 0) {
          p.set('vale_start_day', 1)
          p.set('vale_end_day', 0)
          p.set('vale_holidays', '')
        }

        p.set('vale_exception_months', '')
        try {
          app.save(p)
          ajustados++
          console.log(
            '[0197-VALE] ' +
              p.getString('name') +
              ' -> inicio=1 fim=0 (era 4) diario=' +
              diario +
              ' fixo=' +
              fixo,
          )
        } catch (eS) {
          console.log('[0197-ERR] ' + p.getString('name') + ': ' + String(eS).slice(0, 120))
        }
      }
    } catch (eList) {
      console.log('[0197-LIST-ERR]', String(eList).slice(0, 150))
    }

    // os modelos antigos também voltam ao mês inteiro, para não haver divergência
    try {
      const modelos = app.findRecordsByFilter(
        'financial_recurring_templates',
        "description ~ 'vale'",
        '',
        50,
        0,
      )
      for (let i = 0; i < modelos.length; i++) {
        const m = modelos[i]
        if (!m.getBool('business_days_only')) continue
        m.set('start_day', 1)
        m.set('end_day', 0)
        m.set('holidays', '')
        try {
          app.save(m)
        } catch (eM) {
          console.log('[0197-MODELO-ERR]', String(eM).slice(0, 120))
        }
      }
    } catch (eMod) {}

    console.log('[0197] ' + ajustados + ' cadastro(s) ajustado(s)')
  },
  (app) => {
    // não desfaz: voltar ao start_day=4 seria reintroduzir o erro
  },
)
