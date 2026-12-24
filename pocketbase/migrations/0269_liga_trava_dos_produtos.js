// 0269 — LIGA A TRAVA nos produtos que vem do SOU.IS.
//
// Decisao do Raphael (24/12/2026): "a trava dos produtos que vem do SOU.IS tem
// que estar ativa para nao estragar as atualizacoes que fizermos nos produtos
// no CRM".
//
// A 0268 criou o campo products.sync_locked, mas nao marcou ninguem. Aqui todo
// produto com external_id preenchido (ou seja, que veio do SOU.IS) passa a ter
// sync_locked = true. Com isso o sync para de sobrescrever os campos de
// CADASTRO que o Raphael corrige a mao:
//     nome, marca, codigo de barras, codigo reduzido, familia, local
// e continua atualizando o que e' dado da fonte, nao cadastro:
//     preco, custo, estoque, fornecedor
// NCM, CEST, CFOP, CSOSN e origem o sync nunca tocou e continua nao tocando.
//
// Para devolver um produto ao SOU.IS basta marcar sync_locked = false na tela.
migrate(
  (app) => {
    const resumo = { travados: 0, ja_travados: 0, sem_external_id: 0, total: 0 }

    try {
      let off = 0
      for (let k = 0; k < 400; k++) {
        const lote = app.findRecordsByFilter('products', 'id != ""', 'sku', 500, off)
        if (!lote || lote.length === 0) break
        for (let i = 0; i < lote.length; i++) {
          const pr = lote[i]
          resumo.total++
          const ext = String(pr.getString('external_id') || '').trim()
          if (!ext) {
            resumo.sem_external_id++
            continue
          }
          if (pr.getBool('sync_locked') === true) {
            resumo.ja_travados++
            continue
          }
          try {
            pr.set('sync_locked', true)
            app.save(pr)
            resumo.travados++
          } catch (_) {}
        }
        off += 500
      }
    } catch (err) {
      console.log('[0269-ERR] ' + String(err).slice(0, 200))
    }

    console.log('[0269-TRAVA] ' + JSON.stringify(resumo))
  },
  (app) => {
    // Desfaz a trava em massa (o campo continua existindo, criado na 0268).
    try {
      let off = 0
      for (let k = 0; k < 400; k++) {
        const lote = app.findRecordsByFilter('products', 'id != ""', 'sku', 500, off)
        if (!lote || lote.length === 0) break
        for (let i = 0; i < lote.length; i++) {
          if (lote[i].getBool('sync_locked') === true) {
            lote[i].set('sync_locked', false)
            try {
              app.save(lote[i])
            } catch (_) {}
          }
        }
        off += 500
      }
    } catch (_) {}
  },
)
