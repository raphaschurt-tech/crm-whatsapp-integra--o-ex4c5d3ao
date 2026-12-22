// pocketbase/hooks/dfe_alarme_cron.js
//
// ALARME DO DF-e — pedido do Raphael em 22/12/2026 (voz):
//   "se der problema no Sefaz, eu acho que tinha que dar um alarme, uma
//    mensagem dizendo que não tá funcionando, porque o Sefaz parou e eu tô
//    achando que tava funcionando."
//
// O QUE ACONTECEU (medido 22/12): o worker parou em 18/12 com cStat 656
// (Consumo Indevido) e NINGUÉM avisou. Ele achou que estava funcionando e a
// nota da DPA da semana passada não entrou. O ponteiro ficou parado em
// ult_nsu = max_nsu = 9450 desde 17/12 18:00.
//
// COMO FUNCIONA: roda de hora em hora, lê dfe_pointer_state e manda WhatsApp
// ao dono (5511947518805, o mesmo destino da escalada) quando:
//   - worker_status = backoff_656  (SEFAZ bloqueou o consumo)
//   - last_poll_at tem mais de 6 horas  (o worker parou de consultar)
//   - consecutive_failures >= 3
//
// ANTI-REPETIÇÃO: guarda em settings.dfe_alarme_assinatura o "estado" que já
// foi avisado. Só manda de novo quando o estado MUDA (ex.: 656 -> online).
// Sem isso, seria uma mensagem por hora — e alarme que repete vira ruído.
//
// REGRA DO JSVM: tudo inline, nada de função de topo.

cronAdd('dfe-alarme', '0 * * * *', () => {
  try {
    const DONO = '5511947518805'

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

    // horas desde a última consulta
    let horasParado = 0
    try {
      const t = new Date(lastPoll).getTime()
      if (isFinite(t) && t > 0) horasParado = Math.floor((Date.now() - t) / 3600000)
    } catch (_) {}

    // ---- decide se há problema
    let problema = ''
    let detalhe = ''
    if (status === 'backoff_656' || cstat === '656') {
      problema = 'SEFAZ bloqueou o consumo (cStat 656)'
      detalhe =
        'O worker tentou consultar e a SEFAZ recusou. Ele volta sozinho depois de 1 hora, mas enquanto isso NENHUMA nota nova entra. Se persistir, é preciso dar pm2 restart no worker (esperando 1h desde a última tentativa).'
    } else if (horasParado >= 6) {
      problema = 'o worker parou de consultar'
      detalhe =
        'A última consulta foi há ' +
        horasParado +
        ' horas. O normal é consultar a cada 30 segundos. Provavelmente a máquina da empresa está desligada ou o worker caiu.'
    } else if (falhas >= 3) {
      problema = 'falhas seguidas no worker'
      detalhe =
        'São ' +
        falhas +
        ' falhas seguidas. Último erro: ' +
        String(ptr.getString('last_error') || '').slice(0, 200)
    }

    if (!problema) {
      // voltou ao normal? limpa a assinatura para o próximo problema avisar de novo
      try {
        const s = $app.findFirstRecordByFilter('settings', "id != ''")
        if (s && String(s.getString('dfe_alarme_assinatura') || '')) {
          s.set('dfe_alarme_assinatura', '')
          $app.save(s)
          console.log('[DFE-ALARME-RESET] estado normal, assinatura limpa')
        }
      } catch (_) {}
      return
    }

    const assinatura = status + '|' + cstat + '|' + falhas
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
      detalhe +
      '\nÚltima consulta: ' +
      (lastPoll || 'nunca') +
      '\nÚltimo sucesso: ' +
      (lastSuccess || 'nunca') +
      '\nPonteiro: NSU ' +
      ultNsu +
      ' de ' +
      maxNsu +
      '\nNotas novas NÃO estão entrando.'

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
          JSON.stringify({ status: res.statusCode, assinatura: assinatura }),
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
