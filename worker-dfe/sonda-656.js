/**
 * SONDA 656 — captura o ultNSU que a SEFAZ devolve na rejeicao 656
 *
 * NT 2014.002 v1.14 (producao desde 24/03/2022): "o numero da ultima consulta
 * realizada para o CNPJ informado na requisicao passou a ser retornado no XML da
 * rejeicao 656". A biblioteca NFeWizard transforma essa rejeicao num Error de
 * texto e perde o numero. Esta sonda:
 *
 *   1. usa o MESMO dfeAdapter e o MESMO certificado A1 da producao;
 *   2. instala DUAS redes de captura (axios e https.request) antes de consultar;
 *   3. faz UMA UNICA consulta e para.
 *
 * NAO grava ponteiro. NAO escreve no CRM. NAO altera arquivo nenhum do worker.
 * O unico arquivo que cria e sonda-656-resposta.xml, ao lado do script.
 *
 * USO (dentro da pasta do worker, no Windows ou no Linux):
 *     node sonda-656.js
 */

const fs = require('fs')
const path = require('path')

const CWD = process.cwd()
const T0 = Date.now()
const capturas = [] // { origem, corpo }

// Nunca deixar uma rejeicao solta derrubar a sonda antes de mostrar o resultado.
// Silencioso: se ja capturamos a resposta, o erro da lib e esperado e nao interessa.
process.on('unhandledRejection', () => {})
process.on('uncaughtException', () => {})

function linha() {
  console.log('')
}

function lerConfig() {
  for (const p of [path.join(CWD, 'config.json'), path.join(__dirname, 'config.json')]) {
    if (fs.existsSync(p)) return { path: p, cfg: JSON.parse(fs.readFileSync(p, 'utf8')) }
  }
  return null
}

function resolver(caminho) {
  if (!caminho) return null
  if (path.isAbsolute(caminho)) return caminho
  const a = path.resolve(CWD, caminho)
  return fs.existsSync(a) ? a : path.resolve(__dirname, caminho)
}

/**
 * Le o PFX e mostra titular, CNPJ e validade.
 * Serve para provar que o certificado NOVO esta realmente no lugar.
 */
function inspecionarCertificado(pfxPath, senha) {
  let forge = null
  try {
    forge = require('node-forge')
  } catch (_) {
    return { ok: false, motivo: 'node-forge nao instalado (nao consigo ler o PFX)' }
  }

  try {
    const pfxDer = fs.readFileSync(pfxPath).toString('binary')
    const pfxAsn1 = forge.asn1.fromDer(pfxDer)
    const p12 = forge.pkcs12.pkcs12FromAsn1(pfxAsn1, senha)

    const bags = p12.getBags({ bagType: forge.pki.oids.certBag })
    const lista = (bags[forge.pki.oids.certBag] || []).map((b) => b.cert)
    if (!lista.length) return { ok: false, motivo: 'nenhum certificado dentro do PFX' }

    // O certificado do titular e o que tem CNPJ no CN (o da cadeia nao tem)
    let escolhido = null
    for (const c of lista) {
      const atributos = c.subject.attributes || []
      const cnA = atributos.find((x) => x.shortName === 'commonName' || x.name === 'commonName')
      if (cnA && /\d{14}/.test(String(cnA.value))) {
        escolhido = c
        break
      }
    }
    if (!escolhido) {
      escolhido = lista.reduce((a, b) =>
        new Date(b.validity.notAfter) > new Date(a.validity.notAfter) ? b : a,
      )
    }

    const atributos = escolhido.subject.attributes || []
    const pegar = (nome) => {
      const a = atributos.find((x) => x.shortName === nome || x.name === nome)
      return a ? a.value : ''
    }

    // CNPJ costuma vir no CN como "RAZAO SOCIAL:00000000000000"
    const cn = pegar('commonName') || ''
    const mCnpj = String(cn).match(/(\d{14})/)
    const cnpjCert = mCnpj ? mCnpj[1] : ''

    const naoDepois = new Date(escolhido.validity.notAfter)
    const naoAntes = new Date(escolhido.validity.notBefore)
    const dias = Math.floor((naoDepois.getTime() - Date.now()) / 86400000)

    return {
      ok: true,
      titular: cn,
      cnpj: cnpjCert,
      validoDe: naoAntes.toLocaleDateString('pt-BR'),
      validoAte: naoDepois.toLocaleDateString('pt-BR'),
      dias,
      total: lista.length,
    }
  } catch (e) {
    return { ok: false, motivo: 'falha ao ler PFX: ' + (e.message || e) }
  }
}

function imprimirCertificado(pfxPath, senha, cnpjConfig) {
  const r = inspecionarCertificado(pfxPath, senha)
  console.log('--- CERTIFICADO ---')
  if (!r.ok) {
    console.log(' nao foi possivel ler: ' + r.motivo)
    console.log(' (a consulta continua; isso nao impede a sonda)')
    linha()
    return
  }
  console.log(' titular   : ' + r.titular)
  console.log(' CNPJ      : ' + (r.cnpj || '(nao encontrado no certificado)'))
  console.log(' valido de : ' + r.validoDe)
  console.log(' valido ate: ' + r.validoAte + '  (' + r.dias + ' dias)')

  const bate = r.cnpj && r.cnpj === cnpjConfig
  console.log(
    ' confere   : ' +
      (bate ? 'SIM — e o certificado desta empresa' : 'ATENCAO — CNPJ diferente do config.json'),
  )
  if (r.dias < 30) console.log(' aviso     : certificado vence em menos de 30 dias')
  if (r.dias <= 0) console.log(' ERRO      : certificado VENCIDO')
  linha()
  return r
}

function guardar(origem, corpo) {
  if (!corpo) return
  const texto = Buffer.isBuffer(corpo) ? corpo.toString('utf8') : String(corpo)
  if (texto.length < 40) return
  capturas.push({ origem, corpo: texto })
}

/* ------------------------------------------------------------------ *
 * REDE 1 — axios
 * ------------------------------------------------------------------ */
function instalarRedeAxios() {
  let axios = null
  try {
    axios = require('axios')
  } catch (_) {
    console.log('[SONDA] axios nao encontrado — rede 1 desativada')
    return false
  }

  const originalRequest = typeof axios.request === 'function' ? axios.request.bind(axios) : null

  if (originalRequest) {
    axios.request = async function (cfg) {
      try {
        const resp = await originalRequest(cfg)
        guardar('axios-ok', resp && resp.data)
        return resp
      } catch (erro) {
        if (erro && erro.response) guardar('axios-erro', erro.response.data)
        throw erro
      }
    }
  }

  const originalCreate = typeof axios.create === 'function' ? axios.create.bind(axios) : null

  if (originalCreate) {
    axios.create = function (cfg) {
      const inst = originalCreate(cfg || {})
      try {
        if (typeof inst.request === 'function') {
          const reqInst = inst.request.bind(inst)
          inst.request = async function (c) {
            try {
              const resp = await reqInst(c)
              guardar('axios-inst-ok', resp && resp.data)
              return resp
            } catch (erro) {
              if (erro && erro.response) guardar('axios-inst-erro', erro.response.data)
              throw erro
            }
          }
        }
        if (inst.interceptors && inst.interceptors.response) {
          inst.interceptors.response.use(
            (resp) => {
              guardar('axios-int', resp && resp.data)
              return resp
            },
            (erro) => {
              if (erro && erro.response) guardar('axios-int', erro.response.data)
              return Promise.reject(erro)
            },
          )
        }
      } catch (_) {}
      return inst
    }
  }

  console.log('[SONDA] rede 1 (axios) instalada')
  return true
}

/* ------------------------------------------------------------------ *
 * REDE 2 — https.request: guarda o corpo de toda resposta HTTPS.
 * ------------------------------------------------------------------ */
function instalarRedeHttps() {
  const https = require('https')
  const originalRequest = https.request

  https.request = function (...args) {
    const req = originalRequest.apply(this, args)
    try {
      req.on('response', (res) => {
        let corpo = ''
        res.setEncoding('utf8')
        res.on('data', (c) => {
          corpo += c
        })
        res.on('end', () => guardar('https', corpo))
      })
    } catch (_) {}
    return req
  }

  console.log('[SONDA] rede 2 (https.request) instalada')
}

function extrair(xml, tag) {
  const blocoRet = String(xml).match(/<retDistDFeInt[\s\S]*?<\/retDistDFeInt>/)
  if (blocoRet) {
    const m = blocoRet[0].match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>'))
    if (m) return m[1].trim()
  }
  const m = String(xml).match(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>'))
  return m ? m[1].trim() : null
}

function corpoUtil() {
  const comCStat = capturas.filter((c) => c.corpo.includes('cStat'))
  if (comCStat.length) {
    return comCStat.reduce((a, b) => (b.corpo.length > a.corpo.length ? b : a))
  }
  if (capturas.length) {
    return capturas.reduce((a, b) => (b.corpo.length > a.corpo.length ? b : a))
  }
  return null
}

/**
 * Ultimo recurso: a biblioteca pode gravar o retorno em disco.
 * Procura arquivos criados depois do inicio da sonda.
 */
function procurarEmDisco() {
  const pastas = [
    path.join(CWD, 'tmp', 'DistribuicaoDFe'),
    path.join(CWD, 'tmp'),
    path.join(CWD, 'XML'),
  ]
  const achados = []
  for (const pasta of pastas) {
    if (!fs.existsSync(pasta)) continue
    let itens = []
    try {
      itens = fs.readdirSync(pasta)
    } catch (_) {
      continue
    }
    for (const nome of itens) {
      const p = path.join(pasta, nome)
      try {
        const st = fs.statSync(p)
        if (!st.isFile()) continue
        if (st.mtimeMs >= T0 - 5000) {
          const txt = fs.readFileSync(p, 'utf8')
          if (txt.includes('cStat')) achados.push({ origem: 'disco:' + nome, corpo: txt })
        }
      } catch (_) {}
    }
  }
  return achados
}

async function main() {
  linha()
  console.log('======================================================')
  console.log(' SONDA 656 — UMA consulta, sem repeticao')
  console.log('======================================================')

  const cfgInfo = lerConfig()
  if (!cfgInfo) {
    console.error(' ERRO: config.json nao encontrado nesta pasta.')
    console.error(' Rode de dentro de C:\\worker-dfe')
    process.exit(1)
  }
  const cfg = cfgInfo.cfg

  // TRAVA 1 — nao consultar dentro da janela de bloqueio
  const statePath = path.join(CWD, 'state.json')
  if (fs.existsSync(statePath)) {
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      const until = st.backoff && (st.backoff.until_timestamp_ms || st.backoff.until)
      if (until) {
        const ms = typeof until === 'number' ? until : new Date(until).getTime()
        if (ms > Date.now()) {
          const resta = Math.ceil((ms - Date.now()) / 60000)
          console.log('======================================================')
          console.log(' PARADO: a janela de 1h da SEFAZ ainda nao abriu.')
          console.log(
            ' Faltam ' + resta + ' min (ate ' + new Date(ms).toLocaleTimeString('pt-BR') + ').',
          )
          console.log(' Consultar agora ZERA o relogio e piora.')
          console.log('======================================================')
          process.exit(3)
        }
      }
    } catch (_) {}
  }
  const cnpj = String(cfg.COMPANY_CNPJ || '').replace(/\D/g, '')
  const pfx = resolver(cfg.CERT_PFX_PATH || './certs/certificado.pfx')

  console.log(' config   : ' + cfgInfo.path)
  console.log(' CNPJ     : ' + cnpj)
  console.log(' ambiente : ' + (cfg.SEFAZ_AMBIENTE || '1') + ' | UF: ' + (cfg.SEFAZ_UF || '35'))
  console.log(' cert     : ' + pfx)
  console.log(' cert ok  : ' + (pfx && fs.existsSync(pfx) ? 'SIM' : 'NAO — ABORTANDO'))
  linha()

  if (!pfx || !fs.existsSync(pfx)) {
    console.error(' ERRO: certificado nao encontrado. Abortando SEM consultar a SEFAZ.')
    process.exit(1)
  }

  imprimirCertificado(pfx, cfg.CERT_PASSWORD || '', cnpj)

  let ultNsu = process.argv[2] || null
  if (!ultNsu) {
    let lido = false
    const statePath2 = path.join(CWD, 'state.json')
    if (fs.existsSync(statePath2)) {
      try {
        const st = JSON.parse(fs.readFileSync(statePath2, 'utf8'))
        ultNsu = (st.pointer && st.pointer.ult_nsu) || st.ult_nsu
        if (ultNsu) {
          console.log(' ultNSU do state.json : ' + ultNsu)
          lido = true
        }
      } catch (_) {}
    }
    if (!lido) {
      ultNsu = '2'
      console.log(' (state.json ausente ou ilegivel — usando 2)')
    }
  }

  instalarRedeAxios()
  instalarRedeHttps()
  linha()

  const DfeAdapter = require(path.join(CWD, 'dfeAdapter.js'))
  const adapter = new DfeAdapter({
    cnpj,
    uf: cfg.SEFAZ_UF || 35,
    ambiente: cfg.SEFAZ_AMBIENTE || 1,
    certPfxPath: cfg.CERT_PFX_PATH || './certs/certificado.pfx',
    certPassword: cfg.CERT_PASSWORD || '',
  })

  console.log('[SONDA] carregando ambiente NFeWizard...')
  const ok = await adapter.initWizard()
  const modo = adapter.getMode()
  console.log('[SONDA] modo: ' + modo.mode + (modo.reason ? ' | ' + modo.reason : ''))
  linha()

  if (modo.mode !== 'real') {
    console.error(' ERRO: nao entrou em modo real. NAO vou consultar a SEFAZ.')
    console.error(' Motivo: ' + modo.reason)
    process.exit(1)
  }

  const nsuEnviado = String(ultNsu).padStart(15, '0')
  console.log('[SONDA] CONSULTANDO SEFAZ — uma vez — ultNSU = ' + nsuEnviado)
  linha()

  // USAR O PROPRIO ADAPTADOR: desde 02/12 ele le o XML da rejeicao e devolve
  // nsuSefaz. Antes a sonda chamava a lib direto e so via o texto do erro.
  const t0 = Date.now()
  let resultado = null
  let erroSonda = null
  try {
    resultado = await adapter.consultarPorUltNsu(nsuEnviado)
  } catch (e) {
    erroSonda = e
  }
  const ms = Date.now() - t0

  console.log('[SONDA] consulta terminou em ' + ms + ' ms')
  if (erroSonda) {
    console.log('[SONDA] erro: ' + String(erroSonda.message).slice(0, 250))
  }
  linha()

  await new Promise((r) => setTimeout(r, 1200))

  let escolhida = corpoUtil()
  if (!escolhida) {
    const disco = procurarEmDisco()
    if (disco.length) escolhida = disco.reduce((a, b) => (b.corpo.length > a.corpo.length ? b : a))
  }

  console.log('[SONDA] capturas: ' + capturas.length + ' (axios/https)')
  if (resultado) {
    const qtdDocs = Array.isArray(resultado.docs) ? resultado.docs.length : 0
    console.log(
      '[SONDA] adaptador devolveu: cStat=' +
        resultado.cStat +
        ' ultNSU=' +
        resultado.ultNSU +
        ' maxNSU=' +
        resultado.maxNSU +
        ' nsuSefaz=' +
        (resultado.nsuSefaz || '(vazio)'),
    )
    console.log('[SONDA] DOCUMENTOS LIDOS: ' + qtdDocs)
    // Prova por tipo: e isto que diz se a leitura local funcionou
    if (qtdDocs > 0) {
      for (const d of resultado.docs.slice(0, 12)) {
        console.log(
          '   - NSU ' +
            (d.nsu || '?') +
            ' | ' +
            (d.isFullNfe ? 'NFE COMPLETA' : d.isSummary ? 'resumo' : d.isEvent ? 'evento' : '?') +
            ' | ' +
            (d.accessKey || '').slice(0, 24) +
            ' | ' +
            String(d.emitterName || '').slice(0, 26) +
            ' | R$ ' +
            (d.totalAmount || 0),
        )
      }
    }
  }
  linha()

  if (!escolhida) {
    console.log('------------------------------------------------------')
    console.log(' NAO consegui capturar a resposta.')
    console.log(' Nada foi repetido. A janela da SEFAZ nao foi consumida de novo.')
    if (erroSonda) console.log(' Erro: ' + erroSonda.message)
    console.log('------------------------------------------------------')
    process.exit(2)
  }

  const corpo = escolhida.corpo
  const outPath = path.join(CWD, 'sonda-656-resposta.xml')
  try {
    fs.writeFileSync(outPath, corpo, 'utf8')
  } catch (_) {}

  const cStat = extrair(corpo, 'cStat')
  const xMotivo = extrair(corpo, 'xMotivo')
  const retUlt = extrair(corpo, 'ultNSU')
  const retMax = extrair(corpo, 'maxNSU')

  console.log('------------------------------------------------------')
  console.log(' RESULTADO (fonte: ' + escolhida.origem + ')')
  console.log('------------------------------------------------------')
  console.log(' cStat   : ' + (cStat || '(nao encontrado)'))
  console.log(' xMotivo : ' + (xMotivo || '(nao encontrado)'))
  console.log(' ultNSU  : ' + (retUlt || '(nao encontrado)'))
  console.log(' maxNSU  : ' + (retMax || '(nao encontrado)'))
  console.log(' bytes   : ' + corpo.length + ' | salvo em ' + outPath)
  linha()

  const todos = corpo.match(/<ultNSU>[^<]*<\/ultNSU>/g)
  if (todos && todos.length) console.log(' <ultNSU> no XML: ' + todos.join('  '))
  const todosMax = corpo.match(/<maxNSU>[^<]*<\/maxNSU>/g)
  if (todosMax && todosMax.length) console.log(' <maxNSU> no XML: ' + todosMax.join('  '))
  linha()

  if (cStat === '656' && retUlt && String(retUlt).padStart(15, '0') !== nsuEnviado) {
    console.log(' *** O QUE PROCURAVAMOS ***')
    console.log(' A SEFAZ devolveu o ponteiro do CNPJ: ' + retUlt)
    console.log(' Enviamos: ' + nsuEnviado + ' — ou seja, o outro programa esta em ' + retUlt)
    console.log(' *** FIM. Nao consulte de novo. ***')
  } else if (cStat === '656') {
    console.log(' Rejeicao 656 SEM ultNSU diferente do nosso.')
    console.log(' A SEFAZ nao entregou o numero desta vez (ou a lib descartou o XML).')
  } else if (cStat === '137') {
    console.log(' 137 = nenhum documento novo. Voce esta em dia com a SEFAZ.')
  } else if (cStat === '138') {
    console.log(' 138 = ha documento para baixar. A janela esta ABERTA.')
  }

  linha()
  console.log('------------------------------------------------------')
  console.log(' XML COMPLETO (copie daqui ate o FIM e me mande):')
  console.log('------------------------------------------------------')
  console.log(corpo)
  console.log('------------------------------------------------------')
  console.log(' FIM — nenhuma outra consulta foi feita.')
  linha()
}

main().catch((e) => {
  console.error(' ERRO FATAL: ' + (e && e.message))
  process.exit(1)
})
