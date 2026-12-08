/// <reference path="../pb_data/types.d.ts" />
// 0229 — Status de cancelamento de nota na fila fiscal
//
// MOTIVO (08/12/2026): o botão "Cancelar tudo" (pedido dele) precisa marcar uma
// nota JÁ AUTORIZADA como "cancelamento pedido", para o worker do certificado
// (na máquina dele) transmitir o evento de cancelamento na SEFAZ.
//
// O select de `fiscal_queue.status` só tinha pendente/processando/autorizada/
// rejeitada/cancelada. Marcar como 'cancelada' direto seria mentira: o
// cancelamento na SEFAZ pode ser recusado (rejeição 501 quando o prazo passou,
// por exemplo). Então entra um status intermediário:
//
//   cancelamento_solicitado = "o CRM pediu", NÃO "a SEFAZ aceitou"
//
// Só vira `cancelada` quando o worker devolve o evento homologado.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) {
      console.log('[0229] ERRO: campo status nao encontrado em fiscal_queue')
      return
    }
    campo.values = [
      'pendente',
      'processando',
      'autorizada',
      'rejeitada',
      'cancelamento_solicitado',
      'cancelada',
    ]
    app.save(col)
    console.log('[0229] fiscal_queue.status: + cancelamento_solicitado')
  },
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) return
    campo.values = ['pendente', 'processando', 'autorizada', 'rejeitada', 'cancelada']
    app.save(col)
  },
)
