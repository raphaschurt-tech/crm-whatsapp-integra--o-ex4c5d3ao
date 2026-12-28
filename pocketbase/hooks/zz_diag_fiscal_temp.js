// STUB — este diagnostico cumpriu o papel dele em 26/12 (leu as rejeicoes da
// fiscal_queue no boot e mostrou o erro real na resposta da Sefin).
//
// POR QUE VIROU STUB (28/12): o `onBootstrap` deste hook DERRUBOU o boot do
// backend no deploy da 0.0.1115 — o boot guard quarantinou o hook e reverteu o
// conjunto, e por isso a publicacao falhou com `integrations.ok = false`.
// Um onBootstrap que lanca impede o backend inteiro de subir.
//
// A regra que fica: hook de diagnostico NAO usa onBootstrap. Se precisar ler
// algo do banco, usa routerAdd com token, que so roda quando eu chamo.
//
// Nao remover o arquivo: apagar arquivo NAO remove a rota neste ambiente — o
// que remove e deixar o stub assim e aplicar de novo.

routerAdd('GET', '/backend/v1/zz_diag_fiscal_temp', (e) => {
  return e.json(404, { ok: false, error: 'nao encontrado' })
})
