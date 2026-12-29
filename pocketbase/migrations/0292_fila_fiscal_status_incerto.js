// AUTOR: Sistemas (29/12/2026)
//
// STATUS "INCERTO" NA FILA FISCAL — a NF-e 4084 obrigou esta migration.
//
// O QUE ACONTECEU: em 29/12 o envio da NF-e 4084 estourou o timeout de 30s.
// O worker gravou `status = 'rejeitada'` e o CRM mostrou "rejeitada". Mas o
// timeout aconteceu DURANTE a transmissao: a SEFAZ pode ter autorizado a nota
// e a resposta se perdeu no caminho. O CRM nao gravou chave nenhuma (0
// caracteres de resposta), entao nao ha como consultar.
//
// POR QUE ISSO E PERIGOSO: "rejeitada" e a unica palavra que libera faturar
// de novo (a trava de duplicidade ignora rejeitada). Se a 4084 existir na
// SEFAZ, o segundo faturamento sai com o mesmo numero e volta como 539
// (duplicidade) — ou, pior, com numero novo e duas notas para a mesma venda.
//
// "incerto" e a verdade dita com o nome certo:
//   - a trava de duplicidade TRATA como documento vivo (bloqueia novo)
//   - a tela mostra "sem resposta da SEFAZ — confira antes de faturar"
//   - o worker, com a chave gravada, consegue CONSULTAR e resolver
//
// A partir de agora o worker grava a chave ANTES de transmitir (nfeModule
// 1.2.0), entao "incerto" tem sempre uma chave para consultar. Este status e
// a rede de seguranca para o caso de ainda faltar.
//
// O QUE NAO MUDA: 'rejeitada' continua sendo rejeicao de verdade (a SEFAZ
// respondeu e recusou). O caminho normal de faturar de novo nao e afetado.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) throw new Error('campo status nao encontrado em fiscal_queue')

    // Recria a lista de valores incluindo 'incerto'.
    // `values` e a lista fechada do SelectField; somar um valor e aditivo e
    // nao invalida nenhum registro existente.
    const valores = (campo.values || []).slice()
    if (valores.indexOf('incerto') === -1) valores.push('incerto')
    campo.values = valores
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) return
    // Remove o valor da lista. Registro que estiver em 'incerto' passa a ficar
    // com status invalido — por isso a reversao tambem devolve esses registros
    // para 'rejeitada', que era o comportamento antigo.
    try {
      const incertos = app.findRecordsByFilter('fiscal_queue', 'status = "incerto"', '', 500, 0)
      for (let i = 0; i < incertos.length; i++) {
        incertos[i].set('status', 'rejeitada')
        app.save(incertos[i])
      }
    } catch (_) {}

    const campo2 = col.fields.getByName('status')
    campo2.values = (campo2.values || []).filter(function (v) {
      return v !== 'incerto'
    })
    app.save(col)
  },
)
