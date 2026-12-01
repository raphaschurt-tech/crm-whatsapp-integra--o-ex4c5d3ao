/// <reference path="../pb_data/types.d.ts" />
// 0200 — cópia do aviso do vale para o dono
//
// PEDIDO (30/11): "pode enviar para Pedro com uma cópia para mim."
//
// Então o aviso do vale passa a sair para duas pessoas: quem paga (Pedro) e uma
// cópia para ele, que confere antes. A cópia tem o mesmo texto avisando que é
// cópia, para não confundir com a mensagem real.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('settings')
    } catch (_) {
      return
    }

    let mudou = false
    if (!col.fields.getByName('vale_payer_copy_phone')) {
      col.fields.add(new TextField({ name: 'vale_payer_copy_phone', max: 20 }))
      mudou = true
    }
    if (!col.fields.getByName('vale_payer_copy_name')) {
      col.fields.add(new TextField({ name: 'vale_payer_copy_name', max: 120 }))
      mudou = true
    }
    if (mudou) {
      try {
        app.save(col)
        console.log('[0200] campos de cópia criados')
      } catch (eS) {
        console.log('[0200-ERR] salvar settings: ' + String(eS).slice(0, 150))
        return
      }
    }

    // grava o telefone dele como destino da cópia
    try {
      const cfg = app.findRecordsByFilter('settings', '', '-created', 1, 0)
      if (cfg && cfg.length > 0) {
        const s = cfg[0]
        if (!s.getString('vale_payer_copy_phone')) {
          s.set('vale_payer_copy_phone', '5511947518805')
          s.set('vale_payer_copy_name', 'Raphael')
          app.save(s)
          console.log('[0200] copia configurada para 5511947518805')
        }
      }
    } catch (eC) {
      console.log('[0200-ERR-COPY] ' + String(eC).slice(0, 150))
    }
  },
  (app) => {
    // mantém os campos: são só configuração
  },
)
