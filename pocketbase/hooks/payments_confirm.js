// APAGADO EM 06/12/2026 — buraco de seguranca fechado.
//
// Esta rota era /backend/v1/payments/confirm e fazia:
//     quote.set('status', 'pago')  com NENHUMA autenticacao
// junto da pagina /pagamento/:id, que mostrava um codigo Pix escrito no codigo
// (nao vinha da chave da RPA). Qualquer pessoa com o link marcava o orcamento
// como pago sem pagar nada.
//
// O Raphael autorizou apagar ("pode apagar la o que ta furado la para nao ter
// perigo"). O arquivo fica como stub porque apagar o arquivo nao derruba a rota
// no pod — ela precisa existir para responder que nao existe mais.
//
// O pagamento de verdade agora entra por:
//   - Mercado Pago (webhook assinado), quando a credencial for configurada
//   - aprovacao pelo link: /backend/v1/quotes/aprovar/{token} (aprova, NAO paga)
routerAdd('POST', '/backend/v1/payments/confirm-desativado', (e) => {
  return e.json(410, {
    ok: false,
    error: 'Rota desativada. O pagamento e confirmado pelo gateway, nao pelo navegador.',
  })
})
