/// <reference path="../pb_data/types.d.ts" />
// 0202 — Separa o que é RECIBO do que é GUIA de pagamento
//
// PEDIDO (01/12, voz): "eu quero que você acerte a parte dos recibos. Dentro da
// aba, só recibo. Você falou até do descritivo, tal, que você não interessa, é só
// o recibo onde o funcionário tem que assinar. Porque eu clico lá, imprimo e peço
// pra ele assinar."
//
// O QUE EU FIZ ERRADO: peguei TUDO que veio da contabilidade e joguei numa
// gaveta só chamada RH. Guia de FGTS, DAS, DARE de ICMS, guia de ISS não são
// recibo — são conta a pagar. E folha analítica / relatório de FGTS não são nem
// uma coisa nem outra: são conferência.
//
// COMO CLASSIFICO AGORA — pelo NOME DO ARQUIVO, não pelo e-mail, porque um mesmo
// e-mail traz coisas de tipos diferentes (a demissão do Lucas tem termo de
// rescisão e guia de FGTS juntos).
//
//   recibo  -> recibo_*, recibos_*, aviso_de_ferias, termo_de_rescisao,
//              termo_de_quitação, folha_de_pagamento (é o holerite que ele
//              assina), folha_de_adiantamento
//   guia    -> guia_*, pgdasd, dare, iss, das, fgts_guia
//   arquivo -> relatorio_*, folha_de_pro_labore (analítico), parcelamentos
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('rh_documentos')
    } catch (_) {
      return
    }

    // campo novo: o que o documento É, separado do assunto do e-mail
    try {
      if (!col.fields.getByName('document_role')) {
        col.fields.add(new TextField({ name: 'document_role', max: 20 }))
        app.save(col)
        col = app.findCollectionByNameOrId('rh_documentos')
      }
    } catch (eF) {
      console.log('[0202-CAMPO-ERR]', String(eF).slice(0, 120))
    }

    // reclassifica todo registro já existente, arquivo por arquivo
    let recibos = 0
    let guias = 0
    let arquivos = 0

    try {
      const todos = app.findRecordsByFilter('rh_documentos', '', '-created', 500, 0)
      for (let i = 0; i < todos.length; i++) {
        const r = todos[i]
        const nomes = r.getString('files')
        const lista = String(nomes || '')
          .split(',')
          .map(function (s) {
            return s.trim()
          })
          .filter(Boolean)

        let temRecibo = false
        let temGuia = false
        let temArquivo = false

        for (let j = 0; j < lista.length; j++) {
          const n = lista[j].toLowerCase()
          if (
            n.indexOf('recibo') === 0 ||
            n.indexOf('recibos') === 0 ||
            n.indexOf('aviso_de_f') !== -1 ||
            n.indexOf('aviso_de_ferias') !== -1 ||
            n.indexOf('termo_de_rescis') !== -1 ||
            n.indexOf('termo_de_quita') !== -1 ||
            n.indexOf('folha_de_pagamento') !== -1 ||
            n.indexOf('folha_de_adiantamento') !== -1
          ) {
            temRecibo = true
          } else if (
            n.indexOf('guia') === 0 ||
            n.indexOf('pgdasd') !== -1 ||
            n.indexOf('dare') !== -1 ||
            n.indexOf('guia_iss') !== -1 ||
            n.indexOf('_das_') !== -1
          ) {
            temGuia = true
          } else {
            temArquivo = true
          }
        }

        // o papel do REGISTRO é o do documento mais "assinável" que ele traz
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
          console.log('[0202-SAVE-ERR]', String(eS).slice(0, 120))
        }
      }
    } catch (eL) {
      console.log('[0202-LIST-ERR]', String(eL).slice(0, 150))
    }

    console.log(
      '[0202-CLASSIFICADO] recibos=' + recibos + ' guias=' + guias + ' arquivo=' + arquivos,
    )
  },
  (app) => {
    // não desfaz: a classificação é dado, não estrutura
  },
)
