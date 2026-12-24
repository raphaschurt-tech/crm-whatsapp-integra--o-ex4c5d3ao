// pocketbase/hooks/dfe_alarme_cron.js
//
// ALARME DO DF-e — pedido do Raphael (22/12) e REGRA NOVA dele (24/12, voz):
//   "quero que me avisa quando precisar de intervenção nas configurações;
//    erro que tem de aguardar e não precisa mexer no worker, não me comunica;
//    nem quando a máquina está desligada."
//
// TRADUZINDO A REGRA:
//   AVISA  -> só quando alguém tem que mexer em alguma coisa:
//             - certificado A1: arquivo não encontrado, senha errada, vencido
//             - token DFe: inválido, revogado ou não configurado (401/403)
//             - worker em modo SIMULAÇÃO (não está falando com a SEFAZ)
//             - erro repetido 3 vezes seguidas que não se resolve sozinho
//   CALA   -> cStat 656/496 (consumo indevido: é só esperar 1h, o worker volta sozinho)
//             máquina desligada / worker parado (não há o que consertar)
//             SEFAZ fora do ar / rede (aguardar também)
//
// ANTI-REPETIÇÃO: settings.dfe_alarme_assinatura guarda o estado já avisado.
// Só manda de novo quando o estado MUDA. Alarme que repete vira ruído.
//
// REGRA DO JSVM: tudo inline, nada de função de topo.

cronAdd('dfe-alarme', '0 * * * *', () => {
  try {
    const DONO = '5511947518805'
    const DRY = String($os.getenv('DFE_ALARME_DRY') || '') === '1'
    let ptr = null
    try {
      const l = $app.findRecordsByFilter('dfe_pointer_state', "id != ''", '-updated', 1, 0)
      ptr = l && l.length > 0 ? l[0] : null
    } catch (_) {}
    if (!ptr) {
      console.log('[DFE-ALARME] sem dfe_pointer_state')
      return
    }

    const status = String(ptr.getString('worker_status') || '').trim()
    const cstat = String(ptr.getString('cstat_last') || '').trim()
    const falhas = Number(ptr.get('consecutive_failures') || 0)
    const lastPoll = String(ptr.getString('last_poll_at') || '')
    const ultNsu = String(ptr.getString('ult_nsu') || '')
    const maxNsu = String(ptr.getString('max_nsu') || '')
    const lastSuccess = String(ptr.getString('last_success_at') || '')
    const lastError = String(ptr.getString('last_error') || '')
    const modo = String(ptr.getString('worker_mode') || '').trim()

    const erro = lastError.toLowerCase()

    // ---------------------------------------------------------------
    // 1) O QUE NÃO INTERESSA: esperar. Não avisa e limpa a assinatura.
    // ---------------------------------------------------------------
    // 656/496 = consumo indevido: o proprio worker aguarda 1h e volta.
    const ehEspera = status === 'backoff_656' || cstat === '656' || cstat === '496'
    // SEM ALARME DE "PAROU DE CONSULTAR": pedido dele em 24/12 (maquina desligada
    // nao e defeito e nao tem o que consertar).
    // ---------------------------------------------------------------
    // 2) O QUE EXIGE INTERVENÇÃO NA CONFIGURAÇÃO — avisa na hora
    // ---------------------------------------------------------------
    // Erro que se resolve sozinho: rede caiu, SEFAZ fora do ar, timeout, DNS.
    // Nesses casos NAO HA o que consertar na configuracao — so aguardar.
    const ehTransitorio =
      /econn|etimedout|timeout|socket|enotfound|eai_again|network|fetch failed|servico em manutencao|servico indisponivel|sefaZ|\b108\b|\b109\b/.test(
        erro,
      )

    let categoria = ''
    let problema = ''
    let oQueFazer = ''

    if (/certificado/.test(erro) || /\.pfx/.test(erro)) {
      categoria = 'certificado'
      problema = 'problema no certificado digital A1'
      oQueFazer =
        'Conferir se o arquivo C:\\rpa-worker-dfe\\certs\\certificado.pfx existe e se a senha em config.json (CERT_PASSWORD) esta certa. Depois: Ctrl+C e npm start de novo.'
    } else if (/token/.test(erro) || /\b401\b/.test(erro) || /\b403\b/.test(erro)) {
      categoria = 'token'
      problema = 'token do CRM invalido ou revogado'
      oQueFazer =
        'Gerar um token novo em Configuracoes > Captura Automatica DF-e (Gerar Token), colar em config.json (CRM_DFE_TOKEN) e reiniciar o worker.'
    } else if (modo === 'simulacao') {
      categoria = 'simulacao'
      problema = 'o worker esta em MODO SIMULACAO'
      oQueFazer =
        'Em simulacao NENHUMA nota real entra. Conferir o certificado (.pfx + senha) e reiniciar o worker.'
    } else if ((status === 'error' || cstat === 'FALHA') && falhas >= 3) {
      categoria = 'erro_repetido'
      problema = 'erro repetido ' + falhas + ' vezes seguidas e nao se resolve sozinho'
      oQueFazer =
        'Ver o erro abaixo e conferir config.json / certificado. Se o erro falar de rede ou de SEFAZ fora do ar, so aguardar.'
    }

    // Erro repetido só vale alarme se NAO for transitorio
    if (categoria === 'erro_repetido' && ehTransitorio) {
      categoria = ''
      problema = ''
      oQueFazer = ''
    }

    // trilha de decisão (diagnóstico): mostra por que avisou ou ficou quieto
    console.log(
      '[DFE-ALARME-DECIDE]',
      JSON.stringify({
        status: status,
        cstat: cstat,
        falhas: falhas,
        modo: modo,
        ehEspera: ehEspera,
        ehTransitorio: ehTransitorio,
        categoria: categoria,
        dry: DRY,
      }),
    )

    if (!categoria || ehEspera) {
      // voltou ao normal (ou é espera): limpa a assinatura para avisar de novo depois
      try {
        const s = $app.findFirstRecordByFilter('settings', "id != ''")
        if (s && String(s.getString('dfe_alarme_assinatura') || '')) {
          s.set('dfe_alarme_assinatura', '')
          $app.save(s)
          console.log('[DFE-ALARME-RESET] estado normal ou de espera, assinatura limpa')
        }
      } catch (_) {}
      return
    }

    const assinatura = categoria + '|' + status + '|' + cstat + '|' + erro.slice(0, 80)
    let jaAvisado = ''
    let setRec = null
    try {
      setRec = $app.findFirstRecordByFilter('settings', "id != ''")
      if (setRec) jaAvisado = String(setRec.getString('dfe_alarme_assinatura') || '')
    } catch (_) {}
    if (jaAvisado === assinatura) return // já avisou esse mesmo estado

    const msg =
      'ALARME DF-e — ' +
      problema +
      '.\n' +
      oQueFazer +
      '\n\nErro registrado: ' +
      (lastError || '(sem texto)').slice(0, 300) +
      '\nUltima consulta: ' +
      (lastPoll || 'nunca') +
      '\nUltimo sucesso: ' +
      (lastSuccess || 'nunca') +
      '\nPonteiro: NSU ' +
      ultNsu +
      ' de ' +
      maxNsu +
      '\n\nEnquanto isso as notas novas NAO estao entrando.'

    // ---- envia pelo Z-API (mesmas credenciais da escalada)
    let enviou = false
    try {
      const s = setRec || $app.findFirstRecordByFilter('settings', "id != ''")
      const inst = String(s.getString('zapi_instance_id') || '').trim()
      const tok = String(s.getString('zapi_token') || '').trim()
      const clTok = String(s.getString('zapi_client_token') || '').trim()
      if (inst && tok && clTok) {
        const url =
          'https://api.z-api.io/instances/' +
          encodeURIComponent(inst) +
          '/token/' +
          encodeURIComponent(tok) +
          '/send-text'
        const res = $http.send({
          url: url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Client-Token': clTok },
          body: JSON.stringify({ phone: DONO, message: msg }),
          timeout: 15,
        })
        enviou = res.statusCode >= 200 && res.statusCode < 300
        console.log(
          '[DFE-ALARME-ENVIADO]',
          JSON.stringify({ status: res.statusCode, categoria: categoria, assinatura: assinatura }),
        )
      } else {
        console.log('[DFE-ALARME-SEM-ZAPI]')
      }
    } catch (e) {
      console.log('[DFE-ALARME-ERR-ENVIO]', String(e).slice(0, 200))
    }

    if (enviou && setRec) {
      try {
        setRec.set('dfe_alarme_assinatura', assinatura)
        $app.save(setRec)
      } catch (_) {}
    }
  } catch (err) {
    console.log('[DFE-ALARME-FATAL]', String(err).slice(0, 200))
  }
})
