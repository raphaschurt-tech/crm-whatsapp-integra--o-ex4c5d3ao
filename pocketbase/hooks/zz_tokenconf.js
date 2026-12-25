// DESATIVADO em 25/12/2026 — vazamento de segredo por chave fixa no codigo.
//
// O QUE ERA: rota de diagnostico temporaria para conferir se o worker tinha
// token para puxar a fila fiscal. Ela respondia a quem mandasse
// `?k=dgp-2026-12-24`, uma senha ESCRITA NESTE ARQUIVO e versionada — provado
// em 25/12: um GET devolveu a fila fiscal, o ambiente, a serie de teste e o
// TAMANHO do token do worker. Qualquer pessoa com o repositorio (que e
// publico) sabia a chave.
//
// Mantido como stub inerte porque APAGAR O ARQUIVO NAO DESREGISTRA A ROTA no
// Skip Cloud: a rota antiga continua viva no backend publicado. O unico jeito
// de mata-la e reescrever o mesmo caminho respondendo 404.
routerAdd('GET', '/backend/v1/zz/tokenconf', (e) => {
  return e.json(404, { ok: false, motivo: 'rota_desativada' })
})
