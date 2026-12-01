/// <reference path="../pb_data/types.d.ts" />
// 0195 — Calendário de feriados de São Paulo capital, completo e correto
//
// PEDIDO (30/11, voz): "o CRM tem como calcular os dias úteis? Ele vai ver os
// feriados aqui em São Paulo capital, porque tem feriado que é em São Paulo e
// não é em outro lugar, e feriado que é em outro lugar e não é aqui."
//
// O PROBLEMA QUE ISSO CORRIGE (três, todos meus):
//   1. O calendário tinha só 7 linhas, todas de 2027. 2026 estava VAZIO — então
//      qualquer competência de 2026 contava todo dia de semana como útil.
//   2. Faltavam feriados de São Paulo capital: Corpus Christi (municipal, Lei
//      14.485/2007), 09/07 Revolução Constitucionalista (estadual, Lei 9.497/97)
//      e o 20/11 Consciência Negra (nacional desde a Lei 14.759/2023).
//   3. Tinha DATA ERRADA: a Sexta-feira Santa de 2027 estava em 02/04, quando a
//      Páscoa de 2027 é 28/03 e a Paixão de Cristo é 26/03. Com o erro, o dia
//      26/03 (que é feriado) e o 02/04 (que é dia útil) eram trocados.
//
// REGRA: entra só o que a RPA realmente não trabalha. Carnaval e Corpus Christi
// são casos diferentes: Corpus Christi É feriado municipal na capital (Lei
// 14.485/2007), então entra; Carnaval é ponto facultativo, então entra marcado
// como "dia trabalhado" — se a RPA fechar no Carnaval, basta desmarcar.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('holidays')
    } catch (_) {
      return // coleção não existe: nada a fazer
    }

    // ---------- 1. apaga a Sexta-feira Santa de 2027 com data errada ----------
    try {
      const errado = app.findRecordsByFilter('holidays', "date = '2027-04-02'", '', 10, 0)
      for (let i = 0; i < errado.length; i++) {
        app.delete(errado[i])
      }
    } catch (e1) {
      console.log('[0195-DELETE-ERR]', String(e1).slice(0, 120))
    }

    // ---------- 2. o calendário de São Paulo capital ----------
    // origem='feriado'  -> não trabalha
    // origem='facultativo' -> ponto facultativo, conta como dia trabalhado
    const calendario = [
      // ================= 2026 (Páscoa 05/04) =================
      { d: '2026-01-01', n: 'Confraternização Universal', s: 'nacional', c: '' },
      { d: '2026-01-25', n: 'Aniversário de São Paulo (capital)', s: 'municipal', c: 'São Paulo' },
      { d: '2026-02-16', n: 'Carnaval (ponto facultativo)', s: 'facultativo', c: 'São Paulo' },
      { d: '2026-02-17', n: 'Carnaval (ponto facultativo)', s: 'facultativo', c: 'São Paulo' },
      { d: '2026-04-03', n: 'Sexta-feira Santa', s: 'nacional', c: '' },
      { d: '2026-04-21', n: 'Tiradentes', s: 'nacional', c: '' },
      { d: '2026-05-01', n: 'Dia do Trabalho', s: 'nacional', c: '' },
      { d: '2026-06-04', n: 'Corpus Christi', s: 'municipal', c: 'São Paulo' },
      { d: '2026-07-09', n: 'Revolução Constitucionalista de 1932', s: 'estadual', c: '' },
      { d: '2026-09-07', n: 'Independência do Brasil', s: 'nacional', c: '' },
      { d: '2026-10-12', n: 'Nossa Senhora Aparecida', s: 'nacional', c: '' },
      { d: '2026-11-02', n: 'Finados', s: 'nacional', c: '' },
      { d: '2026-11-15', n: 'Proclamação da República', s: 'nacional', c: '' },
      { d: '2026-11-20', n: 'Dia da Consciência Negra', s: 'nacional', c: '' },
      { d: '2026-12-25', n: 'Natal', s: 'nacional', c: '' },

      // ================= 2027 (Páscoa 28/03) =================
      { d: '2027-01-01', n: 'Confraternização Universal', s: 'nacional', c: '' },
      { d: '2027-01-25', n: 'Aniversário de São Paulo (capital)', s: 'municipal', c: 'São Paulo' },
      { d: '2027-02-08', n: 'Carnaval (ponto facultativo)', s: 'facultativo', c: 'São Paulo' },
      { d: '2027-02-09', n: 'Carnaval (ponto facultativo)', s: 'facultativo', c: 'São Paulo' },
      { d: '2027-03-26', n: 'Sexta-feira Santa', s: 'nacional', c: '' },
      { d: '2027-04-21', n: 'Tiradentes', s: 'nacional', c: '' },
      { d: '2027-05-01', n: 'Dia do Trabalho', s: 'nacional', c: '' },
      { d: '2027-05-27', n: 'Corpus Christi', s: 'municipal', c: 'São Paulo' },
      { d: '2027-07-09', n: 'Revolução Constitucionalista de 1932', s: 'estadual', c: '' },
      { d: '2027-09-07', n: 'Independência do Brasil', s: 'nacional', c: '' },
      { d: '2027-10-12', n: 'Nossa Senhora Aparecida', s: 'nacional', c: '' },
      { d: '2027-11-02', n: 'Finados', s: 'nacional', c: '' },
      { d: '2027-11-15', n: 'Proclamação da República', s: 'nacional', c: '' },
      { d: '2027-11-20', n: 'Dia da Consciência Negra', s: 'nacional', c: '' },
      { d: '2027-12-25', n: 'Natal', s: 'nacional', c: '' },
    ]

    let criados = 0
    let atualizados = 0
    for (let i = 0; i < calendario.length; i++) {
      const item = calendario[i]
      const trabalha = item.s === 'facultativo'
      let reg = null
      try {
        const achados = app.findRecordsByFilter(
          'holidays',
          `date = '${item.d}' && city = '${item.c}'`,
          '',
          1,
          0,
        )
        if (achados && achados.length > 0) reg = achados[0]
      } catch (_) {
        reg = null
      }
      if (!reg) {
        reg = new Record(col)
        reg.set('date', item.d)
        reg.set('city', item.c)
      } else {
        atualizados++
      }
      reg.set('name', item.n)
      reg.set('scope', item.s)
      reg.set('state', item.s === 'estadual' ? 'SP' : '')
      reg.set('is_working_day', trabalha)
      reg.set('notes', trabalha ? 'Ponto facultativo: desmarcar se a RPA não trabalhar.' : '')
      try {
        app.save(reg)
        if (!reg.id || atualizados === 0) criados++
      } catch (eSave) {
        console.log('[0195-SAVE-ERR]', item.d, String(eSave).slice(0, 120))
      }
    }

    console.log('[0195-CALENDARIO]', criados + ' criados, ' + atualizados + ' atualizados')
  },
  (app) => {
    // desfazer: remove o que esta migração trouxe (o calendário anterior é
    // restaurado pela 0193 se ela rodar de novo)
    try {
      const anos = ["date ~ '2026-'", "date ~ '2027-'", "date = '2027-04-02'"]
      for (let a = 0; a < anos.length; a++) {
        const rs = app.findRecordsByFilter('holidays', anos[a], '', 200, 0)
        for (let i = 0; i < rs.length; i++) app.delete(rs[i])
      }
    } catch (_) {}
  },
)
