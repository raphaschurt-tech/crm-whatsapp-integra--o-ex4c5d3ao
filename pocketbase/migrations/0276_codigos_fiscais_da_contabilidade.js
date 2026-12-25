// 0276 — Codigos fiscais da NFS-e conforme a CONTABILIDADE enviou (24/12/2026).
//
// NOTA DE NUMERACAO (25/12): escrito como 0275 na arvore, o banco registrou
// como 0276. Renomeado para casar com o banco (ver comentario em 0274).
//
// O QUE O RAPHAEL MANDOU (texto da contabilidade):
//   Codigo do servico (padrao nacional 6 digitos) - 14.01.01
//   Codigo Complementar Municipal - 14.01.01.009
//   NBS 1.2001.83.00 - "Servicos de manutencao e reparacao de outros maquinarios
//                      e equipamentos nao classificados em subposicoes anteriores"
//   NBS 1.2001.39.00
//   Indop 050101
//   ClassTrib 0000001
//   CST 000 - Tributacao Integral pelo IBS e CBS
//
// CONFLITO QUE PRECISEI RESOLVER (conferido na fonte oficial em 24/12/2026):
//
//  1) "NBS 1.2001.83.00" NAO e "outros maquinarios". A descricao oficial do
//     1.2001.83.00 e "Servicos de manutencao e reparacao de EQUIPAMENTOS
//     MILITARES". "Outros maquinarios nao classificados em subposicoes
//     anteriores" e o 1.2001.89.00. A contabilidade juntou o texto do 89 com o
//     codigo do 83.
//
//  2) Mais grave: pelo Anexo VIII, o 1.2001.83.00 SO e aceito com cClassTrib
//     200044 (CST 200, reducao de 60%). Com cClassTrib 000001 (CST 000) a DPS e
//     REJEITADA. Ou seja, "NBS 1.2001.83.00 + ClassTrib 000001" nao existe.
//
//  3) "ClassTrib 0000001" tem 7 digitos. O campo cClassTrib tem 6. O valor
//     oficial de CST 000 / tributacao integral e 000001.
//
//  4) O codigo municipal 14.01.01.009 e o 07498 de Sao Paulo, que diz
//     "EXCETO VEICULO" — nao se aplica a oficina. O de veiculo e o 07455. Mas
//     o campo nao existe na NFS-e nacional (so cTribNac de 6 digitos e cNBS de
//     9): os dois codigos municipais apontam para o MESMO cTribNac 140101, e a
//     distincao veiculo x nao-veiculo e feita pelo NBS.
//
// O QUE ESTA MIGRATION GRAVA (o que da para emitir sem rejeicao):
//   fiscal_ctrib_nac  = 140101
//   fiscal_cind_op    = 050101
//   fiscal_cclass_trib= 000001
//   fiscal_cst        = 000
//   fiscal_nbs        = 120013900  (1.2001.39.00, o da lista deles que aceita
//                                   CST 000 / cClassTrib 000001)
//   E o mesmo NBS nos 12 servicos.
//
// NAO uso 120018300 (1.2001.83.00): alem de ser equipamento militar, exigiria
// cClassTrib 200044 e mudaria o CST da nota inteira. Se for isso que a
// contabilidade quer de verdade, ela precisa confirmar.
migrate(
  (app) => {
    const ALVO = {
      ctrib_nac: '140101',
      cind_op: '050101',
      cclass_trib: '000001',
      cst: '000',
      nbs: '120013900',
    }

    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_ctrib_nac', ALVO.ctrib_nac)
      st.set('fiscal_cind_op', ALVO.cind_op)
      st.set('fiscal_cclass_trib', ALVO.cclass_trib)
      st.set('fiscal_cst', ALVO.cst)
      st.set('fiscal_nbs', ALVO.nbs)
      app.save(st)
      console.log('[0276] settings fiscal atualizado')
    } catch (err) {
      console.log('[0276-ERR] settings: ' + String(err).slice(0, 180))
    }

    let atualizados = 0
    try {
      const servicos = app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < servicos.length; i++) {
        const s = servicos[i]
        let mudou = false
        if (s.getString('ctrib_nac') !== ALVO.ctrib_nac) {
          s.set('ctrib_nac', ALVO.ctrib_nac)
          mudou = true
        }
        if (s.getString('nbs_code') !== ALVO.nbs) {
          s.set('nbs_code', ALVO.nbs)
          mudou = true
        }
        if (mudou) {
          try {
            app.save(s)
            atualizados++
          } catch (_) {}
        }
      }
    } catch (err) {
      console.log('[0276-ERR] servicos: ' + String(err).slice(0, 180))
    }

    console.log(
      '[0276-RESUMO] ' + JSON.stringify({ servicos_atualizados: atualizados, alvo: ALVO }),
    )
  },
  (app) => {
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_nbs', '120013110')
      app.save(st)
      const servicos = app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < servicos.length; i++) {
        servicos[i].set('nbs_code', '120013110')
        app.save(servicos[i])
      }
    } catch (_) {}
  },
)
