// pocketbase/hooks/almoxarifado_despertador.js
//
// O DESPERTADOR — pedido do Raphael em 22/12/2026 (voz):
//   "o agente tem que trabalhar automaticamente. Tem que trabalhar sozinho,
//    não preciso ficar dando comando pra ele fazer. Chegou alguma função pra
//    ele, ele vai lá e faz."
//
// O agente `almoxarifado` existe desde a migração 0240, mas NINGUÉM o chamava.
// Este arquivo é quem o chama: quando entra uma nota nova em `nfe_processed`,
// roda o agente nela uma vez, guarda a resposta e marca `almoxarifado_em`.
//
// POR QUE CRON E NÃO onRecordAfterCreateSuccess:
//   o hook de coleção roda DENTRO da transação da escrita; chamar um LLM ali
//   prende a requisição por 30s+ e pode falhar por timeout. O cron a cada
//   minuto pega as notas SEM `almoxarifado_em` e trabalha em lote pequeno.
//
// INTERRUPTOR: settings.almoxarifado_auto_ativo. Desligado, ele não roda.
//   (Ele pediu "funciona sozinho"; mas se um dia der problema, um clique
//    desliga — e não precisa mexer em código.)
//
// REGRA DO JSVM: tudo inline.

// A cada 10 MINUTOS, não a cada minuto — pedido dele em 22/12: "um minuto
// é muito tempo para ele ficar trabalhando... talvez 10 minutos". O agente é
// caro e lento; 1 nota por rodada a cada 10 min já dá 144 notas/dia.
cronAdd('almoxarifado-despertador', '*/10 * * * *', () => {
  try {
    // ---- interruptor
    let setRec = null
    try {
      setRec = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    if (!setRec) return
    if (!setRec.getBool('almoxarifado_auto_ativo')) return

    // ---- pega no máximo 1 nota por rodada: o agente é caro e lento
    let pendentes = []
    try {
      pendentes = $app.findRecordsByFilter(
        'nfe_processed',
        "almoxarifado_em = '' || almoxarifado_em = null",
        'created',
        1,
        0,
      )
    } catch (_) {
      return // campos ainda não migrados
    }
    if (!pendentes || pendentes.length === 0) return

    const nfe = pendentes[0]

    // ---- o que o agente precisa saber da nota
    let resumoItens = ''
    try {
      const raw = nfe.get('raw_items')
      let itens = raw
      if (typeof raw === 'string') {
        try {
          itens = JSON.parse(raw)
        } catch (_) {
          itens = []
        }
      }
      if (itens && itens.length) {
        const linhas = []
        for (let i = 0; i < itens.length && i < 60; i++) {
          const it = itens[i]
          linhas.push(
            String(it.cProd || '') +
              ' | ' +
              String(it.xProd || '').slice(0, 80) +
              ' | NCM ' +
              String(it.ncm || '') +
              ' | qtd ' +
              String(it.qCom || 0) +
              ' | custo ' +
              String(it.unit_cost || 0) +
              ' | tax ' +
              String(it.tax_code || ''),
          )
        }
        resumoItens = linhas.join('\n')
      }
    } catch (_) {}

    const mensagem =
      'Nota nova entrou para conferência.\n' +
      'Fornecedor: ' +
      (nfe.getString('supplier_name') || '') +
      '\n' +
      'CNPJ: ' +
      (nfe.getString('supplier_cnpj') || '') +
      '\n' +
      'Nota: ' +
      (nfe.getString('nfe_number') || '') +
      ' série ' +
      (nfe.getString('series') || '') +
      '\n' +
      'Emissão: ' +
      String(nfe.get('issue_date') || '').slice(0, 10) +
      '\n' +
      'Total: R$ ' +
      String(nfe.get('total_amount') || '') +
      '\n' +
      'Itens (' +
      String(nfe.get('items_count') || '') +
      '):\n' +
      resumoItens +
      '\n\n' +
      'Confira o NCM, o código tributário e diga o que gravou nos produtos. ' +
      'Se faltar dado, diga o que falta — não invente.'

    let resposta = ''
    let erro = ''
    try {
      const r = $ai.agent('almoxarifado').chat({
        user_id: 'almoxarifado-auto',
        message: mensagem,
      })
      resposta = String((r && r.content) || '').slice(0, 3500)
      console.log(
        '[ALMOX-DESPERTADOR-OK]',
        JSON.stringify({
          nfe: nfe.id,
          fornecedor: nfe.getString('supplier_name'),
          tamanhoResposta: resposta.length,
        }),
      )
    } catch (err) {
      erro = String((err && err.message) || err).slice(0, 300)
      console.log('[ALMOX-DESPERTADOR-ERR]', JSON.stringify({ nfe: nfe.id, erro: erro }))
    }

    // ---- marca a passagem (sempre: senão repete pra sempre a mesma nota)
    try {
      nfe.set('almoxarifado_em', new Date().toISOString())
      nfe.set('almoxarifado_status', erro ? 'erro' : 'processada')
      nfe.set('almoxarifado_resposta', erro ? 'ERRO: ' + erro : resposta)
      $app.save(nfe)
    } catch (saveErr) {
      console.log('[ALMOX-DESPERTADOR-SAVE-ERR]', String(saveErr).slice(0, 200))
    }
  } catch (fatal) {
    console.log('[ALMOX-DESPERTADOR-FATAL]', String(fatal).slice(0, 200))
  }
})
