/// <reference path="../pb_data/types.d.ts" />
// 0205 — Guarda o NOME ORIGINAL de cada PDF da contabilidade
//
// PROBLEMA (relatado pelo Raphael em 01/12): "o que me enviou agora, 1 é
// descritivo outro é uma guia" — ele recebeu dois PDFs e não sabia qual era qual.
//
// CAUSA: o download é feito por `$filesystem.fileFromURL`, que batiza o arquivo
// com a URL inteira do anexo do Gmail. O nome original ("Guia FGTS 08.2026.pdf")
// era lido e usado só no LOG, nunca gravado. Resultado: no storage o arquivo virou
// "6_x_amz_content_sha256_unsigned_payload_x_amz_credential_7685aa30...pdf", e é
// esse nome que ia no WhatsApp dele. Dois PDFs com nome de hash = dois PDFs
// indistinguíveis.
//
// O PDF em si estava CERTO (o binário abre e tem texto). Só o nome se perdeu.
//
// O QUE ESTA MIGRAÇÃO FAZ: cria `file_names`, um JSON com os nomes na MESMA ORDEM
// do campo `files`. O hook preenche ao arquivar; a tela lê daí para mostrar e para
// nomear o arquivo no envio.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('rh_documentos')
    } catch (_) {
      return
    }
    if (col.fields.getByName('file_names')) return

    col.fields.add(new TextField({ name: 'file_names', required: false, max: 5000 }))
    app.save(col)
    console.log('[0205] campo file_names criado')
  },
  (app) => {
    // não desfaz: o campo é dado, não configuração
  },
)
