/// <reference path="../pb_data/types.d.ts" />
// 0203 — corrige a classificação recibo / guia / arquivo
//
// A 0202 leu o campo de arquivos com `getString('files')` — que num campo do tipo
// file NÃO devolve a lista, devolve vazio. Resultado: os 25 registros ficaram
// todos como "arquivo" e nada foi separado.
// Aqui a leitura é por `get('files')`, que devolve o array de nomes.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('rh_documentos')
    } catch (_) {
      return
    }

    function ehRecibo(n) {
      return (
        n.indexOf('recibo') === 0 ||
        n.indexOf('aviso_de_f') !== -1 ||
        n.indexOf('aviso_de_ferias') !== -1 ||
        n.indexOf('termo_de_rescis') !== -1 ||
        n.indexOf('termo_de_quita') !== -1 ||
        n.indexOf('folha_de_pagamento') !== -1 ||
        n.indexOf('folha_de_adiantamento') !== -1
      )
    }
    function ehGuia(n) {
      return (
        n.indexOf('guia') === 0 ||
        n.indexOf('pgdasd') !== -1 ||
        n.indexOf('dare') !== -1 ||
        n.indexOf('_das_') !== -1
      )
    }

    let recibos = 0
    let guias = 0
    let arquivos = 0

    try {
      const todos = app.findRecordsByFilter('rh_documentos', '', '-created', 500, 0)
      for (let i = 0; i < todos.length; i++) {
        const r = todos[i]
        let lista = []
        try {
          const bruto = r.get('files')
          if (bruto && bruto.length !== undefined) {
            for (let j = 0; j < bruto.length; j++) lista.push(String(bruto[j]).toLowerCase())
          }
        } catch (_) {
          lista = []
        }

        let temRecibo = false
        let temGuia = false
        for (let j = 0; j < lista.length; j++) {
          if (ehRecibo(lista[j])) temRecibo = true
          else if (ehGuia(lista[j])) temGuia = true
        }

        // o registro é RECIBO se tem qualquer coisa assinável; senão GUIA se tem
        // guia; senão é arquivo de conferência.
        let papel = 'arquivo'
        if (temRecibo) papel = 'recibo'
        else if (temGuia) papel = 'guia'

        try {
          r.set('document_role', papel)
          app.save(r)
          if (papel === 'recibo') recibos++
          else if (papel === 'guia') guias++
          else arquivos++
        } catch (eS) {
          console.log('[0203-SAVE-ERR]', String(eS).slice(0, 120))
        }
      }
    } catch (eL) {
      console.log('[0203-LIST-ERR]', String(eL).slice(0, 150))
    }

    console.log(
      '[0203-CLASSIFICADO] recibos=' + recibos + ' guias=' + guias + ' arquivo=' + arquivos,
    )
  },
  (app) => {},
)
