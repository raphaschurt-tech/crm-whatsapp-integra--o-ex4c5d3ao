// pocketbase/hooks/fiscal_manifestacao_painel.js
//
// PAINEL DE MANIFESTAÇÃO DO DESTINATÁRIO (pedido do Raphael, 24/12/2026:
// "deixar o sistema pronto para manifestar a nota do fornecedor").
//
// O problema que isto resolve: 41 notas entraram, nenhuma foi manifestada e
// ninguém sabia há quantos dias cada uma estava. A manifestação tem prazo
// contado da AUTORIZAÇÃO da nota (não da chegada da mercadoria):
//   - Ciência da Emissão (210210): 10 dias
//   - Confirmação (210200), Desconhecimento (210220), Não Realizada (210240): 90 dias
// Passados os 90 dias a SEFAZ recusa (rejeição 596) e a operação passa a ser
// considerada ocorrida — não há como contestar depois.
//
// REGRA DURA desta rota: só enfileira o que ainda está dentro do prazo. O worker
// não sabe a idade da nota; se ele mandar uma nota de 156 dias, volta erro 596
// e o comando fica em laço. A trava é aqui.
//
// LIMITE CONHECIDO (não escondo do usuário): o worker DF-e hoje implementa
// SOMENTE o evento 210200 (Confirmação da Operação) — ver
// worker-dfe/index.js, comando manifestar_nota, e dfeAdapter.manifestarConfirmacao,
// que tem tpEvento fixo '210200'. Os outros três eventos são bloqueados aqui com
// aviso explícito, até a Harmonia implementá-los. Enfileirar um evento que o
// worker ignora faria o painel mentir.
//
// JSVM: tudo inline dentro do callback, uma rota por arquivo.

routerAdd(
  'POST',
  '/backend/v1/fiscal/manifestacao/painel',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }

    // Data base do prazo: usa a autorização (dhRecbto) quando o XML tem; senão
    // a emissão. O CRM não guarda dhRecbto em campo próprio, então leio do XML.
    function dataAutorizacao(rec) {
      const xml = String(rec.getString('xml_payload') || '')
      const p = xml.indexOf('dhRecbto')
      if (p !== -1) {
        const trecho = xml.slice(p, p + 40)
        const m = trecho.match(/(\d{4}-\d{2}-\d{2})/)
        if (m) return { data: m[1], origem: 'autorizacao' }
      }
      const emi = String(rec.getString('issue_date') || '').slice(0, 10)
      if (emi) return { data: emi, origem: 'emissao' }
      return { data: '', origem: 'ausente' }
    }

    function diasDesde(data) {
      if (!data) return -1
      const alvo = new Date(data + 'T00:00:00Z')
      if (isNaN(alvo.getTime())) return -1
      const hoje = new Date()
      const h = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()))
      return Math.floor((h.getTime() - alvo.getTime()) / 86400000)
    }

    try {
      // filtro opcional: fornecedor, situação, dias
      const soPendentes = req.somente_pendentes === true
      const fornecedor = String(req.fornecedor || '').trim()

      let lista = []
      try {
        lista = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
      } catch (err) {
        return e.json(500, { ok: false, error: 'Falha ao ler as notas: ' + String(err) })
      }

      const notas = []
      const resumo = {
        total: 0,
        sem_manifestacao: 0,
        manifestadas: 0,
        vencendo_10: 0,
        vencendo_90: 0,
        fora_do_prazo: 0,
        valor_fora_do_prazo: 0,
        valor_total: 0,
      }

      for (let i = 0; i < lista.length; i++) {
        const r = lista[i]
        const nomeForn = String(r.getString('supplier_name') || '')
        if (fornecedor && nomeForn.toUpperCase().indexOf(fornecedor.toUpperCase()) === -1) continue

        const st = String(r.getString('manifestacao_status') || '')
        const jaManifestada = st === 'enviada'
        if (soPendentes && jaManifestada) continue

        const base = dataAutorizacao(r)
        const dias = diasDesde(base.data)
        const valor = Number(r.get('total_amount') || 0)

        // faixa de prazo
        let situacao = 'sem_data'
        if (dias >= 0) {
          if (dias > 90) situacao = 'fora_do_prazo'
          else if (dias >= 61) situacao = 'vencendo_90'
          else if (dias > 10) situacao = 'dentro_90'
          else situacao = 'dentro_10'
        }

        const podeManifestar = !jaManifestada && dias >= 0 && dias <= 90

        resumo.total++
        resumo.valor_total += valor
        if (jaManifestada) resumo.manifestadas++
        else resumo.sem_manifestacao++
        if (situacao === 'fora_do_prazo') {
          resumo.fora_do_prazo++
          resumo.valor_fora_do_prazo += valor
        }
        if (situacao === 'vencendo_90') resumo.vencendo_90++
        if (situacao === 'dentro_10' && !jaManifestada) resumo.vencendo_10++

        notas.push({
          id: r.id,
          nfe_number: r.getString('nfe_number'),
          series: r.getString('series'),
          supplier_name: nomeForn,
          supplier_cnpj: r.getString('supplier_cnpj'),
          issue_date: r.getString('issue_date'),
          data_base: base.data,
          data_base_origem: base.origem,
          dias: dias,
          situacao: situacao,
          valor: Number(valor.toFixed(2)),
          items_count: Number(r.get('items_count') || 0),
          status: r.getString('status'),
          manifestacao_status: st,
          manifestacao_evento: r.getString('manifestacao_evento'),
          manifestacao_em: r.getString('manifestacao_em'),
          manifestacao_protocolo: r.getString('manifestacao_protocolo'),
          manifestacao_detalhe: r.getString('manifestacao_detalhe'),
          tentativas: Number(r.get('manifestacao_tentativas') || 0),
          pode_manifestar: podeManifestar,
          motivo_bloqueio: jaManifestada
            ? 'Já manifestada'
            : dias < 0
              ? 'Sem data para calcular o prazo'
              : dias > 90
                ? 'Fora do prazo de 90 dias (SEFAZ recusa com 596)'
                : '',
        })
      }

      // devolve das mais urgentes para as mais novas
      notas.sort(function (a, b) {
        if (a.situacao === 'fora_do_prazo' && b.situacao !== 'fora_do_prazo') return -1
        if (b.situacao === 'fora_do_prazo' && a.situacao !== 'fora_do_prazo') return 1
        return b.dias - a.dias
      })

      resumo.valor_fora_do_prazo = Number(resumo.valor_fora_do_prazo.toFixed(2))
      resumo.valor_total = Number(resumo.valor_total.toFixed(2))

      return e.json(200, {
        ok: true,
        resumo: resumo,
        notas: notas,
        eventos: {
          210210: {
            nome: 'Ciência da Emissão',
            prazo_dias: 10,
            implementado: false,
            observacao:
              'Avisa a SEFAZ que a nota existe e libera o XML completo. Depende da Harmonia.',
          },
          210200: {
            nome: 'Confirmação da Operação',
            prazo_dias: 90,
            implementado: true,
            observacao: 'Confirma a operação. Impede o fornecedor de cancelar a nota.',
          },
          210220: {
            nome: 'Desconhecimento da Operação',
            prazo_dias: 90,
            implementado: false,
            observacao: 'Para nota que não foi pedida. Depende da Harmonia.',
          },
          210240: {
            nome: 'Operação não Realizada',
            prazo_dias: 90,
            implementado: false,
            observacao:
              'Para mercadoria recusada; exige justificativa de 15 a 255 caracteres. Depende da Harmonia.',
          },
        },
      })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)

// ---------------------------------------------------------------- ENFILEIRAR
routerAdd(
  'POST',
  '/backend/v1/fiscal/manifestacao/enfileirar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const nfeId = String(req.nfe_id || '').trim()
    const evento = String(req.evento || '210200').trim()
    const justificativa = String(req.justificativa || '').trim()

    if (!nfeId) return e.json(400, { ok: false, error: 'nfe_id obrigatório' })

    // só o 210200 está implementado no worker hoje
    if (evento !== '210200') {
      return e.json(422, {
        ok: false,
        error:
          'O worker DF-e ainda não implementa o evento ' +
          evento +
          '. Hoje só a Confirmação da Operação (210200) é enviada à SEFAZ. ' +
          'Pedir outro evento agora faria o painel registrar algo que não foi transmitido.',
        eventos_disponiveis: ['210200'],
      })
    }
    if (evento === '210240' && (justificativa.length < 15 || justificativa.length > 255)) {
      return e.json(400, {
        ok: false,
        error: 'A operação não realizada exige justificativa de 15 a 255 caracteres.',
      })
    }

    try {
      const nfe = $app.findRecordById('nfe_processed', nfeId)
      const accessKey = String(nfe.getString('access_key') || '').replace(/\D/g, '')
      if (accessKey.length !== 44) {
        return e.json(400, { ok: false, error: 'A nota não tem chave de acesso válida.' })
      }
      if (String(nfe.getString('manifestacao_status') || '') === 'enviada') {
        return e.json(409, { ok: false, error: 'Esta nota já foi manifestada.' })
      }

      // ---- TRAVA DE PRAZO: recalcula aqui, nunca confia na tela
      let dataBase = String(nfe.getString('issue_date') || '').slice(0, 10)
      const xml = String(nfe.getString('xml_payload') || '')
      const p = xml.indexOf('dhRecbto')
      if (p !== -1) {
        const m = xml.slice(p, p + 40).match(/(\d{4}-\d{2}-\d{2})/)
        if (m) dataBase = m[1]
      }
      if (!dataBase) {
        return e.json(400, {
          ok: false,
          error: 'Sem data de autorização nem de emissão: não há como provar o prazo.',
        })
      }
      const hoje = new Date()
      const h = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()))
      const dias = Math.floor(
        (h.getTime() - new Date(dataBase + 'T00:00:00Z').getTime()) / 86400000,
      )
      if (dias > 90) {
        return e.json(422, {
          ok: false,
          error:
            'Nota com ' +
            dias +
            ' dias desde a autorização (limite 90). A SEFAZ recusa com a rejeição 596 ' +
            'e a operação já é considerada ocorrida. Não vou mandar um comando que já sei que falha.',
          dias: dias,
          fora_do_prazo: true,
        })
      }

      // ---- TRAVA DE DUPLICIDADE: não enfileira duas vezes a mesma chave
      try {
        const pend = $app.findRecordsByFilter(
          'dfe_command_queue',
          'command = {:c} && status = {:s}',
          '-created',
          50,
          0,
          { c: 'manifestar_nota', s: 'pendente' },
        )
        for (let i = 0; i < pend.length; i++) {
          let pp = null
          try {
            pp = pend[i].get('params') || {}
          } catch (_) {}
          if (pp && String(pp.access_key || '') === accessKey) {
            return e.json(409, {
              ok: false,
              error: 'Já existe um comando pendente para esta nota. Aguarde o worker.',
              comando_id: pend[i].id,
            })
          }
        }
      } catch (_) {}

      const qCol = $app.findCollectionByNameOrId('dfe_command_queue')
      const cmd = new Record(qCol)
      cmd.set('command', 'manifestar_nota')
      cmd.set('params', { access_key: accessKey, nfe_id: nfeId })
      cmd.set('status', 'pendente')
      try {
        if (e.auth) cmd.set('created_by', e.auth.id)
      } catch (_) {}
      $app.save(cmd)

      nfe.set('manifestacao_status', 'pendente')
      nfe.set('manifestacao_evento', evento)
      nfe.set('manifestacao_tentativas', Number(nfe.get('manifestacao_tentativas') || 0) + 1)
      $app.save(nfe)

      console.log(
        '[MANIFESTAR-PAINEL]',
        JSON.stringify({
          nfe: nfe.getString('nfe_number'),
          evento: evento,
          dias: dias,
          cmd: cmd.id,
        }),
      )

      return e.json(200, {
        ok: true,
        comando_id: cmd.id,
        nfe_number: nfe.getString('nfe_number'),
        evento: evento,
        dias: dias,
        mensagem:
          'Comando enfileirado. O worker DF-e envia à SEFAZ na próxima consulta e o resultado volta para a nota.',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)
