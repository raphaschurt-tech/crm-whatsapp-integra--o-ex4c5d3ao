/// <reference path="../pb_data/types.d.ts" />
// 0220 — Codigos fiscais da NFS-e informados pela contabilidade (05/12)
//
// PEDIDO DO RAPHAEL (05/12): ele foi buscar com a contabilidade e mandou:
//   NBS .................. 1.2001.39.00  -> no emissor vai 120013900
//   cIndOp ............... 050101
//   cClassTrib ........... 000001
//   CST .................. 000 (Tributacao integral pelo IBS e CBS)
//   Codigo do servico .... 14.01.01 (padrao nacional, 6 digitos) -> 140101
//
// Confere com o Anexo VIII da NFS-e: a NBS 1.2001.39.00 e aceita com o codigo
// de tributacao nacional 14.01.01, cIndOp 050101 e cClassTrib 000001 (CST 000).
//
// O regime_tributario ja existia como select com 'simples' — e o que a RPA e.
migrate(
  (app) => {
    // -------------------------------------- 1. codigos fiscais em settings
    try {
      const st = app.findCollectionByNameOrId('settings')

      if (!st.fields.getByName('fiscal_ctrib_nac')) {
        // Codigo de tributacao nacional do servico (6 digitos, sem pontos).
        st.fields.add(new TextField({ name: 'fiscal_ctrib_nac', required: false, max: 10 }))
      }
      if (!st.fields.getByName('fiscal_nbs')) {
        // NBS da nota: 9 digitos sem pontos (1.2001.39.00 -> 120013900).
        st.fields.add(new TextField({ name: 'fiscal_nbs', required: false, max: 12 }))
      }
      if (!st.fields.getByName('fiscal_cclass_trib')) {
        st.fields.add(new TextField({ name: 'fiscal_cclass_trib', required: false, max: 10 }))
      }
      if (!st.fields.getByName('fiscal_cind_op')) {
        st.fields.add(new TextField({ name: 'fiscal_cind_op', required: false, max: 10 }))
      }
      if (!st.fields.getByName('fiscal_cst')) {
        st.fields.add(new TextField({ name: 'fiscal_cst', required: false, max: 6 }))
      }
      app.save(st)
      console.log('[0220] settings: ctrib_nac / nbs / cclass_trib / cind_op / cst')
    } catch (e) {
      console.log('[0220] settings ERRO: ' + String(e))
    }

    // ------------------------------- 2. preenche os codigos em TODOS os servicos
    // A NFS-e exige o codigo por servico. Os 12 servicos cadastrados sao todos
    // de mao de obra automotiva, entao recebem o mesmo 14.01.01 / 1.2001.39.00.
    try {
      const servicos = app.findRecordsByFilter('services', "id != ''", 'created', 500, 0)
      let n = 0
      for (let i = 0; i < servicos.length; i++) {
        const s = servicos[i]
        if (!String(s.getString('ctrib_nac') || '').trim()) {
          s.set('ctrib_nac', '140101')
          n++
        }
        if (!String(s.getString('nbs_code') || '').trim()) {
          s.set('nbs_code', '120013900')
        }
        try {
          app.save(s)
        } catch (eServ) {
          console.log('[0220] servico ERRO: ' + String(eServ).slice(0, 120))
        }
      }
      console.log('[0220] services: ' + n + ' receberam o codigo 140101')
    } catch (e) {
      console.log('[0220] services ERRO: ' + String(e))
    }
  },
  (app) => {},
)
