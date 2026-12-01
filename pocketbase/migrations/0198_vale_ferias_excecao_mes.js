/// <reference path="../pb_data/types.d.ts" />
// 0198 — as férias de dezembro/2026 e janeiro/2027 como EXCEÇÃO de mês
//
// PROBLEMA: dezembro/2026 a RPA trabalha só até o dia 18, e janeiro/2027 só
// começa no dia 4 (volta das férias). Isso é exceção de DOIS meses, não regra do
// ano: eu tinha gravado `start_day = 4`, que cortava os dias 1, 2 e 3 de todos
// os meses — fevereiro perdia 3 dias úteis e o vale saía menor, sem aviso.
//
// SOLUÇÃO: campo `vale_exception_months` no cadastro, no formato
//   AAAA-MM:inicio,fim  (separados por ;)
//   "2026-12:1,18;2027-01:4,0"  ->  dez trabalha do 1 ao 18; jan do 4 ao fim.
// Fora desses meses, o mês é contado inteiro.
migrate(
  (app) => {
    // calendário de exceções da RPA (férias)
    const excecoes = '2026-12:1,18;2027-01:4,0'

    let ajustados = 0
    try {
      const pessoas = app.findRecordsByFilter('customers', 'vale_active = true', '', 200, 0)
      for (let i = 0; i < pessoas.length; i++) {
        const p = pessoas[i]
        const diario = p.getFloat('vale_daily_rate') || 0
        if (diario <= 0) continue // valor fixo não depende de dia útil
        p.set('vale_exception_months', excecoes)
        p.set('vale_start_day', 1)
        p.set('vale_end_day', 0)
        try {
          app.save(p)
          ajustados++
          console.log('[0198] ' + p.getString('name') + ' -> ' + excecoes)
        } catch (eS) {
          console.log('[0198-ERR] ' + p.getString('name') + ': ' + String(eS).slice(0, 120))
        }
      }
    } catch (eL) {
      console.log('[0198-LIST-ERR]', String(eL).slice(0, 150))
    }

    console.log('[0198] ' + ajustados + ' cadastro(s) com exceção de mês')
  },
  (app) => {
    // não desfaz: voltar ao start_day=4 reintroduziria o erro
  },
)
