// worker-dfe/fiscalModule.js
//
// [CORRECAO 26/12/2026 - Unsupported PKCS12 PFX data]
// A DPS era assinada com sucesso e o envio morria com "falha local: Unsupported
// PKCS12 PFX data": o `https.Agent` entrega o .pfx ao OpenSSL do Node, e o
// OpenSSL recusa o formato PKCS#12 que o Windows gera ao exportar (cifra e MAC
// legados, com RC2). O certificado e a senha estavam CERTOS — o problema era o
// formato do arquivo no momento de abrir o TLS.
// Solucao: `pfxParaPem()` abre o .pfx com o node-forge (JS puro, ja usado para
// assinar o XML), extrai certificado e chave privada em PEM, e o agente mTLS
// passa a ser montado com os PEM. Assim o formato do arquivo deixa de importar.
//
// [CORRECAO 26/12/2026 - senha do certificado]
// O ciclo real na VPS voltou 'falha local: PKCS#12 MAC could not be verified.
// Invalid password?' — a senha do certificado A1 no config.json nao abre o
// .pfx. Duas consequencias:
//   1) O item PED-0011 foi retirado da fila e queimado com isso.
//   2) O `--dry` dava 'ok' porque RETORNAVA ANTES DE ASSINAR: montava a DPS e
//      parava. Teste que nao abre o certificado nao testa nada.
// O que mudou:
//   - `--dry` agora assina de verdade e imprime FISCAL-DRY-CERT-OK ou
//     FISCAL-DRY-CERT-ERRO com o motivo.
//   - `ciclo()` abre o certificado ANTES de pedir trabalho ao CRM. Se a senha
//     estiver errada ele para com 'certificado_invalido' e NAO gasta item da
//     fila. A trava do CRM continua vindo antes desta.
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
//   node fiscalModule.js --dry              -> monta E ASSINA a DPS (prova o
//                                              certificado), não envia e NÃO
//                                              pega trabalho da fila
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

// MARCA DE VERSAO — aparece em TODA execucao, na primeira linha.
// Motivo (26/12/2026): o dono subiu o arquivo pelo WinSCP e o `--dry` mostrou
// a mensagem NOVA, mas o ciclo real continuou falhando com "Unsupported PKCS12
// PFX data" — que so existe no codigo ANTIGO. Olhando a tela nao dava para
// saber qual versao estava rodando. Agora a primeira linha responde.
const VERSAO_WORKER = '0.0.1001-grupo-trib'
console.log('[FISCAL-VERSAO] ' + VERSAO_WORKER)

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
    // REGIME DE APURACAO PELO SIMPLES (E0166 — rejeicao real de 27/12/2026).
    // `regApTribSN` e OBRIGATORIO quando opSimpNac = 3 (ME/EPP); sem ele a Sefin
    // recusa a DPS. Valores:
    //   1 = tributos federais E municipal apurados pelo Simples Nacional
    //   2 = federais pelo SN e o ISSQN por fora, pela legislacao municipal
    //   3 = federais e municipal por fora do SN
    // Padrao 1: caso normal de ME/EPP que nao ultrapassou sublimite.
    regApTribSN: String(get('FISCAL_REG_AP_TRIB_SN', '1')),
    // GRUPO IBS/CBS — por que vem DESLIGADO (E999, 27/12/2026).
    // A Sefin recusou a DPS com HTTP 500 e {"Codigo":"E999","Descricao":"Erro
    // nao catalogado"} — o codigo que ela usa quando nao consegue classificar o
    // problema. A documentacao oficial (Perguntas Frequentes v1.2, temas 15 e
    // 20) diz: "Regime do Simples Nacional: para ME, EPP e MEI, o preenchimento
    // de IBS/CBS so e obrigatorio a partir de 1o de janeiro de 2027 — se a
    // empresa nao optar por destacar voluntariamente antes disso, a nota e
    // autorizada sem o grupo."
    // Em 2026, para ME/EPP, o grupo e OPCIONAL. Manda-lo agora, no leiaute
    // 1.02 — que ainda nao aceita os campos novos do Simples (regApIBSCBSSN,
    // cAtvSN, opSimpNac=4) — deixa o grupo inconsistente para opSimpNac=3.
    // Em 01/01/2027, ligar com FISCAL_IBSCBS=1.
    ibscbs: String(get('FISCAL_IBSCBS', '0')) === '1',
    // TRIBUTACAO DO ISSQN (grupo <trib>) — faltava por completo e derrubava a
    // DPS com HTTP 500 / E999. A validacao contra o XSD oficial de 24/11/2026
    // acusou: "Missing child element(s). Expected is one of (vDescCondIncond,
    // vAjusteBC, trib)". O XML mandava <valores> so com vServPrest.
    // tribISSQN = 1 -> operacao tributavel (a RPA recolhe ISSQN no Simples).
    tribISSQN: String(get('FISCAL_TRIB_ISSQN', '1')),
    // tpRetISSQN = 1 -> nao retido (o tomador nao retem; o Simples recolhe).
    tpRetISSQN: String(get('FISCAL_TP_RET_ISSQN', '1')),
    // pTotTribSN: aliquota do Simples para o valor aproximado dos tributos.
    // Vazio -> manda indTotTrib=0 ("nao informar estimativa", Decreto
    // 8.264/2014), que o schema aceita como alternativa.
    pTotTribSN: String(get('FISCAL_PTOT_TRIB_SN', '')).trim(),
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
    (cfg.opSimplesNacional === 3 ? '<regApTribSN>' + esc(cfg.regApTribSN) + '</regApTribSN>' : '') +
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
    // ---- GRUPO trib (OBRIGATORIO no leiaute; faltava e derrubava com E999) ----
    '<trib>' +
    '<tribMun>' +
    '<tribISSQN>' +
    esc(cfg.tribISSQN) +
    '</tribISSQN>' +
    '<tpRetISSQN>' +
    esc(cfg.tpRetISSQN) +
    '</tpRetISSQN>' +
    '</tribMun>' +
    '<totTrib>' +
    (cfg.pTotTribSN
      ? '<pTotTribSN>' + esc(cfg.pTotTribSN) + '</pTotTribSN>'
      : '<indTotTrib>0</indTotTrib>') +
    '</totTrib>' +
    '</trib>' +
    '</valores>' +
    // ---- GRUPO IBS/CBS (Reforma Tributaria) ----
    // NT 009 v1.02: o grupo IBSCBS vem DEPOIS de valores, no fim do infDPS.
    // CST e cClassTrib ficam em IBSCBS/valores/trib (subiram de gIBSCBS).
    // finNFSe e indDest NAO ficam aqui: subiram para a raiz do infDPS.
    (cfg.ibscbs
      ? '<IBSCBS>' +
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
        '</IBSCBS>'
      : '') +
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
      .replace(/-----BEGIN CERTIFICATE-----/g, '')
      .replace(/-----END CERTIFICATE-----/g, '')
      .replace(/\s+/g, '') +
    '</X509Certificate></X509Data></KeyInfo>' +
    '</Signature>'

  return xml.replace('</DPS>', signature + '</DPS>')
}

// -------------------------------------------------------------- transporte
// CORRECAO 26/12/2026 — "Unsupported PKCS12 PFX data"
//
// O `https` do Node entrega o .pfx ao OpenSSL, e o OpenSSL recusa o formato de
// criptografia que o Windows usa ao exportar (PKCS#12 antigo, MAC SHA-1 com
// cifra legada RC2). O erro aparecia DEPOIS da assinatura dar certo, no momento
// do envio: a DPS saia assinada e o mTLS morria.
//
// Solucao: abrir o .pfx com o node-forge (JS puro, ja e dependencia do worker
// porque assina o XML), extrair certificado e chave em PEM, e montar o agente
// mTLS com os PEM. Assim o formato do arquivo deixa de importar.
function pfxParaPem(cfg) {
  const forge = require('node-forge')
  const der = fs.readFileSync(cfg.pfxPath).toString('binary')
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), cfg.pfxPassword)

  const bagsCert = p12.getBags({ bagType: forge.pki.oids.certBag })
  const certs = bagsCert[forge.pki.oids.certBag] || []
  if (certs.length === 0) throw new Error('PFX sem certificado')

  const bagsChave = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })
  let chaves = bagsChave[forge.pki.oids.pkcs8ShroudedKeyBag] || []
  if (chaves.length === 0) {
    const bagsPk = p12.getBags({ bagType: forge.pki.oids.keyBag })
    chaves = bagsPk[forge.pki.oids.keyBag] || []
  }
  if (chaves.length === 0 || !chaves[0].key) throw new Error('PFX sem chave privada utilizavel')

  return {
    cert: forge.pki.certificateToPem(certs[0].cert),
    key: forge.pki.privateKeyToPem(chaves[0].key),
    ca:
      certs.length > 1
        ? certs.slice(1).map(function (b) {
            return forge.pki.certificateToPem(b.cert)
          })
        : [],
  }
}

// ============================================================ CA DA SEFIN
// O Node NAO traz a cadeia da Sefin Nacional, e nao busca emissor na rede.
// Cadeia MEDIDA em 26/12/2026 com tls.connect contra
// sefin.producaorestrita.nfse.gov.br:
//   *.producaorestrita.nfse.gov.br  (o servidor)
//     -> AC SERPRO AR46 OV TLS CA 2025   (intermediario)
//       -> GlobalSign Root R46           (raiz)
// Sem os dois, o Node devolve "unable to get local issuer certificate" e a
// nota nunca sai — foi o erro que travou o PED-0011 em 26/12, DEPOIS de
// resolver o .pfx. O `sefaz-ssl-ca.pem` que estava no worker trazia 10
// certificados de 2021/2023 (tres VENCIDOS) e nenhum destes dois.
//
// Embutidos de proposito: basta subir ESTE arquivo. O .pem continua sendo
// lido, se existir, para somar raizes extras.
// Se a Sefin trocar de autoridade certificadora, refazer esta constante.
const CA_SEFIN = [
  '-----BEGIN CERTIFICATE-----',
  'MIIFpzCCA4+gAwIBAgIRAIRx9G2LfAoKwTKl53hyfAswDQYJKoZIhvcNAQELBQAw',
  'RjELMAkGA1UEBhMCQkUxGTAXBgNVBAoTEEdsb2JhbFNpZ24gbnYtc2ExHDAaBgNV',
  'BAMTE0dsb2JhbFNpZ24gUm9vdCBSNDYwHhcNMjUxMDE1MDMxMDI1WhcNMzAxMDE1',
  'MDAwMDAwWjByMQswCQYDVQQGEwJCUjE7MDkGA1UEChMyU0VSVklDTyBGRURFUkFM',
  'IERFIFBST0NFU1NBTUVOVE8gREUgREFET1MgKFNFUlBSTykxJjAkBgNVBAMTHUFD',
  'IFNFUlBSTyBBUjQ2IE9WIFRMUyBDQSAyMDI1MIIBIjANBgkqhkiG9w0BAQEFAAOC',
  'AQ8AMIIBCgKCAQEAyMRQ+shSUPjCphR87q8phTDqKNHDF4vPorY+Fyj6LQw75f6Z',
  'cv1sGTbeqfNlrvh9hj1ealgKX/EfBnOVUzFzT0r0SoiLrXL7aun+qnIie7jpaTRd',
  'BuvzSvjfYFVuHs9z+s2iTytmKb1AqJ3NhOvSnrrO6Bz/0ofBjaiwahAQip7SVpdA',
  'LuZOIckg1cW9tHjJTrJKcgsk6IBSLiCI38Wq7G3v5umngmAzCCUadC3ZMz8e7sHj',
  'I7GEo/AKG5SPHysNL44SEhzTLU+aywXMQ+n/g4+71KMbJyKoAeHHx0bv1AjLj3QS',
  'YeG/3caYWlKVLjt7sl882Z7wY9vmlsYcH82jxQIDAQABo4IBYjCCAV4wDgYDVR0P',
  'AQH/BAQDAgGGMBMGA1UdJQQMMAoGCCsGAQUFBwMBMBIGA1UdEwEB/wQIMAYBAf8C',
  'AQAwHQYDVR0OBBYEFEFQmVF44XVOwf9nFeEu0LIj1D2GMB8GA1UdIwQYMBaAFANc',
  'q3OBh6jMsKbVlOI2lkn/BZksMHsGCCsGAQUFBwEBBG8wbTAuBggrBgEFBQcwAYYi',
  'aHR0cDovL29jc3AuZ2xvYmFsc2lnbi5jb20vcm9vdHI0NjA7BggrBgEFBQcwAoYv',
  'aHR0cDovL3NlY3VyZS5nbG9iYWxzaWduLmNvbS9jYWNlcnQvcm9vdHI0Ni5jcnQw',
  'NgYDVR0fBC8wLTAroCmgJ4YlaHR0cDovL2NybC5nbG9iYWxzaWduLmNvbS9yb290',
  'cjQ2LmNybDAuBgNVHSAEJzAlMAgGBmeBDAECAjAMBgorBgEEAaAyCgECMAsGCSsG',
  'AQQBoDIBFDANBgkqhkiG9w0BAQsFAAOCAgEAMuKjBsN1ZzTAC+2mPeg0WHz24WGF',
  'zmR4YZgNAdniTXKZXlCwB7Sdgfx/O7nM0dDKJXvDSHM4U7A7ZIm9Kii1kDAIsi9P',
  'UQg0uSX002FHw+6//EWxAjYp2SealDrNewpu31SWBwuY6cqwbrlIRaO5meyQL+iN',
  'ZxNfQX7Xz2q2LJqbn5KXIaYXyUy8QGXWSJR4ezZUMFQK6MY48h8IFjxjh709yQiQ',
  'wm6UH9pR+uCllCD0yF5GvbaII1MVp3BYud99IOu0Pcl1UPxtDsLPNy6gndm9gwDS',
  'imc3lE6kzLdVdlDyVM/d5yY5g16OLMgAqdT0NH2rZMviIsanM3Wj8QDx2QFwoa5+',
  'eN4gc1gCT45oiSzX4yHs61Hve+X9pArxv131lsIg5ycS+MGfF2d9PihcrJxUx0s/',
  'dk+5Y1b9LUdDQm9VRFhaU3fhCxoTpchNZhPJpVecP7wuc+7DaphfI/y5UIKOh4dr',
  'NpUPEy65MXw9zz/DOrFK1s4d9iz6Zk9oriZkeQq6Hzs3rQ5IZ4xWSBE6eZXYmuJF',
  'octVsACXaDuOPSWmSAWnZQWRR/8r6lettq614jWzhFTVtV9lPCcY47r3+owtYqDG',
  'V4NDxqRf0TrkkbR2kiPh4x1cdM9sjQukc3CkTThHXHQCP9TULHO2cgz2Oys2kBav',
  'BheS1LHxSa8rZ7o=',
  '-----END CERTIFICATE-----',
  '-----BEGIN CERTIFICATE-----',
  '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',
  '-----END CERTIFICATE-----',
].join('\n')

function carregarCaSefaz() {
  const partes = [CA_SEFIN]
  const caminho = path.resolve(__dirname, 'sefaz-ssl-ca.pem')
  if (fs.existsSync(caminho)) {
    try {
      const txt = fs.readFileSync(caminho, 'utf8')
      if (txt.indexOf('BEGIN CERTIFICATE') !== -1) partes.push(txt)
    } catch (_) {}
  }
  return partes.join('\n')
}

function agenteMtls(cfg) {
  const pem = pfxParaPem(cfg)
  const caSefaz = carregarCaSefaz()
  // `ca` precisa das DUAS coisas: a cadeia do SERVIDOR (Sefin), para verificar
  // quem atende, e a cadeia do CLIENTE que vem dentro do .pfx.
  const caFinal = pem.ca && pem.ca.length > 0 ? [caSefaz].concat(pem.ca) : [caSefaz]
  return new https.Agent({
    cert: pem.cert,
    key: pem.key,
    ca: caFinal,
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
          let corpoRes = {}
          try {
            corpoRes = JSON.parse(partes)
          } catch (_) {
            corpoRes = { bruto: partes.slice(0, 1000) }
          }
          resolve({ status: res.statusCode, corpo: corpoRes })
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
    // O --dry ANTIGO retornava aqui, ANTES de assinar. Em 26/12 isso deu um
    // 'ok' falso: a DPS apareceu montada, o ciclo real rodou e morreu com
    // 'PKCS#12 MAC could not be verified. Invalid password?' — a senha do
    // certificado no config.json estava errada. Teste so vale se assinar.
    console.log('[FISCAL-DRY] DPS montada. Assinando para provar o certificado...')
    let xmlProva = ''
    try {
      xmlProva = assinarXml(dps.xml, cfg.pfxPath, cfg.pfxPassword)
    } catch (errAss) {
      const m = errAss && errAss.message ? errAss.message : String(errAss)
      console.log('[FISCAL-DRY-CERT-ERRO] ' + m)
      console.log('[FISCAL-DRY-CERT-DICA] confira CERT_PASSWORD no config.json (senha do .pfx)')
      return { autorizada: false, dry: true, certificado: false, id: dps.id }
    }
    console.log(xmlProva)
    console.log('[FISCAL-DRY-CERT-OK] certificado aberto com a senha do config e DPS assinada')
    // Prova o mTLS de VERDADE: abre o TLS contra a Sefin e confere a cadeia.
    // Em 26/12 a versao anterior so montava o agente e dizia "mTLS pronto" —
    // e o ciclo real morria com "unable to get local issuer certificate":
    // montar o agente NAO prova que o certificado do servidor e confiavel.
    // O --dry NAO envia a nota: abre a conexao e fecha sem POST.
    try {
      const ag = agenteMtls(cfg)
      const hostDry = MODO_PRODUCAO ? HOSTS.producao : HOSTS.producao_restrita
      await new Promise(function (resolve, reject) {
        const req = https.request(
          { host: hostDry, port: 443, path: '/', method: 'GET', agent: ag, timeout: 20000 },
          function (res) {
            res.resume()
            resolve()
          },
        )
        req.on('timeout', function () {
          req.destroy(new Error('timeout ao abrir TLS com ' + hostDry))
        })
        req.on('error', reject)
        req.end()
      })
      console.log(
        '[FISCAL-DRY-TLS-OK] TLS aberto com ' + hostDry + ': servidor reconhecido pelo Node',
      )
    } catch (errTls) {
      const mt = errTls && errTls.message ? errTls.message : String(errTls)
      console.log('[FISCAL-DRY-TLS-ERRO] ' + mt)
      return { autorizada: false, dry: true, certificado: true, tls: false, id: dps.id }
    }
    return { autorizada: false, dry: true, certificado: true, tls: true, id: dps.id }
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
        .map(function (x) {
          return (
            (x && (x.codigo || x.codigoErro || '')) + ' ' + (x && (x.descricao || x.mensagem || ''))
          )
        })
        .join(' | ')
    : String(erros && erros.mensagem ? erros.mensagem : JSON.stringify(erros))
  console.log('[FISCAL-REJEITADA]', 'HTTP ' + resp.status, texto.slice(0, 900))
  return {
    autorizada: false,
    erro: 'HTTP ' + resp.status + ': ' + texto.slice(0, 900),
    resposta: JSON.stringify(resp.corpo).slice(0, 5000),
  }
}

// ----------------------------------------------------------- trava do CRM
// A pergunta "pode emitir em producao?" e do CRM, nao da linha de comando:
// `fiscal_live_enabled` ficava gravado no banco e ninguem lia. Esta funcao e
// chamada ANTES de retirar trabalho da fila.
//
// Modo producao restrita segue livre, porque nao tem valor fiscal.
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

  // 2) TRAVA LOCAL DO CERTIFICADO, tambem antes de puxar da fila.
  // Em 26/12 o PED-0011 foi retirado da fila sem que ninguem tivesse testado a
  // senha do .pfx: saiu de 'pendente', virou 'processando' e voltou
  // 'rejeitada' por senha errada — trabalho de fila gasto a toa. Abrir o
  // certificado custa milissegundos e evita queimar nota.
  try {
    const pemTmp = pfxParaPem(cfg)
    if (!pemTmp.cert || !pemTmp.key) throw new Error('PEM incompleto')
  } catch (eCert) {
    const mc = eCert && eCert.message ? eCert.message : String(eCert)
    console.log('[FISCAL-CERT-ERRO] certificado nao abre: ' + mc)
    console.log('[FISCAL-CERT-DICA] confira CERT_PASSWORD e CERT_PFX_PATH no config.json')
    return 'certificado_invalido'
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

  if (!cfg.crmUrl || !cfg.token) {
    console.log('[FISCAL-CONFIG-ERRO] CRM_URL e CRM_DFE_TOKEN sao obrigatorios')
    process.exit(1)
  }

  if (MODO_DRY) {
    // No modo de conferencia não se pega trabalho da fila: monta um exemplo.
    const exemplo = {
      number: 1,
      series: cfg.serie,
      payload: JSON.stringify({
        valor: 100,
        descricao: 'Conferencia de DPS (modo --dry)',
        tomador_documento: '00000000000',
        tomador_nome: 'CONFERENCIA',
      }),
    }
    const r = await emitir(cfg, exemplo)
    if (r.certificado === false) {
      console.log('[FISCAL-DRY] FALHOU: o certificado nao abre com a senha do config.json')
      process.exit(2)
    }
    if (r.tls === false) {
      console.log('[FISCAL-DRY] FALHOU: o certificado abriu mas o mTLS nao pode ser montado')
      process.exit(3)
    }
    console.log('[FISCAL-DRY] OK: montagem, assinatura e mTLS validados; nada foi enviado')
    return
  }

  if (MODO_LOOP) {
    console.log('[FISCAL-LOOP] iniciado, intervalo ' + INTERVALO_MS + 'ms')
    for (;;) {
      try {
        await ciclo(cfg)
      } catch (e) {
        console.log('[FISCAL-LOOP-ERRO]', e && e.message ? e.message : String(e))
      }
      await new Promise(function (r) {
        setTimeout(r, INTERVALO_MS)
      })
    }
  }

  const r = await ciclo(cfg)
  console.log('[FISCAL-FIM]', r)
}

main().catch(function (e) {
  console.log('[FISCAL-FIM] erro', e && e.message ? e.message : String(e))
  process.exit(1)
})
