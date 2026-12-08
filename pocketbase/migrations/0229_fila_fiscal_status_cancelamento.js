// 0229 — status de cancelamento de nota na fila fiscal
//
// MOTIVO (08/12/2026): o botão "cancelar tudo" precisa marcar uma nota JÁ
// AUTORIZADA como "cancelamento pedido", para o worker do certificado (na máquina
// do Raphael) transmitir o evento de cancelamento na SEFAZ. O select de
// `fiscal_queue.status` só tinha pendente/processando/autorizada/rejeitada/cancelada,
// e marcar como 'cancelada' direto seria mentira: o cancelamento na SEFAZ pode ser
// recusado (rejeição 501 quando passou o prazo, por exemplo).
//
// Então entra um status intermediário: `cancelamento_solicitado`. Ele significa
// "o CRM pediu", não "a SEFAZ aceitou". Só vira `cancelada` quando o worker
// devolve o evento homologado.
//
// Este arquivo só mexe no select — não altera registro nenhum.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) throw new Error('campo status nao encontrado em fiscal_queue')
    campo.values = [
      'pendente',
      'processando',
      'autorizada',
      'rejeitada',
      'cancelamento_solicitado',
      'cancelada',
    ]
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) return
    campo.values = ['pendente', 'processando', 'autorizada', 'rejeitada', 'cancelada']
    app.save(col)
  },
)
