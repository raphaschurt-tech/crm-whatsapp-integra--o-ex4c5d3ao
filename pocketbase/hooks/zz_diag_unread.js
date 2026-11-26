// SONDA DESLIGADA em 26/11/2026.
//
// Esta rota /backend/v1/zz_diag_unread serviu para descobrir que o campo "unread"
// do endpoint de chats da Z-API vem SEMPRE "0" (800 chats paginados + 3 conversas
// reais com badge alto no CRM) — não serve como fonte de "não lidas".
//
// Regra aprendida: apagar o arquivo NÃO derruba a rota em produção; o único jeito
// de matar é reescrever como stub 404. Mantido aqui só para isso.
routerAdd('GET', '/backend/v1/zz_diag_unread', (e) => {
  return e.json(404, { error: 'not found' })
})
