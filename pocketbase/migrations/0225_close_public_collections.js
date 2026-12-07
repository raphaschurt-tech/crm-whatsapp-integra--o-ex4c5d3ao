// Migracao 0225 (07/12/2026) — FECHA o que estava aberto ao publico no CRM.
//
// O QUE ELE MOSTROU (foto dos avisos): "Dados pessoais expostos", "senha/segredo
// exposto", "qualquer pessoa pode criar registros". No CRM (projeto 46639) os
// avisos reais, provados por GET sem login contra o backend:
//
//   webhook_received   list/view vazios  -> TODA conversa do WhatsApp legivel
//   message_processing list/view vazios  -> texto recebido e resposta da IA
//   chat_summaries     list/view/create/update vazios -> telefones e mensagens
//   payments           view + create vazios -> dava para confirmar pagamento
//   quotes             view vazio -> abria qualquer orcamento por id
//
// ⚠️ REGRA DO POCKETBASE (eu errei isso no app da festa): regra VAZIA ('') =
// liberado para todos; para BLOQUEAR e preciso NULL.
//
// O que passa a valer:
//   - tudo que e conversa/pagamento/dado pessoal: so usuario logado
//     (e delete so para admin, como ja era o padrao do projeto);
//   - quotes.view: o cliente abre o orcamento pelo LINK (payment_token). Por isso
//     a leitura publica continua valendo, mas so com o token na consulta — nunca
//     listando a tabela, nunca por id.
//
// Nada aqui muda campo, dado ou tela. So a permissao.
migrate((app) => {
  const logado = "@request.auth.id != ''"
  const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

  const regra = (nome, list, view, create, update, del) => {
    const col = app.findCollectionByNameOrId(nome)
    col.listRule = list
    col.viewRule = view
    col.createRule = create
    col.updateRule = update
    col.deleteRule = del
    app.save(col)
  }

  // conversas do WhatsApp — o pior vazamento
  regra('webhook_received', logado, logado, logado, soAdmin, soAdmin)

  // fila de processamento da IA (texto recebido + resposta + erro)
  regra('message_processing', logado, logado, null, logado, soAdmin)

  // resumo das conversas (telefone + previa)
  regra('chat_summaries', logado, logado, logado, logado, soAdmin)

  // pagamentos: nada de confirmar pagamento sem login
  regra('payments', logado, logado, logado, logado, soAdmin)

  // orcamento: publico SO com o token do link
  regra(
    'quotes',
    logado,
    "@request.query.payment_token != '' && payment_token = @request.query.payment_token",
    logado,
    logado,
    soAdmin,
  )
})
