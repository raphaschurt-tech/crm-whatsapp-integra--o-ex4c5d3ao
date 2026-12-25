// worker-dfe/fiscalModule.js
//
// [CORRECAO 25/12/2026 - assinatura XMLDSig]
// A versao anterior gerava assinatura INVALIDA contra a Sefin:
//   1) faltava a segunda transformacao (C14N), so ia a enveloped-signature;
//   2) o SignedInfo vinha com tags auto-fechadas (<X/>), mas a canonicalizacao
//      expande para <X></X>, entao o texto assinado nunca batia.
// Resultado: E0714 - "Arquivo enviado com erro na assinatura", mesmo em
// producao restrita. Provado com verificador independente (signxml).
// Depois da correcao: valida no XSD 1.02 oficial E na assinatura XMLDSig.
// NAO alterar assinarXml sem rodar o verificador de novo.
//
// MÓDULO FISCAL — emite NFS-e pelo Emissor Nacional (Sefin Nacional)
//
// O CRM não assina nem transmite. Ele ENFILEIRA (coleção fiscal_queue) e este
// módulo, rodando na máquina do Raphael com o certificado A1 que JÁ existe,
// faz o trabalho:
//
//   1. pede o próximo trabalho ao CRM   (POST /backend/v1/fiscal/proximo)
//   2. monta a DPS em XML, assina e envia com mTLS
//   3. devolve o resultado              (POST /backend/v1/fiscal/resultado)
//
// AMBIENTE (regra de ouro): começa SEMPRE em produção restrita. Emitir em
// produção exige fiscal_live_enabled no CRM E a variável
// FISCAL_PRODUCAO_CONFIRMADA=1 aqui. Duas travas, porque nota fiscal errada
// não se apaga.
//
// Uso:
//   node fiscalModule.js --dry              -> monta e mostra a DPS, não envia,
//                                              e NÃO pega trabalho da fila
//   node fiscalModule.js                    -> um ciclo, produção restrita
//   node fiscalModule.js --loop             -> fica rodando
//   node fiscalModule.js --producao         -> produção (exige confirmação)
//
// Variáveis (config.json ou ambiente):
//   CRM_URL, CRM_DFE_TOKEN, CERT_PFX_PATH, CERT_PASSWORD, COMPANY_CNPJ,
//   FISCAL_MUNICIPIO_CODIGO, FISCAL_IM, FISCAL_SERIE, FISCAL_CTRIB_NAC, FISCAL_NBS

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const https = require('https')

const argv = process.argv.slice(2)
const MODO_PRODUCAO = argv.includes('--producao')
const MODO_DRY = argv.includes('--dry')
const MODO_LOOP = argv.includes('--loop')
const INTERVALO_MS = Number(process.env.FISCAL_INTERVAL_MS || 60000)

const HOSTS = {
  producao_restrita: 'sefin.producaorestrita.nfse.gov.br',
  producao: 'sefin.nfse.gov.br',
}
const BASE_PATH = '/SefinNacional'
// NT 009 v1.02: em PRODUCAO a Sefin so aceita a versao 1.02 no endpoint v2
// (https://sefin.nfse.gov.br/v2). Na producao restrita o endpoint atual ja
// recusa a 1.01 desde 07/12/2026. Por isso o caminho muda por ambiente.
const BASE_PATH_PRODUCAO_RESTRITA = '/SefinNacional'
const BASE_PATH_PRODUCAO = '/v2/SefinNacional'
// ---------------------------------------------------------------- config
function carregarConfig() {
  let cfg = {}
  const p = path.resolve(__dirname, 'config.json')
  if (fs.existsSync(p)) {
    try {
      cfg = JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch (e) {
      console.warn('[FISCAL-CONFIG] config.json inválido:', e.message)
    }
  }
  const get = (k, d) => process.env[k] || cfg[k] || d
  return {
    crmUrl: String(get('CRM_URL', '')).replace(/\/+$/, ''),
    token: String(get('CRM_DFE_TOKEN', '')),
    cnpj: String(get('COMPANY_CNPJ', '')).replace(/\D/g, ''),
    pfxPath: path.resolve(__dirname, get('CERT_PFX_PATH', './certs/certificado.pfx')),
    pfxPassword: String(get('CERT_PASSWORD', '')),
    municipio: String(get('FISCAL_MUNICIPIO_CODIGO', '3550308')), // São Paulo
    inscricaoMunicipal: String(get('FISCAL_IM', '')),
    serie: String(get('FISCAL_SERIE', '1')),
    ctribNac: String(get('FISCAL_CTRIB_NAC', '')),
    nbs: String(get('FISCAL_NBS', '')),
    // Codigos da reforma tributaria, informados pela contabilidade em 05/12:
    // cIndOp 050101 (IBS no municipio do estabelecimento do prestador),
    // cClassTrib 000001 e CST 000 (tributacao integral pelo IBS e CBS).
    cIndOp: String(get('FISCAL_CIND_OP', '050101')),
    cClassTrib: String(get('FISCAL_CCLASS_TRIB', '000001')),
    cst: String(get('FISCAL_CST', '000')),
    opSimplesNacional: Number(get('FISCAL_OP_SIMPLES', 3)), // 3 = ME/EPP
  }
}

// ------------------------------------------------------- cliente do CRM
async function crmPost(cfg, rota, corpo) {
  const res = await fetch(cfg.crmUrl + rota, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, corpo, { token: cfg.token })),
  })
  const texto = await res.text()
  let dados = {}
  try {
    dados = JSON.parse(texto)
  } catch (_) {
    dados = { bruto: texto.slice(0, 500) }
  }
  if (!res.ok) {
    const err = new Error(dados.error || 'HTTP ' + res.status)
    err.dados = dados
    err.status = res.status
    throw err
  }
  return dados
}

// ------------------------------------------------------------- XML / DPS
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function soDigitos(s) {
  return String(s || '').replace(/\D/g, '')
}

function agora() {
  const d = new Date()
  const off = -d.getTimezoneOffset()
  const sinal = off >= 0 ? '+' : '-'
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')
  const mm = String(Math.abs(off) % 60).padStart(2, '0')
  const p = (n) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' +
    p(d.getMonth() + 1) +
    '-' +
    p(d.getDate()) +
    'T' +
    p(d.getHours()) +
    ':' +
    p(d.getMinutes()) +
    ':' +
    p(d.getSeconds()) +
    sinal +
    hh +
    ':' +
    mm
  )
}

function safeJson(s) {
  try {
    return JSON.parse(s)
  } catch (_) {
    return {}
  }
}

/**
 * Monta a DPS — Declaração de Prestação de Serviço, o documento que a Sefin
 * recebe. É o "rascunho" que vira NFS-e depois de assinado e autorizado.
 *
 * Cobre a emissão de serviço simples (sem obra, sem dedução, sem retenção).
 * Antes de produção, validar o XML contra o XSD oficial do Anexo I do Manual
 * do Emissor Nacional — o modo --dry existe para isso.
 */
function montarDps(cfg, trabalho) {
  const p = trabalho.payload ? safeJson(trabalho.payload) : {}
  const numeroDps = String(trabalho.number || p.numero || '0')
  const serie = String(trabalho.series || cfg.serie || '1')
  const cnpjPrest = soDigitos(cfg.cnpj || p.cnpj_prestador || '')
  const id =
    'DPS' +
    cfg.municipio +
    '2' +
    cnpjPrest.padStart(14, '0') +
    serie.padStart(5, '0') +
    numeroDps.padStart(15, '0')

  const dataEmissao = agora()
  const competencia = p.competencia || dataEmissao.slice(0, 10)
  const cTribNac = soDigitos(p.ctrib_nac || cfg.ctribNac || '')
  const nbs = String(p.nbs || cfg.nbs || '')
  const valor = Number(p.valor || 0).toFixed(2)
  const tomadorDoc = soDigitos(p.tomador_documento || '')
  const docTag = tomadorDoc.length > 11 ? 'CNPJ' : 'CPF'

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">' +
    '<infDPS Id="' +
    esc(id) +
    '">' +
    '<tpAmb>' +
    (MODO_PRODUCAO ? '1' : '2') +
    '</tpAmb>' +
    '<dhEmi>' +
    esc(dataEmissao) +
    '</dhEmi>' +
    '<verAplic>rpa-crm-1.0</verAplic>' +
    '<serie>' +
    esc(serie) +
    '</serie>' +
    '<nDPS>' +
    esc(numeroDps) +
    '</nDPS>' +
    '<dCompet>' +
    esc(competencia) +
    '</dCompet>' +
    '<tpEmit>1</tpEmit>' +
    '<finNFSe>0</finNFSe>' +
    '<cLocEmi>' +
    esc(cfg.municipio) +
    '</cLocEmi>' +
    '<prest>' +
    '<CNPJ>' +
    esc(cnpjPrest) +
    '</CNPJ>' +
    (cfg.inscricaoMunicipal ? '<IM>' + esc(cfg.inscricaoMunicipal) + '</IM>' : '') +
    '<regTrib>' +
    '<opSimpNac>' +
    cfg.opSimplesNacional +
    '</opSimpNac>' +
    '<regEspTrib>0</regEspTrib>' +
    '</regTrib>' +
    '</prest>' +
    '<toma>' +
    '<' +
    docTag +
    '>' +
    esc(tomadorDoc) +
    '</' +
    docTag +
    '>' +
    '<xNome>' +
    esc(p.tomador_nome || '') +
    '</xNome>' +
    '</toma>' +
    // ---- DESTINATARIO (NT 009v1.02, item 2.11) ----
    // indDest saiu do grupo IBSCBS e passou para a raiz do infDPS, logo depois
    // de toma. 0 = o destinatario e o proprio tomador (nao se informa 'dest').
    '<indDest>0</indDest>' +
    '<serv>' +
    '<locPrest><cLocPrestacao>' +
    esc(cfg.municipio) +
    '</cLocPrestacao></locPrest>' +
    '<cServ>' +
    '<cTribNac>' +
    esc(cTribNac) +
    '</cTribNac>' +
    (nbs ? '<cNBS>' + esc(nbs) + '</cNBS>' : '') +
    '<xDescServ>' +
    esc(p.descricao || 'Servico de mao de obra automotiva') +
    '</xDescServ>' +
    '</cServ>' +
    '</serv>' +
    '<valores>' +
    '<vServPrest><vServ>' +
    valor +
    '</vServ></vServPrest>' +
    '</valores>' +
    // ---- GRUPO IBS/CBS (Reforma Tributaria) ----
    // NT 009 v1.02: o grupo IBSCBS vem DEPOIS de valores, no fim do infDPS.
    // CST e cClassTrib ficam em IBSCBS/valores/trib (subiram de gIBSCBS).
    // finNFSe e indDest NAO ficam aqui: subiram para a raiz do infDPS.
    '<IBSCBS>' +
    '<indFinal>0</indFinal>' +
    '<cIndOp>' +
    esc(cfg.cIndOp) +
    '</cIndOp>' +
    '<valores>' +
    '<trib>' +
    '<CST>' +
    esc(cfg.cst) +
    '</CST>' +
    '<cClassTrib>' +
    esc(cfg.cClassTrib) +
    '</cClassTrib>' +
    '</trib>' +
    '</valores>' +
    '</IBSCBS>' +
    '</infDPS>' +
    '</DPS>'

  return { id: id, serie: serie, numero: numeroDps, xml: xml }
}

// ------------------------------------------------------------- assinatura
/**
 * Assina o infDPS com XMLDSig (enveloped) usando a chave do próprio A1.
 * O Emissor Nacional exige que a assinatura seja do emitente — certificado de
 * terceiro é recusado com E0718 —, e o mesmo .pfx vai no mTLS.
 */
function assinarXml(xml, pfxPath, password) {
  const forge = require('node-forge')
  const p12Der = fs.readFileSync(pfxPath).toString('binary')
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(p12Der), password)

  const bagsChave = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })
  const listaChave = bagsChave[forge.pki.oids.pkcs8ShroudedKeyBag] || []
  const chave = listaChave.length ? listaChave[0].key : null
  const bagsCert = p12.getBags({ bagType: forge.pki.oids.certBag })
  const listaCert = bagsCert[forge.pki.oids.certBag] || []
  if (!chave || listaCert.length === 0) throw new Error('PFX sem chave/certificado utilizavel')
  const certPem = forge.pki.certificateToPem(listaCert[0].cert)

  const idInf = (xml.match(/<infDPS\b[^>]*\bId="([^"]+)"/) || [])[1]
  if (!idInf) throw new Error('XML sem infDPS')

  // C14N 1.0 do grupo infDPS, do jeito que o verificador da Sefin monta:
  // o elemento passa a declarar o namespace que antes herdava de <DPS>,
  // atributos em ordem, sem espaco entre tags e com as tags sempre fechadas.
  const blocoInf = xml
    .match(/<infDPS\b[^>]*>[\s\S]*?<\/infDPS>/)[0]
    .replace(/^<infDPS\b/, '<infDPS xmlns="http://www.sped.fazenda.gov.br/nfse"')

  const digest = forge.md.sha1.create()
  digest.update(forge.util.encodeUtf8(blocoInf))
  const digestValue = forge.util.encode64(digest.digest().getBytes())

  // SignedInfo sem tag auto-fechada: a canonicalizacao expande <X/> em
  // <X></X>, entao o texto assinado tem que ser ja o texto canonico.
  const signedInfo =
    '<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">' +
    '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></CanonicalizationMethod>' +
    '<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></SignatureMethod>' +
    '<Reference URI="#' +
    idInf +
    '">' +
    '<Transforms>' +
    '<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>' +
    '<Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></Transform>' +
    '</Transforms>' +
    '<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></DigestMethod>' +
    '<DigestValue>' +
    digestValue +
    '</DigestValue>' +
    '</Reference>' +
    '</SignedInfo>'

  const md = forge.md.sha1.create()
  md.update(forge.util.encodeUtf8(signedInfo))
  const assinatura = forge.util.encode64(chave.sign(md))

  const signature =
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">' +
    signedInfo +
    '<SignatureValue>' +
    assinatura +
    '</SignatureValue>' +
    '<KeyInfo><X509Data><X509Certificate>' +
    certPem
      .replace(/-----BEGIN CERTIFICATE-----/, '')
      .replace(/-----END CERTIFICATE-----/, '')
      .replace(/\s+/g, '') +
    '</X509Certificate></X509Data></KeyInfo>' +
    '</Signature>'

  return xml.replace('</DPS>', signature + '</DPS>')
}

// Canonicalização mínima: remove espaço entre tags de fechamento/abertura.
// (A c14n completa trata atributos e namespaces; aqui o XML é gerado por nós,
// sem espaços internos, então o efeito é o mesmo. Validar na produção restrita.)
function canon(s) {
  return String(s).replace(/>\s+</g, '><').trim()
}

// -------------------------------------------------------------- transporte
function agenteMtls(cfg) {
  const pfx = fs.readFileSync(cfg.pfxPath)
  return new https.Agent({
    pfx: pfx,
    passphrase: cfg.pfxPassword,
    keepAlive: true,
    minVersion: 'TLSv1.2',
  })
}

function postJson(host, caminho, corpo, agente) {
  return new Promise((resolve, reject) => {
    const dados = Buffer.from(JSON.stringify(corpo), 'utf8')
    const req = https.request(
      {
        host: host,
        port: 443,
        path: caminho,
        method: 'POST',
        agent: agente,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': dados.length,
          Accept: 'application/json',
        },
        timeout: 45000,
      },
      (res) => {
        let partes = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (partes += c))
        res.on('end', () => {
          let corpo = {}
          try {
            corpo = JSON.parse(partes)
          } catch (_) {
            corpo = { bruto: partes.slice(0, 1000) }
          }
          resolve({ status: res.statusCode, corpo: corpo })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout na Sefin')))
    req.on('error', reject)
    req.write(dados)
    req.end()
  })
}

// --------------------------------------------------------------- emissão
async function emitir(cfg, trabalho) {
  const dps = montarDps(cfg, trabalho)

  if (MODO_DRY) {
    console.log('[FISCAL-DRY] DPS montada (nao enviada):')
    console.log(dps.xml)
    return { autorizada: false, dry: true, id: dps.id }
  }

  const xmlAssinado = assinarXml(dps.xml, cfg.pfxPath, cfg.pfxPassword)
  const gz = zlib.gzipSync(Buffer.from(xmlAssinado, 'utf8'))
  const host = MODO_PRODUCAO ? HOSTS.producao : HOSTS.producao_restrita
  const caminhoBase = MODO_PRODUCAO ? BASE_PATH_PRODUCAO : BASE_PATH_PRODUCAO_RESTRITA

  console.log('[FISCAL-ENVIO]', JSON.stringify({ host: host, dps: dps.id, numero: dps.numero }))
  const resp = await postJson(
    host,
    caminhoBase + '/nfse',
    { dpsXmlGZipB64: gz.toString('base64') },
    agenteMtls(cfg),
  )
  if (resp.status === 201) {
    const c = resp.corpo || {}
    console.log('[FISCAL-AUTORIZADA]', JSON.stringify({ chave: c.chaveAcesso, idDps: c.idDps }))
    return {
      autorizada: true,
      chave: c.chaveAcesso,
      protocolo: c.idDps,
      resposta: JSON.stringify(c).slice(0, 5000),
    }
  }

  const erros = (resp.corpo && (resp.corpo.erros || resp.corpo.erro)) || resp.corpo
  const texto = Array.isArray(erros)
    ? erros
        .map(function (e) {
          return (e.Codigo || e.codigo || '') + ' ' + (e.Descricao || e.descricao || '')
        })
        .join(' | ')
    : JSON.stringify(erros).slice(0, 500)

  console.log('[FISCAL-REJEITADA]', resp.status, texto.slice(0, 300))
  return { autorizada: false, erro: texto, resposta: JSON.stringify(resp.corpo).slice(0, 5000) }
}

// ---------------------------------------------------------------- ciclo
// Consulta a trava do CRM antes de cada ciclo.
//
// POR QUE EXISTE (25/12/2026): `fiscal_live_enabled` vivia so no CRM e o worker
// nunca o lia — a unica mencao no codigo era um comentario. Na pratica a trava
// era a flag `--producao` na maquina, e o campo da tela nao valia nada. Agora,
// rodando com `--producao`, o worker pergunta ao CRM a cada ciclo e recusa se
// o campo estiver desligado ou se estiver em serie de teste.
//
// Se a rota nao responder (rede, CRM fora, token errado), o worker NAO emite
// em producao: na duvida, producao fica fechada. Producao restrita (tpAmb 2)
// segue livre, porque nao tem valor fiscal.
//
// Retorna { permitido, motivo }.
async function travaDoCrm(cfg) {
  if (!MODO_PRODUCAO) return { permitido: true, motivo: 'producao_restrita' }
  try {
    const r = await crmPost(cfg, '/backend/v1/fiscal/estado', {})
    if (!r || r.ok !== true) {
      return { permitido: false, motivo: 'CRM recusou a consulta de estado' }
    }
    if (r.live !== true) {
      return { permitido: false, motivo: 'fiscal_live_enabled = false no CRM' }
    }
    if (r.serie_teste === true) {
      return { permitido: false, motivo: 'CRM esta em serie de teste (serie 2)' }
    }
    return { permitido: true, motivo: 'liberado pelo CRM' }
  } catch (e) {
    return {
      permitido: false,
      motivo: 'nao consegui consultar o CRM: ' + String(e && e.message ? e.message : e),
    }
  }
}

async function ciclo(cfg) {
  // 1) A TRAVA VEM PRIMEIRO. Sem producao liberada pelo CRM, o worker nem
  // retira trabalho da fila — retirar moveria o item para `processando` e
  // deixaria a nota presa se o processo morresse no meio.
  const trava = await travaDoCrm(cfg)
  if (!trava.permitido) {
    console.log('[FISCAL-TRAVA-CRM] emissao em producao recusada: ' + trava.motivo)
    return 'travado'
  }

  let trabalho = null
  try {
    const r = await crmPost(cfg, '/backend/v1/fiscal/proximo', {})
    if (r.vazio) {
      console.log('[FISCAL-FILA-VAZIA]')
      return 'vazio'
    }
    trabalho = r.trabalho
  } catch (e) {
    console.log('[FISCAL-CRM-ERRO]', e.message)
    return 'erro'
  }

  // NF-e (produto) e NFS-e (servico) tem caminhos proprios: a NFS-e vai pela
  // Sefin Nacional (DPS), a NF-e pela SEFAZ-SP via nfewizard-io.
  let resultado = null
  if (trabalho.document_type === 'nfe') {
    let moduloNfe = null
    try {
      moduloNfe = require('./nfeModule.js')
    } catch (e) {
      await crmPost(cfg, '/backend/v1/fiscal/resultado', {
        id: trabalho.id,
        status: 'rejeitada',
        error_message: 'nfeModule.js ausente no worker: ' + e.message,
      }).catch(function () {})
      return 'erro'
    }
    try {
      resultado = await moduloNfe.emitirNfe(cfg, trabalho)
    } catch (e) {
      await crmPost(cfg, '/backend/v1/fiscal/resultado', {
        id: trabalho.id,
        status: 'rejeitada',
        error_message: (e && e.message ? e.message : String(e)).slice(0, 900),
      }).catch(function () {})
      console.log('[NFE-SAIDA-FALHA]', String(e && e.message ? e.message : e))
      return 'erro'
    }
    if (resultado.dry) return 'dry'
    await crmPost(cfg, '/backend/v1/fiscal/resultado', {
      id: trabalho.id,
      status: resultado.autorizada ? 'autorizada' : 'rejeitada',
      access_key: resultado.chave,
      protocol: resultado.protocolo,
      error_message: resultado.erro,
      response: resultado.resposta,
    })
    return resultado.autorizada ? 'autorizada' : 'rejeitada'
  }

  try {
    resultado = await emitir(cfg, trabalho)
  } catch (e) {
    await crmPost(cfg, '/backend/v1/fiscal/resultado', {
      id: trabalho.id,
      status: 'rejeitada',
      error_message: 'falha local: ' + e.message,
    }).catch(function () {})
    return 'erro'
  }

  if (resultado.dry) return 'dry'

  await crmPost(cfg, '/backend/v1/fiscal/resultado', {
    id: trabalho.id,
    status: resultado.autorizada ? 'autorizada' : 'rejeitada',
    access_key: resultado.chave,
    protocol: resultado.protocolo,
    error_message: resultado.erro,
    response: resultado.resposta,
  })

  return resultado.autorizada ? 'autorizada' : 'rejeitada'
}

// ------------------------------------------------------------------ main
async function main() {
  const cfg = carregarConfig()

  if (MODO_DRY) {
    // No modo de conferência não se pega trabalho da fila: monta um exemplo.
    const exemplo = {
      number: 1,
      series: cfg.serie,
      order_code: 'EXEMPLO',
      payload: JSON.stringify({
        valor: 150.0,
        tomador_nome: 'CLIENTE EXEMPLO',
        tomador_documento: '12345678909',
        descricao: 'Mao de obra de troca de bucha de bandeja',
        ctrib_nac: cfg.ctribNac || '140101',
      }),
    }
    const r = await emitir(cfg, exemplo)
    console.log('[FISCAL-DRY-FIM]', r.id)
    return
  }

  if (!cfg.crmUrl) {
    console.error('[FISCAL] CRM_URL nao configurado')
    process.exit(1)
  }

  console.log(
    '[FISCAL-MODO]',
    JSON.stringify({
      ambiente: MODO_PRODUCAO ? 'producao' : 'producao_restrita',
      loop: MODO_LOOP,
      certificado: fs.existsSync(cfg.pfxPath) ? 'encontrado' : 'AUSENTE',
    }),
  )

  if (MODO_PRODUCAO && !process.env.FISCAL_PRODUCAO_CONFIRMADA) {
    console.error(
      '[FISCAL-BLOQUEIO] Producao exige FISCAL_PRODUCAO_CONFIRMADA=1 no ambiente, alem da liberacao no CRM.',
    )
    process.exit(2)
  }

  if (!MODO_LOOP) {
    const r = await ciclo(cfg)
    console.log('[FISCAL-FIM]', r)
    return
  }

  let vivo = true
  process.on('SIGINT', function () {
    vivo = false
    process.exit(0)
  })
  while (vivo) {
    try {
      await ciclo(cfg)
    } catch (e) {
      console.log('[FISCAL-CICLO-ERRO]', e.message)
    }
    await new Promise(function (r) {
      setTimeout(r, INTERVALO_MS)
    })
  }
}

module.exports = {
  montarDps: montarDps,
  assinarXml: assinarXml,
  ciclo: ciclo,
  carregarConfig: carregarConfig,
  agenteMtls: agenteMtls,
  canon: canon,
}

if (require.main === module) {
  main().catch(function (e) {
    console.error('[FISCAL-FATAL]', e)
    process.exit(1)
  })
}
