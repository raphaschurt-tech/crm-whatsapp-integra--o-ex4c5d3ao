/// <reference path="../pb_data/types.d.ts" />
// 0196 — remove as duplicatas de Carnaval de 2027
//
// A 0195 trouxe o Carnaval com escopo "facultativo" e cidade São Paulo, mas a
// semeadura original da 0193 já tinha as mesmas datas como "nacional". Com as
// duas linhas, o cálculo ficava contraditório: uma dizia que trabalha, a outra
// que não. Aqui sai a antiga (nacional) e fica só a que diz expressamente que
// é ponto facultativo.
//
// POR QUE "PONTO FACULTATIVO" E NÃO "FERIADO": Carnaval não é feriado nacional
// (é ponto facultativo federal). Se a RPA fecha no Carnaval, basta desmarcar
// "dia trabalhado" na linha — e aí esse dia passa a ser descontado sozinho,
// sem ninguém precisar digitar data no modelo do funcionário.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('holidays')
    } catch (_) {
      return
    }

    const alvos = ['2027-02-08', '2027-02-09']
    let removidos = 0
    for (let i = 0; i < alvos.length; i++) {
      try {
        const rs = app.findRecordsByFilter(
          'holidays',
          `date = '${alvos[i]}' && scope = 'nacional'`,
          '',
          10,
          0,
        )
        for (let j = 0; j < rs.length; j++) {
          app.delete(rs[j])
          removidos++
        }
      } catch (eDel) {
        console.log('[0196-ERR]', alvos[i], String(eDel).slice(0, 120))
      }
    }

    // garante que sobrou exatamente a linha que diz "ponto facultativo"
    for (let i = 0; i < alvos.length; i++) {
      try {
        const rs = app.findRecordsByFilter('holidays', `date = '${alvos[i]}'`, '', 10, 0)
        if (rs.length === 0) {
          const r = new Record(col)
          r.set('date', alvos[i])
          r.set('name', 'Carnaval (ponto facultativo)')
          r.set('scope', 'facultativo')
          r.set('city', 'São Paulo')
          r.set('is_working_day', true)
          app.save(r)
        }
      } catch (eFix) {
        console.log('[0196-FIX-ERR]', alvos[i], String(eFix).slice(0, 120))
      }
    }

    console.log('[0196-CARNAVAL]', removidos + ' duplicatas removidas')
  },
  (app) => {
    // nada a desfazer: a 0193 recria as linhas nacionais se rodar de novo
  },
)
