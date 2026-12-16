/// <reference path="../pb_data/types.d.ts" />
// 0235 — Faturamento por exceção (sem recebimento) fica registrado na OS
//
// PEDIDO DO RAPHAEL (15/12/2026, voz):
//   "libera com senha do ADM faturar sem registrar pagamento"
//
// O fluxo normal é: cobra na máquina → o pagamento fatura a OS sozinho. Este
// caminho é a exceção: a máquina falhou e o cliente pagou por fora (dinheiro,
// transferência, outra máquina). Exige a senha de um administrador.
//
// O que muda em `orders`:
//   faturamento_manual_motivo  por que foi faturado à mão (obrigatório)
//   faturamento_manual_por     quem confirmou (e-mail do admin)
//   faturamento_manual_em      quando

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('orders')
    let mudou = false

    if (!col.fields.getByName('faturamento_manual_motivo')) {
      col.fields.add(new TextField({ name: 'faturamento_manual_motivo', max: 300 }))
      mudou = true
    }
    if (!col.fields.getByName('faturamento_manual_por')) {
      col.fields.add(new TextField({ name: 'faturamento_manual_por', max: 200 }))
      mudou = true
    }
    if (!col.fields.getByName('faturamento_manual_em')) {
      col.fields.add(new DateField({ name: 'faturamento_manual_em' }))
      mudou = true
    }

    if (mudou) app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('orders')
      const rem = ['faturamento_manual_motivo', 'faturamento_manual_por', 'faturamento_manual_em']
      for (let i = 0; i < rem.length; i++) {
        if (col.fields.getByName(rem[i])) col.fields.removeByName(rem[i])
      }
      app.save(col)
    } catch (_) {}
  },
)
