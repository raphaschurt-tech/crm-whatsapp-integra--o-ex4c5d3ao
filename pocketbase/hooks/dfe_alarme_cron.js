// pocketbase/hooks/dfe_alarme_cron.js
//
// ALARME DO DF-e.
//
// HISTÓRICO DAS REGRAS (todas do Raphael, e cada uma corrigiu a anterior):
//
//   22/12 — "quero que me avisa quando precisar de intervenção nas configurações".
//   24/12 — "erro que tem de aguardar e não precisa mexer no worker, não me
//            comunica; nem quando a máquina está desligada."
//           -> implementei CALANDO no 656 e em qualquer coisa transitória.
//           -> EFEITO COLATERAL QUE ELE SOFREU: ficou de 24/12 a 28/12 sem
//              capturar nota e não soube, porque o worker estava morto e
//              "worker parado" estava na lista do que não avisa.
//
//   28/12 — REGRA NOVA, e é a que vale:
//           "quero que me contate se der erro 2x se a primeira for uso
//            indevido; se for qualquer outro erro me avisa de primeira"
//
// TRADUZINDO A REGRA DE 28/12:
//   656/496 (uso indevido) -> CALA na 1ª, AVISA na 2ª.
//        Por quê a 1ª cala: 656 é espera de 1h, o worker volta sozinho.
//        Por quê a 2ª avisa: dois 656 seguidos significa que alguém está
//        consumindo o mesmo CNPJ na nossa frente (a contabilidade), e isso
//        NÃO se resolve esperando — cada tentativa zera o relógio da SEFAZ.
//   QUALQUER OUTRO ERRO -> AVISA DE PRIMEIRA.
//        Antes eu exigia 3 falhas seguidas e calava erro de rede. Agora não:
//        ele quer saber no primeiro.
//   WORKER PARADO -> AVISA (novo). É o caso que o deixou 4 dias sem captura.
//        Se dfe_enabled está ligado e o ponteiro não é tocado há 3x o
//        intervalo, quem tem que agir é ele.
//
// SEGREDO: as credenciais do Z-API continuam vindo de settings, nunca escritas
// aqui.
//
// ANTI-REPETIÇÃO: settings.dfe_alarme_assinatura guarda o estado já avisado.
// Só manda de novo quando o estado MUDA. Alarme que repete vira ruído e ele
// para de ler — foi o que ele reclamou em 24/12.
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

    // Configurações: precisa de dfe_enabled e do intervalo para medir "parado".
    let setRec = null
    let dfeEnabled = false
    let intervaloHoras = 4
    try {
      setRec = $app.findFirstRecordByFilter('settings', "id != ''")
      if (setRec) {
        dfeEnabled = setRec.getBool('dfe_enabled')
        intervaloHoras = Number(setRec.get('dfe_poll_interval_hours')) || 4
      }
    } catch (_) {}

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

    // 656/496 = consumo indevido. É ESPERA na primeira vez.
    const ehUsoIndevido = status === 'backoff_656' || cstat === '656' || cstat === '496'

    let categoria = ''
    let problema = ''
    let oQueFazer = ''
    let precisaAgir = true

    // ---------------------------------------------------------------- 1. 656
    // Cala na 1ª, avisa da 2ª em diante. `falhas` conta os erros seguidos e é
    // zerado pelo CRM em qualquer sucesso, então falhas>=2 é literalmente o
    // segundo 656 seguido.
    if (ehUsoIndevido) {
      if (falhas >= 2) {
        categoria = 'uso_indevido_repetido'
        problema =
          'uso indevido na SEFAZ ' +
          falhas +
          ' vezes seguidas (cStat ' +
          cstat +
          ') — não é espera normal'
        oQueFazer =
          'A SEFAZ bloqueia 1h por CNPJ e cada tentativa ZERA esse relógio. Dois 656 seguidos quer dizer que outro sistema consulta o mesmo CNPJ (a contabilidade) na nossa frente. Enquanto isso não se resolver, esperar não adianta. O CRM segue funcionando: as notas de fornecedor apenas não entram sozinhas.'
        // O bloqueio é por CNPJ: avisar sem exigir que ele "conserta" o worker.
        precisaAgir = false
      } else {
        // Primeiro 656: silêncio, como ele pediu.
        categoria = ''
      }
    }

    // ------------------------------------------------- 2. certificado e token
    // Estes são os que ele PRECISA resolver. Avisa de primeira.
    if (!categoria && (/certificado/.test(erro) || /\.pfx/.test(erro))) {
      categoria = 'certificado'
      problema = 'problema no certificado digital A1'
      oQueFazer =
        'Na VPS: /root/worker-dfe/certs/certificado.pfx precisa existir e a senha em /root/worker-dfe/config.json (CERT_PASSWORD) precisa abrir o arquivo. Se o .pfx venceu, é preciso instalar o novo. Não me mande a senha pelo chat.'
    } else if (!categoria && (/token/.test(erro) || /\b401\b/.test(erro) || /\b403\b/.test(erro))) {
      categoria = 'token'
      problema = 'token do CRM inválido, inativo ou revogado'
      oQueFazer =
        'O CRM recusou a autenticação do worker. Não gere token novo sozinho: isso derruba o worker em produção. É intervenção minha — me chame.'
    } else if (!categoria && modo === 'simulacao') {
      categoria = 'simulacao'
      problema = 'o worker está em MODO SIMULAÇÃO'
      oQueFazer =
        'Em simulação NENHUMA nota real entra. Conferir o certificado (.pfx + senha) em /root/worker-dfe e reiniciar o processo rpa-captura.'
    }

    // ------------------------------------------------------- 3. qualquer outro
    // Regra de 28/12: avisa de primeira. Antes exigia 3 falhas.
    if (!categoria && !ehUsoIndevido && erro && status === 'error') {
      categoria = 'erro'
      problema = 'o worker parou com erro: ' + (lastError || '').slice(0, 120)
      // Mensagem honesta: diz se é caso de esperar ou de agir.
      const pareceRede =
        /econn|etimedout|timeout|socket|enotfound|eai_again|network|fetch failed|servico em manutencao|servico indisponivel/.test(
          erro,
        )
      if (pareceRede) {
        oQueFazer =
          'Parece rede ou SEFAZ fora do ar. Na maioria das vezes o próximo ciclo resolve sozinho — se repetir no próximo aviso, aí é problema de verdade.'
        precisaAgir = false
      } else {
        oQueFazer =
          'Ver o erro acima. O worker roda no pm2 da VPS como rpa-captura — se ele estiver parado, eu reinicio pela fila de comandos.'
      }
    }

    // ------------------------------------------------------- 4. worker parado
    // NOVO em 28/12. É o caso que o deixou de 24/12 a 28/12 sem capturar.
    // Só vale quando a captura está LIGADA no CRM — desligada é escolha dele.
    if (!categoria && dfeEnabled && lastPoll) {
      let msParado = 0
      try {
        msParado = Date.now() - new Date(lastPoll).getTime()
      } catch (_) {
        msParado = 0
      }
      // 3x o intervalo: com 4h, avisa depois de 12h sem NINGUÉM tocar o ponteiro.
      const limiteMs = intervaloHoras * 3 * 3600 * 1000
      if (msParado > limiteMs) {
        const horasParado = Math.round((msParado / 3600000) * 10) / 10
        categoria = 'parado'
        problema = 'o worker de captura não consulta a SEFAZ há ' + horasParado + ' horas'
        oQueFazer =
          'A captura está LIGADA no CRM mas ninguém tocou o ponteiro. Isso quer dizer que o processo rpa-captura caiu ou está travado na VPS. Eu reinicio pela fila de comandos — me chame, ou aguarde o próximo ciclo meu.'
        precisaAgir = true
      }
    }

    // trilha de decisão (diagnóstico): mostra por que avisou ou ficou quieto
    console.log(
      '[DFE-ALARME-DECIDE]',
      JSON.stringify({
        status: status,
        cstat: cstat,
        falhas: falhas,
        modo: modo,
        usoIndevido: ehUsoIndevido,
        categoria: categoria,
        precisaAgir: precisaAgir,
      }),
    )

    // Sem categoria = silêncio. Também limpa a assinatura para avisar de novo
    // quando o estado mudar.
    if (!categoria) {
      try {
        if (setRec && String(setRec.getString('dfe_alarme_assinatura') || '')) {
          setRec.set('dfe_alarme_assinatura', '')
          $app.save(setRec)
          console.log('[DFE-ALARME-RESET] estado de espera, assinatura limpa')
        }
      } catch (_) {}
      return
    }

    const assinatura = categoria + '|' + status + '|' + cstat + '|' + erro.slice(0, 80)
    let jaAvisado = ''
    try {
      if (setRec) jaAvisado = String(setRec.getString('dfe_alarme_assinatura') || '')
    } catch (_) {}
    if (jaAvisado === assinatura) return // já avisou esse mesmo estado

    const msg =
      'ALARME DF-e — ' +
      problema +
      '.\n\n' +
      oQueFazer +
      '\n\nErro registrado: ' +
      (lastError || '(sem texto)').slice(0, 300) +
      '\nÚltima consulta: ' +
      (lastPoll || 'nunca') +
      '\nÚltimo sucesso: ' +
      (lastSuccess || 'nunca') +
      '\nPonteiro: NSU ' +
      ultNsu +
      ' de ' +
      maxNsu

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
