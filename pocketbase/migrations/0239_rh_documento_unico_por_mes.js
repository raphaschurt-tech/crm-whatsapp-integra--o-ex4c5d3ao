/// <reference path="../pb_data/types.d.ts" />
// 0239 — UM recibo por mês: bloqueio de duplicata da contabilidade
//
// PEDIDO (18/12, voz): "eu quero um recibo só referente ao mês, não duplicidade
// de recibo. Coloca alguma forma aqui para não acontecer isso de novo, porque
// pega no I [OLHO]: às vezes, se mandar dois, ele lança os dois recibos. Coloca
// um bloqueio para não colocar duplicidade do recibo do mesmo mês."
//
// O CASO CONCRETO: a contabilidade mandou os recibos de férias DUAS VEZES —
// e-mail de 12/11 e e-mail de 18/11 — com os mesmos nomes de arquivo
// ("Recibo de Férias Flavio.pdf") e valores diferentes, porque o segundo saiu
// depois do reajuste (o primeiro usava o salário de setembro). A tela mostrou
// 6 recibos onde havia 3.
//
// POR QUE O DEDUPE ANTIGO NÃO PEGOU: ele compara `gmail_message_id`, e são dois
// e-mails de verdade, distintos. Comparar assunto também não resolve: um é
// "RPA - AVISOS E RECIBOS DE FÉRIAS FLAVIO, CAETANO E KENNEDY." e o outro
// "RPA - FÉRIAS KENNEDY, CAETANO E FLAVIO." — os mesmos nomes, em outra ordem.
//
// A CHAVE (`dedupe_key`) é montada com o que NÃO muda entre reenvios:
//   competência + tipo do assunto + papel + LISTA ORDENADA e normalizada dos
//   nomes dos anexos.
// Nos dois e-mails de férias a lista é a mesma (só a ordem muda), então a chave
// sai igual e a segunda é barrada.
//
// COMO O BLOQUEIO AGE: o hook desativa o mais ANTIGO e mantém o mais NOVO
// ativo — o reenvio da contabilidade normalmente é o cálculo corrigido, que foi
// exatamente o caso aqui. Nada é apagado: o desativado sai da lista de
// impressão e continua auditável (`status = 'duplicado'`, `notes` aponta o
// vencedor). Recibo é documento assinado; apagar impediria provar depois qual
// versão foi entregue.
migrate(
  (app) => {
    let col
    try {
      col = app.findCollectionByNameOrId('rh_documentos')
    } catch (_) {
      return
    }

    if (!col.fields.getByName('ativo')) {
      col.fields.add(new BoolField({ name: 'ativo', required: false }))
    }
    if (!col.fields.getByName('dedupe_key')) {
      col.fields.add(new TextField({ name: 'dedupe_key', required: false, max: 600 }))
    }
    app.save(col)
    console.log('[0239] campos ativo e dedupe_key garantidos')

    // normaliza o nome do anexo: minúsculo, sem acento, sem pontuação.
    // "Folha de Pagamento 09.2026..pdf" e "Folha de Pagamento 09.2026.pdf"
    // precisam virar a MESMA coisa, senão o reenvio passa batido.
    const normalizarNome = (bruto) => {
      let s = String(bruto || '').toLowerCase()
      s = s
        .replace(/[áàâãä]/g, 'a')
        .replace(/[éèêë]/g, 'e')
        .replace(/[íìîï]/g, 'i')
        .replace(/[óòôõö]/g, 'o')
        .replace(/[úùûü]/g, 'u')
        .replace(/ç/g, 'c')
      s = s.replace(/\.pdf$/g, '')
      s = s.replace(/[^a-z0-9]+/g, '')
      return s
    }

    const chaveDe = (comp, kind, papel, nomesJson) => {
      let nomes = []
      try {
        nomes = JSON.parse(String(nomesJson || '[]'))
      } catch (_) {
        nomes = []
      }
      if (!Array.isArray(nomes)) nomes = []
      const limpos = []
      for (let i = 0; i < nomes.length; i++) {
        const n = normalizarNome(nomes[i])
        if (n) limpos.push(n)
      }
      limpos.sort()
      return (
        String(comp || '') +
        '|' +
        String(kind || '') +
        '|' +
        String(papel || '') +
        '|' +
        limpos.join(',')
      )
    }

    // 1) preenche `ativo` e `dedupe_key` em tudo que já existe
    let total = 0
    let chaveados = 0
    try {
      const todos = app.findRecordsByFilter('rh_documentos', 'id != ""', '', 5000, 0)
      total = todos.length
      for (let i = 0; i < todos.length; i++) {
        const r = todos[i]
        let mudou = false
        if (r.getBool('ativo') !== true) {
          r.set('ativo', true)
          mudou = true
        }
        const k = chaveDe(
          r.getString('competencia'),
          r.getString('kind'),
          r.getString('document_role'),
          r.getString('file_names'),
        )
        if (k !== String(r.getString('dedupe_key') || '')) {
          r.set('dedupe_key', k)
          mudou = true
        }
        if (mudou) {
          app.save(r)
          chaveados++
        }
      }
      console.log('[0239] registros:', total, 'atualizados:', chaveados)
    } catch (e) {
      console.log('[0239-CHAVE-ERR]', String(e).slice(0, 200))
    }

    // 2) desduplica o que já está gravado. Fica ATIVO o mais NOVO de cada chave
    // (o reenvio da contabilidade é o cálculo corrigido: no caso de férias o de
    // 18/11 usava o salário de dezembro, o de 12/11 o de setembro).
    let desativados = 0
    try {
      const todos = app.findRecordsByFilter('rh_documentos', 'id != ""', '-created', 5000, 0)
      const grupos = {}
      for (let i = 0; i < todos.length; i++) {
        const r = todos[i]
        const k = String(r.getString('dedupe_key') || '')
        if (!k) continue
        if (!grupos[k]) grupos[k] = []
        grupos[k].push(r)
      }
      for (const k in grupos) {
        const lista = grupos[k]
        if (lista.length < 2) continue
        // a lista já vem em -created: o primeiro é o mais novo
        const vencedor = lista[0]
        for (let j = 1; j < lista.length; j++) {
          const perdedor = lista[j]
          if (perdedor.getBool('ativo') === false) continue
          perdedor.set('ativo', false)
          perdedor.set('status', 'duplicado')
          const nota =
            'Duplicado de ' +
            vencedor.id +
            ' (' +
            String(vencedor.getString('title') || '').slice(0, 80) +
            '), desativado em 18/12/2026 para não imprimir o mesmo recibo duas vezes.'
          perdedor.set('notes', nota)
          app.save(perdedor)
          desativados++
        }
      }
      console.log('[0239] duplicados desativados:', desativados)
    } catch (eD) {
      console.log('[0239-DEDUPE-ERR]', String(eD).slice(0, 200))
    }

    // 3) rede de segurança no banco: duas linhas ATIVAS com a mesma chave não
    // podem existir, nem por escrita manual.
    try {
      col = app.findCollectionByNameOrId('rh_documentos')
      const atual = col.indexes
      let tem = false
      for (let i = 0; i < atual.length; i++) {
        if (String(atual[i]).indexOf('idx_rh_doc_dedupe') !== -1) tem = true
      }
      if (!tem) {
        col.indexes = atual.concat([
          'CREATE UNIQUE INDEX idx_rh_doc_dedupe ON rh_documentos (dedupe_key) WHERE ativo = true',
        ])
        app.save(col)
        console.log('[0239] indice unico idx_rh_doc_dedupe criado')
      }
    } catch (eIdx) {
      // o hook sozinho já barra a próxima duplicata; o índice é reforço
      console.log('[0239-INDICE-ERR]', String(eIdx).slice(0, 200))
    }
  },
  (app) => {
    // não desfaz: ativo e dedupe_key são dado, não configuração
  },
)
