/// <reference path="../pb_data/types.d.ts" />
// 0238 — Interruptores do aviso de escalada no WhatsApp do dono
//
// PEDIDO DO RAPHAEL (17/12/2026, voz):
//   "pode fazer os três, mas se eu pedir para cancelar esses a escalada, para
//    de consumir, né? Na OpenAI... mas eu quero continuar por enquanto, tá?
//    Não é para remover."
//
// O aviso passa a ter um RESUMO escrito pela IA (em vez de repetir a conversa
// crua). Isso consome crédito por escalada. Estes dois campos permitem desligar
// sem mexer em código e sem tirar a escalada do lugar:
//
//   settings.escalation_summary_enabled  bool  — liga/desliga o resumo com IA
//   settings.escalation_notify_enabled   bool  — liga/desliga o aviso inteiro
//
// Padrão: os dois LIGADOS (é o que ele pediu: "quero continuar por enquanto").
// Desligar o resumo mantém o aviso, só que sem a chamada de IA (= zero crédito).
// Desligar o aviso para o WhatsApp dele de vez.

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('settings')
    let mudou = false

    if (!col.fields.getByName('escalation_summary_enabled')) {
      col.fields.add(new BoolField({ name: 'escalation_summary_enabled' }))
      mudou = true
    }
    if (!col.fields.getByName('escalation_notify_enabled')) {
      col.fields.add(new BoolField({ name: 'escalation_notify_enabled' }))
      mudou = true
    }

    if (mudou) app.save(col)

    // Liga os dois por padrão na configuração existente.
    try {
      const lista = app.findRecordsByFilter('settings', "id != ''", '-created', 5, 0)
      for (let i = 0; i < lista.length; i++) {
        const s = lista[i]
        if (
          s.get('escalation_summary_enabled') === null ||
          s.get('escalation_summary_enabled') === undefined
        ) {
          s.set('escalation_summary_enabled', true)
        }
        if (
          s.get('escalation_notify_enabled') === null ||
          s.get('escalation_notify_enabled') === undefined
        ) {
          s.set('escalation_notify_enabled', true)
        }
        app.save(s)
      }
    } catch (_) {}
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('settings')
      const rem = ['escalation_summary_enabled', 'escalation_notify_enabled']
      for (let i = 0; i < rem.length; i++) {
        if (col.fields.getByName(rem[i])) col.fields.removeByName(rem[i])
      }
      app.save(col)
    } catch (_) {}
  },
)
