/// <reference path="../pb_data/types.d.ts" />
// 0199 — Carnaval: a RPA NÃO trabalha (definido por ele em 30/11)
//
// PERGUNTA QUE FIZ: "deixei o Carnaval marcado como dia trabalhado, porque feriado
// mesmo ele não é — é ponto facultativo. Se a RPA fecha no Carnaval, me diz."
// RESPOSTA DELE: "8 e 9 de fevereiro não trabalhamos por conta do Carnaval."
//
// Então os dois dias passam a ser NÃO trabalhados e entram no cálculo do vale
// como feriado — o dia é descontado sozinho, sem ninguém digitar data no
// cadastro do funcionário.
//
// O 09/07 (Revolução Constitucionalista) já está marcado como feriado desde a
// 0195, e ele confirmou: "09/07 é feriado em São Paulo". Nada a mudar ali.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('holidays')
    } catch (_) {
      return
    }

    const carnaval = [
      { d: '2027-02-08', n: 'Carnaval' },
      { d: '2027-02-09', n: 'Carnaval' },
    ]

    let alterados = 0
    for (let i = 0; i < carnaval.length; i++) {
      const item = carnaval[i]
      try {
        const achados = app.findRecordsByFilter('holidays', `date = '${item.d}'`, '', 10, 0)
        if (achados.length === 0) {
          // não existia: cria já como não trabalhado
          const r = new Record(col)
          r.set('date', item.d)
          r.set('name', item.n)
          r.set('scope', 'nacional')
          r.set('city', '')
          r.set('is_working_day', false)
          app.save(r)
          alterados++
          console.log('[0199] criado ' + item.d + ' como feriado')
          continue
        }
        for (let j = 0; j < achados.length; j++) {
          const r = achados[j]
          if (r.getBool('is_working_day')) {
            r.set('is_working_day', false)
            r.set('name', item.n)
            r.set('scope', 'nacional')
            r.set('city', '')
            app.save(r)
            alterados++
            console.log('[0199] ' + item.d + ' -> NAO trabalha (Carnaval)')
          }
        }
      } catch (eC) {
        console.log('[0199-ERR]', item.d, String(eC).slice(0, 120))
      }
    }

    console.log('[0199] ' + alterados + ' dia(s) de Carnaval marcados como feriado')
  },
  (app) => {
    // volta ao estado anterior (ponto facultativo = trabalhado)
    try {
      const alvos = ['2027-02-08', '2027-02-09']
      for (let i = 0; i < alvos.length; i++) {
        const rs = app.findRecordsByFilter('holidays', `date = '${alvos[i]}'`, '', 10, 0)
        for (let j = 0; j < rs.length; j++) {
          rs[j].set('is_working_day', true)
          app.save(rs[j])
        }
      }
    } catch (_) {}
  },
)
