// RH — arquiva os documentos da contabilidade que chegam por e-mail.
//
// PEDIDO (30/11): "quando a contabilidade enviar os recibos de adiantamento e
// pagamento e décimo terceiro etc, no e-mail já lançar e imprimir, pode ficar no
// RH"
//
// POR QUE UM ARQUIVO SEPARADO: o `nfe_email_inbox.js` tem 4.500 linhas e cuida
// de NOTA FISCAL, com regra de XML, chave de acesso e fila de conferência. Folha
// de pagamento não tem nada disso. Misturar faria uma mudança pequena virar
// risco num arquivo que já funciona — e no JSVM do Skip Cloud os callbacks não
// compartilham estado de qualquer jeito (globalThis não funciona, descoberto em
// 15/11).
//
// O QUE ELE FAZ
//   A cada 10 minutos, busca no Gmail os e-mails da contabilidade, pega os PDFs
//   anexados e guarda em `rh_documentos`, com o tipo e a competência lidos do
//   assunto. O arquivo passa a existir no CRM, imprimível, em vez de ser jogado
//   fora como acontece hoje.
//
// SOBRE "IMPRIMIR": o CRM deixa o PDF pronto e com botão de imprimir. Um site
// não manda para a impressora sem alguém confirmar — proteção do navegador.

cronAdd('rh-contabilidade-documentos', '*/10 * * * *', () => {
  function bIso() {
    try {
      return new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  // base64 -> bytes
  function b64ToBytes(b64) {
    try {
      const limpo = String(b64 || '')
        .replace(/^data:[^;]+;base64,/, '')
        .replace(/\s/g, '')
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const out = []
      let buffer = 0
      let bits = 0
      for (let i = 0; i < limpo.length; i++) {
        const ch = limpo.charAt(i)
        if (ch === '=') break
        const idx = chars.indexOf(ch)
        if (idx === -1) continue
        buffer = (buffer << 6) | idx
        bits += 6
        if (bits >= 8) {
          bits -= 8
          out.push((buffer >> bits) & 0xff)
        }
      }
      return new Uint8Array(out)
    } catch (e) {
      console.log('[RH-DOC-B64-ERR]', String(e).slice(0, 120))
      return null
    }
  }

  // "RPA - FOLHA DE ADIANTAMENTO 10.2026." -> { kind, competencia, employee }
  //
  // ⭐ 18/12 — COMPETÊNCIA DE RESERVA PELA DATA DO E-MAIL
  // Raphael: "segunda parcela do décimo terceiro não tá aqui também... férias
  // não apareceu nenhuma". O assunto "RPA - FOLHA 13º PARCELA 02 E GUIA INSS
  // 13º." e "RPA - AVISOS E RECIBOS DE FÉRIAS..." NÃO têm "MM.AAAA" — a
  // competência saía vazia, e a tela de Recibos esconde tudo que não tem mês
  // quando ele filtra por um mês. O documento estava lá, fora de alcance.
  // Sem data no assunto, vale o mês em que o e-mail chegou.
  function competenciaDaData(dataEmail) {
    try {
      const m = String(dataEmail || '').match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/)
      if (!m) return ''
      const meses = {
        jan: '01',
        feb: '02',
        mar: '03',
        apr: '04',
        may: '05',
        jun: '06',
        jul: '07',
        aug: '08',
        sep: '09',
        oct: '10',
        nov: '11',
        dec: '12',
      }
      const mm = meses[m[2].toLowerCase()]
      return mm ? m[3] + '-' + mm : ''
    } catch (_) {
      return ''
    }
  }

  // ⭐ 18/12 — CHAVE DE DUPLICATA (o bloqueio que ele pediu)
  // "eu quero um recibo só referente ao mês, não duplicidade de recibo... se
  // mandar dois, ele lança os dois recibos. Coloca um bloqueio para não colocar
  // duplicidade do recibo do mesmo mês."
  // A contabilidade mandou as férias duas vezes (12/11 e 18/11), com os mesmos
  // nomes de arquivo e valores diferentes. O dedupe antigo olha
  // `gmail_message_id`, e são dois e-mails de verdade: passou batido. O assunto
  // também não serve — um é "AVISOS E RECIBOS DE FÉRIAS FLAVIO, CAETANO E
  // KENNEDY" e o outro "FÉRIAS KENNEDY, CAETANO E FLAVIO": mesmos nomes, outra
  // ordem.
  // A chave usa o que NÃO muda entre reenvios: mês + tipo + papel + a lista
  // ORDENADA dos nomes dos anexos, sem acento e sem pontuação.
  function normalizarNome(bruto) {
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

  function chaveDedupe(comp, kind, papel, nomes) {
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

  function classificar(assunto, dataEmail) {
    const s = String(assunto || '').toUpperCase()
    let kind = 'outro'
    if (s.indexOf('ADIANTAMENTO') !== -1) kind = 'adiantamento'
    else if (s.indexOf('13') !== -1 || s.indexOf('DECIMO') !== -1 || s.indexOf('DÉCIMO') !== -1)
      kind = 'decimo_terceiro'
    else if (s.indexOf('FERIAS') !== -1 || s.indexOf('FÉRIAS') !== -1) kind = 'ferias'
    else if (s.indexOf('PAGAMENTO') !== -1) kind = 'pagamento'
    else if (s.indexOf('ENCARGO') !== -1 || s.indexOf('FGTS') !== -1 || s.indexOf('INSS') !== -1)
      kind = 'encargos'
    else if (s.indexOf('GUIA') !== -1 || s.indexOf('ISS') !== -1 || s.indexOf('SIMPLES') !== -1)
      kind = 'guia'
    else if (s.indexOf('FOLHA') !== -1) kind = 'folha'

    // competência: 10.2026 / 10/2026 / 2026-10
    let competencia = ''
    let m = s.match(/(\d{2})[.\/](\d{4})/)
    if (m) competencia = m[2] + '-' + m[1]
    if (!competencia) {
      m = s.match(/(\d{4})[.\/-](\d{2})/)
      if (m) competencia = m[1] + '-' + m[2]
    }

    // nomes citados quando o assunto lista funcionários
    let employee = ''
    const idx = s.indexOf('FÉRIAS')
    const idx2 = s.indexOf('FERIAS')
    const pos = idx !== -1 ? idx : idx2
    if (pos !== -1) {
      employee = String(assunto || '')
        .slice(pos)
        .replace(/F[ÉE]RIAS/i, '')
        .replace(/[.,;]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200)
    }

    if (!competencia) competencia = competenciaDaData(dataEmail)

    return { kind: kind, competencia: competencia, employee: employee }
  }

  let encontrados = 0
  let arquivados = 0
  let semAnexo = 0

  try {
    if (!$connectors || typeof $connectors.executeAsOwner !== 'function') {
      console.log('[RH-DOC-SKIP] conector Gmail indisponivel')
      return
    }

    // Contabilidade: Genese (rh@genesecontabil.com.br) e o financeiro da RPA.
    let res = null
    try {
      res = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
        // SÓ a contabilidade. O financeirorpa159 é o e-mail dele mesmo (Enel,
        // boletos de fornecedor) e enchia a lista de RH com assunto "peças".
        query: 'has:attachment filename:pdf from:genesecontabil.com.br',
        max_results: 25,
      })
    } catch (eBusca) {
      console.log('[RH-DOC-BUSCA-ERR]', String(eBusca).slice(0, 200))
      return
    }

    if (!res || !res.successful) {
      console.log('[RH-DOC-BUSCA-VAZIA]', JSON.stringify({ ok: Boolean(res && res.successful) }))
      return
    }

    const dados = res.data || res.result || {}
    const mensagens = dados.messages || dados.emails || []
    encontrados = mensagens.length

    for (let m = 0; m < mensagens.length; m++) {
      const msg = mensagens[m]
      const msgId = String(msg.id || msg.message_id || '')
      const subject = String(msg.subject || '')
      const senderEmail = String(msg.from || msg.sender || '')
      const senderName = String(msg.from_name || msg.sender_name || msg.from || '')
      const emailDate = String(msg.date || msg.internal_date || '')

      if (!msgId) continue

      // ⭐ classificarPapel — declaração DENTRO do callback (função no topo do
      // arquivo dá Hook scoping error no JSVM do Skip Cloud).
      //
      // POR QUE EXISTE: a classificação de papel (recibo x guia) foi feita SÓ
      // pela migração 0202, uma vez. E-mail que chega DEPOIS entra sem papel
      // nenhum, e a tela de RH filtra por `document_role`. Resultado: a folha
      // de pagamento de 11/2026 chegou em 04/12 e ficou invisível para ele,
      // mesmo estando arquivada com os PDFs certos.
      //
      // ⭐ FÉRIAS (corrigido 15/12): ele disse "não tem recibo de férias no RH".
      // O PDF do recibo estava arquivado, mas "Recibo de Férias Flavio.pdf" não
      // casava com nenhuma regra (só "recibo" NO COMEÇO contava, e aqui começa
      // com "Aviso de..."), então caía em 'arquivo' e ficava fora do filtro de
      // recibos. Aviso e recibo de férias passam a contar como recibo.
      //
      // ⚠️ Tem de ficar ANTES do bloco que resolve o registro existente: o
      // recálculo de papel de quem já tem arquivo (18/12) usa esta função.
      const classificarPapel = (nomesArquivos) => {
        let temRecibo = false
        let temGuia = false
        for (let p = 0; p < nomesArquivos.length; p++) {
          const n = String(nomesArquivos[p] || '').toLowerCase()
          if (
            n.indexOf('recibo') === 0 ||
            n.indexOf('recibos') === 0 ||
            n.indexOf('aviso_de_f') !== -1 ||
            n.indexOf('aviso de f') !== -1 ||
            n.indexOf('termo_de_rescis') !== -1 ||
            n.indexOf('termo de rescis') !== -1 ||
            n.indexOf('termo_de_quita') !== -1 ||
            n.indexOf('termo de quita') !== -1 ||
            n.indexOf('folha de pagamento') !== -1 ||
            n.indexOf('folha_de_pagamento') !== -1 ||
            n.indexOf('folha de adiantamento') !== -1 ||
            n.indexOf('folha_de_adiantamento') !== -1 ||
            n.indexOf('recibo de ferias') !== -1 ||
            n.indexOf('recibo de férias') !== -1 ||
            n.indexOf('recibo_de_ferias') !== -1 ||
            n.indexOf('aviso de ferias') !== -1 ||
            n.indexOf('aviso de férias') !== -1 ||
            n.indexOf('aviso_de_ferias') !== -1
          ) {
            temRecibo = true
          } else if (
            n.indexOf('guia') === 0 ||
            n.indexOf('pgdasd') !== -1 ||
            n.indexOf('dare') !== -1 ||
            n.indexOf('guia_iss') !== -1 ||
            n.indexOf('_das_') !== -1 ||
            n.indexOf('guia ') === 0
          ) {
            temGuia = true
          }
        }
        if (temRecibo) return 'recibo'
        if (temGuia) return 'guia'
        return 'arquivo'
      }

      // já arquivado antes? reprocessa só se estiver sem arquivo
      let existente = null
      try {
        const achou = $app.findRecordsByFilter(
          'rh_documentos',
          'gmail_message_id = {:mid}',
          '-created',
          1,
          0,
          { mid: msgId },
        )
        if (achou && achou.length > 0) existente = achou[0]
      } catch (_) {
        existente = null
      }
      // ⭐ 18/12 — PAPEL E MÊS RECALCULADOS EM REGISTRO JÁ ARQUIVADO
      // Antes era `continue` puro: documento que já tinha PDF nunca mais era
      // reclassificado. O lote que chegou em 01/12 ficou preso com
      // document_role='arquivo' e status='sem_anexo' APESAR de ter os PDFs
      // dentro. A aba RH → Recibos filtra por document_role === 'recibo':
      // a folha e o adiantamento de 09/2026 estavam lá, com 4 e 2 PDFs, e
      // simplesmente não apareciam para ele ("não tô encontrando nada").
      // Agora quem já tem arquivo tem papel, status e mês recalculados pelos
      // nomes guardados em `file_names` — sem baixar anexo de novo.
      if (existente && (existente.get('files') || []).length > 0) {
        try {
          let nomesExist = []
          try {
            nomesExist = JSON.parse(String(existente.getString('file_names') || '[]'))
          } catch (_) {
            nomesExist = []
          }
          if (!Array.isArray(nomesExist)) nomesExist = []
          const papelNovo = classificarPapel(nomesExist)
          const papelAntigo = String(existente.getString('document_role') || '')
          const statusAntigo = String(existente.getString('status') || '')
          // Competência vazia tira o documento de TODOS os filtros de mês:
          // o 13º parcela 2 e os recibos de férias estavam arquivados e
          // invisíveis. Preenche só quando está vazia, para não sobrescrever
          // mês que veio certo no assunto do e-mail.
          const compAntiga = String(existente.getString('competencia') || '')
          const compNova = compAntiga || competenciaDaData(emailDate)
          if (
            papelNovo !== papelAntigo ||
            statusAntigo !== 'arquivado' ||
            compNova !== compAntiga
          ) {
            existente.set('document_role', papelNovo)
            existente.set('status', 'arquivado')
            if (compNova && compNova !== compAntiga) existente.set('competencia', compNova)
            $app.save(existente)
            console.log(
              '[RH-DOC-PAPEL-CORRIGIDO]',
              JSON.stringify({
                assunto: String(subject || '').slice(0, 60),
                de: papelAntigo,
                para: papelNovo,
                statusAntigo: statusAntigo,
                competencia: compNova,
              }),
            )
          }
        } catch (eRe) {
          console.log('[RH-DOC-PAPEL-RECALC-ERR]', String(eRe).slice(0, 140))
        }
        continue
      }

      // anexos PDF
      let listaAnexos = msg.attachments || msg.files || []
      if (!Array.isArray(listaAnexos)) listaAnexos = []
      const anexos = []

      for (let a = 0; a < listaAnexos.length; a++) {
        const item = listaAnexos[a] || {}
        const nome = String(item.filename || item.name || item.file_name || '')
        const mime = String(item.mimeType || item.mime_type || item.content_type || '')
        const ehPdf = /\.pdf$/i.test(nome) || mime.toLowerCase().indexOf('pdf') !== -1
        if (!ehPdf) continue
        const attId = item.attachmentId || item.attachment_id || item.id || ''
        if (!attId) continue
        try {
          const att = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
            message_id: msgId,
            attachment_id: attId,
            file_name: nome || 'documento.pdf',
          })
          if (att && att.successful && att.data) {
            let b64 = ''
            if (typeof att.data === 'string') b64 = att.data
            else {
              const f = att.data.file || {}
              b64 = att.data.data || att.data.content || f.data || ''
            }
            if (b64) {
              const bytes = b64ToBytes(b64)
              if (bytes && bytes.length > 0) {
                anexos.push({ bytes: bytes, nome: nome || 'documento.pdf' })
              }
            }
          }
          if (att && att.successful && att.data) {
            // ⚠️ MEDIDO (diag 30/11): o conector não devolve os bytes no corpo —
            // devolve `display_url` e um objeto `file` com a URL de download.
            const jaTem = anexos.some((x) => x.nome === (nome || 'documento.pdf'))
            if (!jaTem) {
              const dadosAtt = att.data || {}
              const objFile = dadosAtt.file || {}
              // ⚠️ CORRIGIDO 01/12: o link do ARQUIVO é `file.s3url`.
              // `display_url` é só o endereço da mensagem no Gmail
              // (mail.google.com/mail/u/0/#all/...) — baixar ele devolve a
              // página de login do Google. Foi isso que gravou 67 arquivos de
              // ~945 KB de HTML com nome .pdf, e eu disse que estava
              // funcionando sem conferir o conteúdo.
              const urlBaixar = objFile.s3url || ''
              if (urlBaixar) {
                // ⚠️ O DOWNLOAD TEM DE SER NATIVO (corrigido 01/12).
                // Baixar com $http.send e remontar os bytes no JavaScript
                // DESTRUÍA o arquivo: 45% dos bytes viravam 0xFD e o PDF saía
                // com cabeçalho "%PDF-" e conteúdo ilegível.
                try {
                  const arquivoBin = $filesystem.fileFromURL(urlBaixar, 60)
                  if (arquivoBin && arquivoBin.size > 1000) {
                    // ⚠️ SEM rename (corrigido 15/12). Aqui o arquivo era
                    // reembrulhado com o nome original via `arquivoBin.read()`,
                    // que NÃO EXISTE no runtime goja: dava
                    // "TypeError: Object has no member 'read'" em TODO anexo,
                    // e o arquivo ia para o storage com o nome da URL do S3
                    // ("6_x_amz_content_sha256_..."), que era o que a tela
                    // mostrava. O nome bonito já é guardado na lista
                    // `file_names`, e a tela usa essa lista — o nome do
                    // storage não importa.
                    anexos.push({ file: arquivoBin, nome: nome || 'documento.pdf' })
                    console.log(
                      '[RH-DOC-BAIXADO-OK]',
                      JSON.stringify({
                        arquivo: nome,
                        bytes: arquivoBin.size || 0,
                        caminho: 'fileFromURL',
                      }),
                    )
                  } else {
                    console.log(
                      '[RH-DOC-BAIXADO-VAZIO]',
                      JSON.stringify({
                        arquivo: nome,
                        tamanho: arquivoBin ? arquivoBin.size || 0 : 0,
                      }),
                    )
                  }
                } catch (eDl) {
                  console.log('[RH-DOC-DOWNLOAD-ERR]', nome, String(eDl).slice(0, 140))
                }
              }
            }
          } else {
            console.log(
              '[RH-DOC-ATT-VAZIO]',
              JSON.stringify({ arquivo: nome, ok: Boolean(att && att.successful) }),
            )
          }
        } catch (eAtt) {
          console.log('[RH-DOC-ATT-ERR]', nome, String(eAtt).slice(0, 140))
        }
      }

      // os PDFs que vieram por base64 (sem link de download)
      try {
        for (let b = 0; b < anexos.length; b++) {
          if (anexos[b].file || !anexos[b].bytes) continue
          try {
            anexos[b].file = $filesystem.fileFromBytes(
              anexos[b].bytes,
              anexos[b].nome || 'documento.pdf',
            )
          } catch (eFB) {
            console.log('[RH-DOC-FROMBYTES-ERR]', String(eFB).slice(0, 140))
          }
        }
      } catch (_) {}

      const info = classificar(subject, emailDate)

      // grava o registro, com ou sem anexo (sem anexo também é informação:
      // mostra que a contabilidade mandou e-mail sem arquivo)
      try {
        const col = $app.findCollectionByNameOrId('rh_documentos')
        // reaproveita o registro existente (reprocessamento) em vez de duplicar
        const rec = existente || new Record(col)
        rec.set('title', String(subject || '(sem assunto)').slice(0, 300))
        rec.set('kind', info.kind)
        rec.set('competencia', info.competencia)
        rec.set('employee_names', info.employee)
        rec.set('gmail_message_id', msgId)
        rec.set('sender_email', senderEmail)
        rec.set('sender_name', senderName)
        rec.set('subject', String(subject || '').slice(0, 500))
        rec.set('email_date', emailDate)
        rec.set('status', anexos.length > 0 ? 'arquivado' : 'sem_anexo')

        // papel do documento: recibo (o funcionário assina), guia (paga) ou arquivo
        let nomesParaPapel = []
        try {
          for (let q = 0; q < anexos.length; q++) {
            nomesParaPapel.push(anexos[q].nome)
          }
          rec.set('document_role', classificarPapel(nomesParaPapel))
        } catch (ePapel) {
          console.log('[RH-DOC-PAPEL-ERR]', String(ePapel).slice(0, 120))
        }

        // ⭐ 18/12 — BLOQUEIO DE DUPLICATA DO MESMO MÊS
        // Se já existe documento ATIVO com a mesma chave (mesmo mês, mesmo
        // tipo, mesmos anexos), este e-mail é um REENVIO da contabilidade.
        // Fica ativo o e-mail MAIS NOVO — no caso das férias o reenvio de 18/11
        // tinha o salário de dezembro e o de 12/11 o de setembro.
        // O antigo sai da lista de impressão, mas NÃO é apagado: recibo é
        // documento assinado, e apagar impediria provar depois qual versão foi
        // entregue ao funcionário.
        try {
          const papelDoRec = classificarPapel(nomesParaPapel)
          const chave = chaveDedupe(info.competencia, info.kind, papelDoRec, nomesParaPapel)
          // id do registro que está sendo gravado (vazio na criação: rec.id só
          // existe depois do save)
          let meuId = ''
          try {
            if (existente && existente.id) meuId = String(existente.id)
          } catch (_) {
            meuId = ''
          }
          rec.set('dedupe_key', chave)
          rec.set('ativo', true)
          if (chave.length > 20) {
            const iguais = $app.findRecordsByFilter(
              'rh_documentos',
              'dedupe_key = {:k} && ativo = true',
              '-created',
              10,
              0,
              { k: chave },
            )
            // ⚠️ QUEM FICA ATIVO É O E-MAIL MAIS NOVO, NÃO O GRAVADO POR ÚLTIMO.
            // Na primeira versão eu comparava pela ordem de gravação e errei:
            // os dois e-mails de férias entraram no MESMO lote em 01/12 02:40,
            // e o antigo (12/11) foi gravado 13 segundos DEPOIS do novo (18/11).
            // Resultado: ficou ativo o cálculo velho, com salário de setembro.
            // `email_date` vem no formato do Gmail ("Wed, 18 Nov 2026 12:11:19
            // -0300"); vira AAAAMMDD para comparar como texto.
            const dataDeEmail = (bruta) => {
              const m2 = String(bruta || '').match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/)
              if (!m2) return ''
              const mm = {
                jan: '01',
                feb: '02',
                mar: '03',
                apr: '04',
                may: '05',
                jun: '06',
                jul: '07',
                aug: '08',
                sep: '09',
                oct: '10',
                nov: '11',
                dec: '12',
              }[m2[2].toLowerCase()]
              if (!mm) return ''
              const dia = m2[1].length < 2 ? '0' + m2[1] : m2[1]
              return m2[3] + mm + dia
            }
            const dataNova = dataDeEmail(emailDate)
            let perdeu = false
            for (let d = 0; d < iguais.length; d++) {
              if (meuId && iguais[d].id === meuId) continue
              const dataAntiga = dataDeEmail(iguais[d].getString('email_date'))
              // este e-mail é mais VELHO que o que já está gravado: quem sai de
              // cena é ele, e o outro continua ativo.
              if (dataNova && dataAntiga && dataNova < dataAntiga) {
                rec.set('ativo', false)
                rec.set('status', 'duplicado')
                rec.set(
                  'notes',
                  'Desativado: já existe documento ativo do mesmo mês, com anexos ' +
                    'iguais, de e-mail mais recente (' +
                    dataAntiga +
                    ' contra ' +
                    dataNova +
                    ').',
                )
                console.log(
                  '[RH-DOC-DUPLICATA-ANTIGA]',
                  JSON.stringify({ chave: chave.slice(0, 90), data: dataNova }),
                )
                perdeu = true
                break
              }
              iguais[d].set('ativo', false)
              iguais[d].set('status', 'duplicado')
              iguais[d].set(
                'notes',
                'Desativado: chegou outro e-mail da contabilidade com o mesmo mês, ' +
                  'mesmo tipo e mesmos anexos. Fica valendo o mais recente.',
              )
              $app.save(iguais[d])
              console.log(
                '[RH-DOC-DUPLICATA-BLOQUEADA]',
                JSON.stringify({
                  chave: chave.slice(0, 90),
                  desativado: iguais[d].id,
                  assuntoAntigo: String(iguais[d].getString('title') || '').slice(0, 60),
                }),
              )
            }
            if (perdeu) rec.set('dedupe_key', chave)
          }
        } catch (eDup) {
          console.log('[RH-DOC-DUPLICATA-ERR]', String(eDup).slice(0, 160))
        }

        if (anexos.length > 0) {
          const arquivos = []
          const nomes = []
          for (let a = 0; a < anexos.length; a++) {
            try {
              // usa o File que veio do download nativo quando existir
              if (anexos[a].file) {
                arquivos.push(anexos[a].file)
                // NOME ORIGINAL do anexo ("Guia FGTS 08.2026.pdf"). O arquivo no
                // storage fica com a URL como nome, então sem esta lista o nome
                // se perde e dois PDFs chegam iguais no WhatsApp (01/12).
                nomes.push(String(anexos[a].nome || 'documento.pdf'))
              }
            } catch (eFile) {
              console.log('[RH-DOC-FILE-ERR]', String(eFile).slice(0, 140))
            }
          }
          if (nomes.length > 0) rec.set('file_names', JSON.stringify(nomes))
          // `files` SUBSTITUI os arquivos antigos (sem o prefixo +), que é o que
          // se quer aqui: apaga o HTML inválido e põe o PDF de verdade.
          if (arquivos.length > 0) rec.set('files', arquivos)
        } else if (existente) {
          // não conseguiu baixar nada agora: limpa o que estava errado
          rec.set('files-', rec.getString('files'))
        }

        $app.save(rec)
        if (anexos.length > 0) arquivados++
        else semAnexo++

        console.log(
          '[RH-DOC-ARQUIVADO]',
          JSON.stringify({
            assunto: String(subject || '').slice(0, 70),
            tipo: info.kind,
            competencia: info.competencia,
            pdfs: anexos.length,
            de: senderEmail,
          }),
        )
      } catch (eSave) {
        console.log('[RH-DOC-SAVE-ERR]', String(eSave).slice(0, 180))
      }
    }

    console.log(
      '[RH-DOC-FINISH]',
      JSON.stringify({
        horarioBrasilia: bIso(),
        encontrados: encontrados,
        arquivados: arquivados,
        semAnexo: semAnexo,
      }),
    )
  } catch (eGeral) {
    console.log('[RH-DOC-ERR]', String(eGeral).slice(0, 200))
  }
})
