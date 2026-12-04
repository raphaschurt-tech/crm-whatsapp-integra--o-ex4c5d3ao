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
  function classificar(assunto) {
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
        include_payload: true,
        verbose: true,
      })
    } catch (eF) {
      console.log('[RH-DOC-FETCH-ERR]', String(eF).slice(0, 160))
      return
    }

    let mensagens = []
    const raw = (res && res.data) || {}
    if (Array.isArray(raw)) mensagens = raw
    else if (Array.isArray(raw.messages)) mensagens = raw.messages
    else if (Array.isArray(raw.emails)) mensagens = raw.emails
    else if (raw.data && Array.isArray(raw.data.messages)) mensagens = raw.data.messages

    encontrados = mensagens.length

    for (let i = 0; i < mensagens.length; i++) {
      const msg = mensagens[i]
      // O ID real vem em `messageId` (medido no diagnóstico de 30/11, não chutado)
      const msgId =
        msg.messageId || msg.id || msg.message_id || (msg.payload && msg.payload.messageId) || ''
      if (!msgId) continue

      // já arquivado? o índice único também protege, mas aqui evita trabalho.
      // REPROCESSAMENTO: qualquer registro existente é refeito, porque os
      // arquivos gravados até 01/12 estão INVÁLIDOS (HTML de login do Google com
      // nome .pdf, por causa do link errado). Os bytes ficam no `files`, então a
      // única forma de consertar é baixar de novo.
      let existente = null
      try {
        existente = $app.findFirstRecordByFilter('rh_documentos', 'gmail_message_id = {:m}', {
          m: msgId,
        })
      } catch (_) {
        existente = null
      }

      // cabeçalhos
      let senderEmail = ''
      let senderName = ''
      let subject = ''
      let emailDate = ''
      if (msg.payload && Array.isArray(msg.payload.headers)) {
        for (let h = 0; h < msg.payload.headers.length; h++) {
          const nome = (msg.payload.headers[h].name || '').toLowerCase()
          const val = msg.payload.headers[h].value || ''
          if (nome === 'from') {
            const mm = val.match(/<([^>]+)>/)
            senderEmail = mm ? mm[1].toLowerCase().trim() : val.toLowerCase().trim()
            senderName = val
              .replace(/<[^>]+>/, '')
              .replace(/["']/g, '')
              .trim()
          } else if (nome === 'subject') subject = val
          else if (nome === 'date') emailDate = val
        }
      } else {
        senderEmail = String(msg.sender || msg.from || '').toLowerCase()
        senderName = String(msg.sender_name || '')
        subject = String(msg.subject || '')
        emailDate = String(msg.date || '')
      }

      // acha os PDFs
      // ⚠️ MEDIDO: o conector devolve os anexos em `attachmentList` na RAIZ da
      // mensagem — com as chaves `filename`, `mimeType` e `attachmentId`. Ele NÃO
      // preenche body.data nesses casos. Ler só o `payload.parts` (como eu fiz na
      // primeira versão) devolvia zero PDF em 25 de 25 e-mails: o arquivo era
      // localizado no Gmail mas nunca baixado.
      const anexos = []

      // 1) caminho principal: attachmentList
      try {
        const lista = msg.attachmentList || msg.attachments || []
        for (let a = 0; a < lista.length; a++) {
          const item = lista[a] || {}
          const nome = String(item.filename || item.fileName || item.file_name || '')
          const mime = String(item.mimeType || item.mime_type || '').toLowerCase()
          const ehPdf = nome.toLowerCase().endsWith('.pdf') || mime.indexOf('pdf') !== -1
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
              // Por isso a primeira versão salvava 0 PDF com "sucesso": o arquivo
              // existia no Gmail e a resposta vinha com link, não com conteúdo.
              const jaTem = anexos.some((x) => x.nome === (nome || 'documento.pdf'))
              if (!jaTem) {
                const dados = att.data || {}
                const objFile = dados.file || {}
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
                  // com cabeçalho "%PDF-" e conteúdo ilegível — os 67 arquivos
                  // abriam, mas sem texto nenhum. `$filesystem.fileFromURL` baixa
                  // dentro do Go: o binário nunca passa pelo JavaScript.
                  // Provado: 107.891 bytes, texto legível no leitor de PDF.
                  try {
                    const arquivoBin = $filesystem.fileFromURL(urlBaixar, 60)
                    if (arquivoBin && arquivoBin.size > 1000) {
                      // NOME: o `fileFromURL` batiza o arquivo com a URL inteira
                      // (o nome salvo virou "6_x_amz_content_sha256_...").
                      // Aqui o arquivo é reembrulhado com o nome ORIGINAL do
                      // anexo, que é o que ele vê e entende.
                      let arquivoComNome = arquivoBin
                      try {
                        const bytesBin = arquivoBin.read()
                        if (bytesBin && bytesBin.length > 1000) {
                          arquivoComNome = $filesystem.fileFromBytes(
                            bytesBin,
                            nome || 'documento.pdf',
                          )
                        }
                      } catch (eNome) {
                        console.log('[RH-DOC-NOME-ERR]', String(eNome).slice(0, 120))
                      }
                      anexos.push({ file: arquivoComNome, nome: nome || 'documento.pdf' })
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
      } catch (eList) {
        console.log('[RH-DOC-LIST-ERR]', String(eList).slice(0, 140))
      }
      function procurar(parts) {
        if (!Array.isArray(parts)) return
        for (let p = 0; p < parts.length; p++) {
          const part = parts[p]
          if (!part || typeof part !== 'object') continue
          if (Array.isArray(part.parts)) procurar(part.parts)
          const nome = String(part.filename || part.file_name || '')
          const mime = String(part.mimeType || part.mime_type || '').toLowerCase()
          const ehPdf = nome.toLowerCase().endsWith('.pdf') || mime.indexOf('pdf') !== -1
          if (!ehPdf) continue
          const body = part.body || {}
          if (body.data && typeof body.data === 'string') {
            const bytes = b64ToBytes(body.data)
            if (bytes && bytes.length > 0)
              anexos.push({ bytes: bytes, nome: nome || 'documento.pdf' })
          } else if (body.attachmentId || part.attachment_id || part.attachmentId) {
            const attId = body.attachmentId || part.attachment_id || part.attachmentId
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
                  if (bytes && bytes.length > 0)
                    anexos.push({ bytes: bytes, nome: nome || 'documento.pdf' })
                }
              }
            } catch (eA) {
              console.log('[RH-DOC-ATT-ERR]', String(eA).slice(0, 140))
            }
          }
        }
      }

      if (msg.payload) procurar(msg.payload.parts)

      // PAPEL DO DOCUMENTO (04/12) — a classificação recibo/guia/arquivo era
      // feita SÓ pela migração 0202, uma vez. E-mail que chega DEPOIS entra
      // sem papel nenhum, e a tela de RH mostra só `document_role=´recibo´`.
      // Resultado: a folha de pagamento de 11/2026 chegou em 04/12 e ficou
      // invisível para ele, mesmo estando arquivada com os PDFs certos.
      // Aqui a MESMA regra da 0202 roda em todo e-mail novo.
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
            n.indexOf('folha_de_adiantamento') !== -1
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

      const info = classificar(subject)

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
        try {
          const nomesParaPapel = []
          for (let q = 0; q < anexos.length; q++) {
            nomesParaPapel.push(anexos[q].nome)
          }
          rec.set('document_role', classificarPapel(nomesParaPapel))
        } catch (ePapel) {
          console.log('[RH-DOC-PAPEL-ERR]', String(ePapel).slice(0, 120))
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
            assunto: String(subject || '').slice(0, 80),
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
