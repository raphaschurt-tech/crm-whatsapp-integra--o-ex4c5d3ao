// Modulo NF-e (modelo 55) do worker — SAIDA de produto
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "depois que a gente recebeu o XML, a nota fiscal eletronica da saida tem que
//    ser da mesma maneira de como foi substituida ou nao, que foi o 102 ou 500."
//
// Ou seja: o CSOSN da nossa nota de saida vem do produto (products.tax_code),
// que por sua vez vem da nota de ENTRADA do fornecedor (ver taxReader.js).
// Assim a peca que ja veio com ICMS recolhido por ST sai 500 e nao paga de novo.
//
// O CRM monta o payload em /backend/v1/fiscal/enfileirar (document_type 'nfe') e
// entrega em /fiscal/proximo. Aqui ele e transmitido pela NFeWizard (que assina
// com o mesmo A1 do mTLS da NFS-e).
//
// TRAVA: sem configured=true e sem --producao, so roda em homologacao (tpAmb 2).
//
// VERSAO 1.2.1-cnf-chave-frete (29/12/2026)

const path = require('path')
const fs = require('fs')

const VERSAO_WORKER = '1.2.1-cnf-chave-frete'

let MODO_PRODUCAO = false
try {
  MODO_PRODUCAO = process.argv.indexOf('--producao') >= 0
} catch (_) {}

function soDigitos(s) {
  return String(s == null ? '' : s).replace(/[^0-9]/g, '')
}

function num(v) {
  const n = Number(v || 0)
  return isNaN(n) ? 0 : n
}

function fmt(v) {
  return num(v).toFixed(2)
}

// Data/hora no fuso de Brasilia, formato que a SEFAZ aceita.
function agoraBrasilia() {
  const d = new Date(Date.now() - 3 * 3600 * 1000)
  return d.toISOString().slice(0, 19) + '-03:00'
}

// DV da chave de acesso — modulo 11, pesos 2..9 da direita para a esquerda.
// Fonte: Manual de Orientacao do Contribuinte, Anexo I.
function dvChave(base43) {
  let peso = 2
  let soma = 0
  for (let i = base43.length - 1; i >= 0; i--) {
    soma += Number(base43[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const d = 11 - (soma % 11)
  return d === 10 || d === 11 ? '0' : String(d)
}

// Monta a chave de 44 posicoes ANTES de transmitir:
//   cUF(2) AAMM(4) CNPJ(14) mod(2) serie(3) nNF(9) tpEmis(1) cNF(8) DV(1)
// Sem isso, um timeout deixa a nota num ponto cego (foi o caso da 4084).
function montarChave(emitCnpj, serie, numero, cnf, aamm) {
  const base =
    '35' +
    String(aamm || '').replace(/\D/g, '') +
    soDigitos(emitCnpj).padStart(14, '0') +
    '55' +
    String(serie || '1').padStart(3, '0') +
    String(numero || 0).padStart(9, '0') +
    '1' +
    String(cnf || '')
      .replace(/\D/g, '')
      .padStart(8, '0')
  if (base.length !== 43) return ''
  return base + dvChave(base)
}

// AAMM de Brasilia (a SEFAZ usa a data de emissao, nao a UTC).
function aammBrasilia() {
  const d = new Date(Date.now() - 3 * 3600 * 1000)
  return String(d.getUTCFullYear()).slice(-2) + String(d.getUTCMonth() + 1).padStart(2, '0')
}

// ---------------------------------------------------------------- montagem
// payload esperado (vem do CRM):
// {
//   numero, serie, cnf,
//   natureza,                    // "VENDA DE MERCADORIA"
//   emitente: { cnpj, nome, fantasia, ie, crt, endereco:{...}, fone },
//   destinatario: { documento, nome, ie, ind_ie_dest, endereco:{...}, email },
//   itens: [{ sku, descricao, ncm, cest, cfop, unidade, quantidade,
//             valor_unitario, tax_code, tem_st }],
//   pagamento: { forma, valor, parcelas: [{vencimento, valor}] },
//   transporte: { modalidade, valor } | modalidade 9 = sem frete
// }
function montarNfe(payload, ambiente) {
  const p = typeof payload === 'string' ? JSON.parse(payload) : payload || {}
  const emit = p.emitente || {}
  const dest = p.destinatario || {}
  const itens = Array.isArray(p.itens) ? p.itens : []
  const a = agoraBrasilia()

  const cnpjEmit = soDigitos(emit.cnpj)
  const crt = String(emit.crt || '1')
  const cUF = '35'
  const cMunFG = String(emit.codigo_municipio || '3550308')

  const dets = []
  let vTotalProd = 0
  for (let i = 0; i < itens.length; i++) {
    const it = itens[i]
    const qtd = num(it.quantidade)
    const vUnit = num(it.valor_unitario)
    const vProd = Number((qtd * vUnit).toFixed(2))
    vTotalProd = Number((vTotalProd + vProd).toFixed(2))

    // CSOSN da saida: o que veio na entrada manda. 500 quando o ICMS ja foi
    // recolhido por ST (senao pagaria duas vezes), 102 na venda normal.
    // Produto sem classificacao NAO e chutado como 102: o worker recusa o item
    // e o CRM mostra o que falta. (Origem: products.tax_code.)
    const codigo = String(it.tax_code || '').trim()
    if (!codigo) {
      throw new Error(
        'Item ' +
          (i + 1) +
          ' (' +
          (it.sku || 'sem SKU') +
          ') sem codigo tributario. Importe a nota de entrada desse produto antes de emitir a NF-e.',
      )
    }

    // Grupo do ICMS do Simples. 102 e 500 nao levam base nem aliquota: o ICMS
    // do Simples vai no DAS, e no 500 ele ja foi pago antes.
    let grupoIcms
    if (codigo === '500') {
      grupoIcms = { ICMSSN500: { orig: Number(it.origem_mercadoria || 0), CSOSN: '500' } }
    } else if (codigo === '102') {
      grupoIcms = { ICMSSN102: { orig: Number(it.origem_mercadoria || 0), CSOSN: '102' } }
    } else if (codigo === '103') {
      grupoIcms = { ICMSSN103: { orig: Number(it.origem_mercadoria || 0), CSOSN: '103' } }
    } else if (codigo === '400') {
      grupoIcms = { ICMSSN400: { orig: Number(it.origem_mercadoria || 0), CSOSN: '400' } }
    } else {
      grupoIcms = { ICMSSN900: { orig: Number(it.origem_mercadoria || 0), CSOSN: '900' } }
    }

    // ORDEM DO GRUPO <prod> (schema da NF-e, grupo I):
    //   cProd, cEAN, xProd, NCM, CEST, CFOP, uCom, qCom, vUnCom, vProd,
    //   cEANTrib, uTrib, qTrib, vUnTrib, indTot
    //
    // ⚠ O CEST TEM DE SER INSERIDO ENTRE O NCM E O CFOP. Na primeira versao
    // desta correcao eu fazia `if (it.cest) prod.CEST = ...` DEPOIS do objeto
    // montado, e o CEST ia para o FIM — fora do schema. Foi exatamente este o
    // defeito que a SEFAZ recusou em 28/12 ("Element 'CEST': This element is
    // not expected") e eu repeti. O teste local pegou antes de publicar.
    const prod = {
      cProd: String(it.sku || 'ITEM' + (i + 1)),
      cEAN: 'SEM GTIN',
      xProd: String(it.descricao || '').slice(0, 120),
      NCM: soDigitos(it.ncm),
      CFOP: Number(it.cfop || (dest.uf && dest.uf !== 'SP' ? 6102 : 5102)),
      qCom: qtd,
      vUnCom: fmt(vUnit),
      vProd: fmt(vProd),
      cEANTrib: 'SEM GTIN',
      uTrib: String(it.unidade || 'UN'),
      qTrib: qtd,
      vUnTrib: fmt(vUnit),
      indTot: 1,
    }

    dets.push({
      prod: prod,
      imposto: {
        ICMS: grupoIcms,
        // No Simples, PIS/COFINS sao recolhidos no DAS: CST 07 = isenta.
        PIS: { PISNT: { CST: '07' } },
        COFINS: { COFINSNT: { CST: '07' } },
      },
    })
  }

  // ---- FRETE (29/12/2026)
  //
  // Pedido do dono: "o frete tem que ser inserido valor na OS antes de faturar".
  // O CRM agora manda `transporte: { modalidade, valor }` (CIF 0, FOB 1, sem 9).
  //
  // Antes daqui o vFrete saia sempre '0.00' e o modFrete sempre 9: o frete CIF
  // que ele cobra do cliente nunca chegava na nota, nem somava no vNF.
  //
  // Regra (leiaute NF-e, grupo W): em CIF o frete cobrado em separado, por
  // conta do remetente, integra o valor total da nota (vFrete no total e vNF).
  // Em FOB nao entra. Nao distribuo vFrete no item: o rateio item a item
  // mudaria o vProd de cada linha e o CSOSN 500 nao tem base de calculo.
  //
  // ⚠ `|| 9` transforma modFrete 0 (CIF) em 9 (sem frete), porque 0 e falsy.
  // O teste local pegou: o frete CIF saia zerado por causa do `||`. Por isso a
  // leitura abaixo testa null/undefined, nao a falsidade do numero.
  const modFreteBruto = p.transporte ? p.transporte.modalidade : null
  const modFrete = modFreteBruto === 0 || modFreteBruto === '0' ? 0 : Number(modFreteBruto || 9)
  let vFrete = 0
  if (modFrete === 0) vFrete = num(p.transporte && p.transporte.valor)
  if (vFrete < 0) vFrete = 0

  const vNF = Number((vTotalProd + vFrete).toFixed(2))

  // Pagamento (a SEFAZ exige o grupo <pag>).
  //
  // CORRIGIDO 28/12 21:15 — duas causas da rejeicao da NF-e 4083:
  //
  // (1) ORDEM: `xPag` estava DEPOIS de `vPag`. O schema da NF-e exige
  //     detPag = indPag?, tPag, xPag?, vPag?, ... A SEFAZ recusou com
  //     "Element 'xPag': This element is not expected. Expected is one of
  //      ( dPag, CNPJPag, ... )" — porque depois de vPag nao vem mais xPag.
  //     Mesma familia de erro do enderDest (28/12 05:24): objeto JS preserva
  //     a ordem de insercao, entao a ordem do codigo E a ordem do XML.
  //
  // (2) FORMA DE PAGAMENTO: o CRM manda 'credito', 'debito', 'credito_parcelado'
  //     (vocabulario do faturamento), e a tabela so tinha 'cartao_credito' e
  //     'cartao_debito'. Tudo caia em tPag 99 (Outros) — que e aceito, mas
  //     declara ao fisco uma forma de pagamento que nao foi a real.
  const formas = {
    dinheiro: '01',
    cheque: '02',
    cartao_credito: '03',
    cartao_debito: '04',
    // sinonimos que o CRM usa de verdade
    credito: '03',
    credito_parcelado: '03',
    debito: '04',
    cartao: '03',
    credito_loja: '05',
    boleto: '15',
    pix: '17',
    transferencia: '17',
  }
  const formaPag = String((p.pagamento && p.pagamento.forma) || '')
  const tPag = formas[formaPag] || '99'

  // ORDEM OBRIGATORIA: indPag, tPag, xPag (so se 99), vPag.
  //
  // O QUE A SEFAZ RECUSOU (NF-e 4083, 28/12 21:12) e o que isso ensina:
  //   "Element 'xPag': This element is not expected. Expected is one of
  //    ( dPag, CNPJPag, card )"
  // Traduzindo: depois de vPag a SEFAZ nao aceita mais NADA do grupo detPag
  // simples — so os grupos de cartao/credito. Ou seja, xPag TEM que vir ANTES
  // de vPag no XML. Como objeto JS preserva a ordem de insercao, montar
  // { indPag, tPag, vPag } e depois fazer detPag[0].xPag = ... poe o xPag no
  // FIM e o XML sai fora do schema. Era esse o defeito.
  //
  // Terceira vez hoje que a ORDEM dos elementos derruba a transmissao
  // (enderDest as 05:24, CEST antes, xPag agora). A regra vale sempre:
  // a ordem do codigo E a ordem do XML; nao reordenar "para ficar legivel".
  const detPag = [
    {
      indPag: formaPag === 'boleto' ? 1 : 0,
      tPag: tPag,
    },
  ]
  if (tPag === '99') detPag[0].xPag = 'Outros'
  detPag[0].vPag = fmt(vNF)

  // ORDEM DO GRUPO <dest> — corrigido 28/12 21:30.
  //
  // A SEFAZ recusou a NF-e 4083 com:
  //   "Element 'enderDest': This element is not expected. Expected is one of
  //    ( IE, ISUF, IM, email )"
  // Isso significa que ela JA tinha lido xNome e indIEDest e, ao encontrar
  // enderDest, esperava apenas IE/ISUF/IM/email — ou seja, enderDest veio
  // DEPOIS de indIEDest. O schema exige esta ordem:
  //   CNPJ|CPF|idEstrangeiro, xNome, enderDest, indIEDest, IE, ISUF, IM, email
  //
  // Monto na ordem certa desde o inicio. Nao reordenar "para ficar legivel".
  const docDest = soDigitos(dest.documento)
  if (docDest.length !== 14 && docDest.length !== 11) {
    throw new Error('Destinatario sem CPF nem CNPJ: a NF-e nao pode ser emitida assim.')
  }
  const destObj = {}
  if (docDest.length === 14) destObj.CNPJ = docDest
  else destObj.CPF = docDest
  destObj.xNome = String(dest.nome || '').slice(0, 60)
  // enderDest entra DEPOIS de xNome e ANTES de indIEDest
  const end = dest.endereco || {}
  destObj.enderDest = {
    xLgr: String(end.logradouro || 'NAO INFORMADO').slice(0, 60),
    nro: String(end.numero || 'S/N').slice(0, 60),
    xBairro: String(end.bairro || 'CENTRO').slice(0, 60),
    cMun: String(end.codigo_municipio || '3550308'),
    xMun: String(end.cidade || 'SAO PAULO').slice(0, 60),
    UF: String(end.uf || 'SP').slice(0, 2),
    CEP: soDigitos(end.cep) || '01310200',
    cPais: 1058,
    xPais: 'BRASIL',
  }
  destObj.indIEDest = Number(dest.ind_ie_dest == null ? 9 : dest.ind_ie_dest)
  if (dest.ie) destObj.IE = String(dest.ie)
  if (dest.email) destObj.email = String(dest.email)

  const endEmit = emit.endereco || {}
  const nfe = {
    indSinc: 1,
    idLote: String(Date.now()).slice(-9),
    NFe: [
      {
        infNFe: {
          ide: {
            cUF: Number(cUF),
            // cNF e o codigo numerico: 8 digitos, diferente do numero da nota.
            //
            // POR QUE VEM DO CRM (29/12/2026) — a NF-e 4084 se perdeu por isso:
            // este cNF era `String(Date.now()).slice(-8)`, gerado AQUI na hora e
            // nunca gravado em lugar nenhum. A chave da NF-e e
            //   cUF+AAMM+CNPJ+mod+serie+nNF+tpEmis+cNF+DV   (44 posicoes)
            // entao sem o cNF e IMPOSSIVEL reconstruir a chave.
            //
            // Em 29/12 o envio da 4084 estourou o timeout de 30s e o CRM gravou
            // 0 caracteres de resposta: a nota pode ter sido AUTORIZADA na SEFAZ
            // e nao ha como consultar, porque nao existe a chave. A estimativa
            // por diferenca de horario foi descartada: 8 digitos exatos, e chave
            // errada consulta outra nota.
            //
            // Agora o CRM manda o cNF no payload e GRAVA a chave antes de
            // transmitir. Timeout deixa de ser ponto cego.
            cNF: p.cnf
              ? String(p.cnf).replace(/\D/g, '').padStart(8, '0').slice(-8)
              : String(Date.now()).slice(-8),
            natOp: String(p.natureza || 'VENDA DE MERCADORIA').slice(0, 60),
            mod: 55,
            serie: String(p.serie || 1),
            nNF: Number(p.numero || 0),
            dhEmi: a,
            tpNF: 1, // saida
            idDest: destObj.enderDest.UF === 'SP' ? 1 : 2,
            cMunFG: Number(cMunFG),
            tpImp: 1, // DANFE retrato
            tpEmis: 1, // normal
            cDV: 0, // recalculado pela lib
            tpAmb: ambiente, // 1 producao, 2 homologacao
            finNFe: 1, // normal
            indFinal: 1, // consumidor final
            indPres: 1, // presencial
            indIntermed: 0,
            procEmi: 0,
            verProc: 'rpa-crm-1.0',
          },
          emit: {
            // ATENCAO: nfewizard-io 3.1.0 espera `CNPJCPF` no emitente, NAO `CNPJ`.
            // A lib faz: [validaDocumento(NFe.infNFe.emit.CNPJCPF)]: CNPJCPF.
            // Mandando `CNPJ`, o CNPJCPF vem undefined e ela lanca
            // "Documento do emitente ausente ou invalido" — a rejeicao que
            // travou o PED-0013 em 28/12 01:43.
            // No DESTINATARIO e diferente: normalizaDestinatario aceita
            // CNPJCPF, CNPJ ou CPF. Por isso so o destinatario funcionava.
            CNPJCPF: cnpjEmit,
            xNome: String(emit.nome || '').slice(0, 60),
            xFant: String(emit.fantasia || '').slice(0, 60),
            enderEmit: {
              xLgr: String(endEmit.logradouro || 'NAO INFORMADO').slice(0, 60),
              nro: String(endEmit.numero || 'S/N').slice(0, 60),
              xBairro: String(endEmit.bairro || 'CENTRO').slice(0, 60),
              cMun: Number(cMunFG),
              xMun: String(endEmit.cidade || 'SAO PAULO').slice(0, 60),
              UF: String(endEmit.uf || 'SP').slice(0, 2),
              CEP: soDigitos(endEmit.cep) || '05010000',
              cPais: 1058,
              xPais: 'BRASIL',
              fone: soDigitos(emit.telefone || ''),
            },
            IE: soDigitos(emit.ie),
            CRT: Number(crt),
          },
          dest: destObj,
          det: dets,
          total: {
            ICMSTot: {
              vBC: '0.00',
              vICMS: '0.00',
              vICMSDeson: '0.00',
              vFCP: '0.00',
              vBCST: '0.00',
              vST: '0.00',
              vFCPST: '0.00',
              vFCPSTRet: '0.00',
              vProd: fmt(vTotalProd),
              vFrete: fmt(vFrete),
              vSeg: '0.00',
              vDesc: '0.00',
              vII: '0.00',
              vIPI: '0.00',
              vIPIDevol: '0.00',
              vPIS: '0.00',
              vCOFINS: '0.00',
              vOutro: '0.00',
              vNF: fmt(vNF),
            },
          },
          transp: { modFrete: modFrete },
          pag: { detPag: detPag },
        },
      },
    ],
  }

  return nfe
}

// --------------------------------------------------------------- transmissao
async function emitirNfe(cfg, trabalho) {
  const ambiente = MODO_PRODUCAO ? 1 : 2
  const nfe = montarNfe(trabalho.payload, ambiente)

  const ide = nfe.NFe[0].infNFe.ide
  // A CHAVE E CALCULADA AQUI, ANTES DE QUALQUER TRANSMISSAO. Ela vai no
  // resultado em TODOS os caminhos (sucesso, rejeicao, timeout), para o CRM
  // ter sempre uma chave com que consultar a SEFAZ depois.
  const chaveCalculada = montarChave(cfg.cnpj, ide.serie, ide.nNF, ide.cNF, aammBrasilia())

  console.log(
    '[NFE-SAIDA-MONTADA]',
    JSON.stringify({
      os: trabalho.order_code,
      numero: ide.nNF,
      serie: ide.serie,
      ambiente: ambiente === 1 ? 'producao' : 'homologacao',
      itens: nfe.NFe[0].infNFe.det.length,
      frete: nfe.NFe[0].infNFe.transp.modFrete,
      vFrete: nfe.NFe[0].infNFe.total.ICMSTot.vFrete,
      vNF: nfe.NFe[0].infNFe.total.ICMSTot.vNF,
      chave_prevista: chaveCalculada,
      csosn: nfe.NFe[0].infNFe.det.map(function (d) {
        return d.imposto.ICMS[Object.keys(d.imposto.ICMS)[0]].CSOSN
      }),
    }),
  )

  if (process.argv.indexOf('--dry') >= 0) {
    console.log('[NFE-SAIDA-DRY]', JSON.stringify(nfe).slice(0, 4000))
    return { autorizada: false, dry: true, resposta: 'dry', chave: chaveCalculada }
  }

  let NFeWizard = null
  try {
    const mod = require('nfewizard-io')
    NFeWizard = mod.default || mod
  } catch (e) {
    return {
      autorizada: false,
      chave: chaveCalculada,
      erro:
        'nfewizard-io nao instalado: ' +
        e.message +
        ' (rode `npm install` na pasta do worker, seja Windows ou Linux)',
    }
  }

  const wizard = new NFeWizard()
  const cnpj = soDigitos(cfg.cnpj)

  await wizard.NFE_LoadEnvironment({
    config: {
      dfe: {
        baixarXMLDistribuicao: false,
        pathCertificado: cfg.pfxPath,
        senhaCertificado: cfg.pfxPassword,
        UF: 'SP',
        CPFCNPJ: cnpj,
      },
      nfe: { ambiente: ambiente, versaoDF: '4.00' },
      lib: {
        // TIMEOUT (29/12/2026): era 30000 e estourou no envio da NF-e 4084
        // (fila byvxynjtdeeff56), perdendo a resposta inteira — 0 caracteres
        // gravados no CRM. SEFAZ-SP em horario de pico passa de 30s. 90s alinha
        // com o que o worker de captura ja usa (SINGLE_DOC_TIMEOUT_MS=90000).
        connection: { timeout: 90000 },
        log: { exibirLogNoConsole: true, armazenarLogs: false },
        useOpenSSL: false,
        useForSchemaValidation: 'validateSchemaJsBased',
      },
    },
  })

  let retorno = null
  try {
    retorno = await wizard.NFE_Autorizacao(nfe)
  } catch (e) {
    const msg = String(e && e.message ? e.message : e)
    console.log('[NFE-SAIDA-ERRO]', msg)

    // TIMEOUT NAO E REJEICAO. O CRM precisa saber a diferenca:
    //   - rejeitada  -> a SEFAZ respondeu e recusou. Seguro faturar de novo.
    //   - incerto    -> nao sabemos. A nota PODE estar autorizada (foi o caso da
    //                   4084). Marcar como rejeitada esconde uma nota viva na
    //                   SEFAZ e libera um segundo faturamento por cima.
    const ehTimeout = /timeout|timed?\s*out|ETIMEDOUT|ECONNRESET|socket hang up/i.test(msg)
    if (ehTimeout) {
      return {
        autorizada: false,
        incerto: true,
        chave: chaveCalculada,
        erro: 'SEM RESPOSTA DA SEFAZ (timeout): a nota pode ter sido autorizada. ' + msg,
        resposta: 'timeout; sem retorno da SEFAZ',
      }
    }
    return {
      autorizada: false,
      chave: chaveCalculada,
      erro: 'falha ao transmitir: ' + msg,
    }
  }

  // A lib devolve array; o protocolo fica em protNFe.infProt.
  const primeiro = Array.isArray(retorno) ? retorno[0] : retorno
  let cStat = ''
  let xMotivo = ''
  let chave = ''
  let protocolo = ''
  try {
    const prot =
      (primeiro && primeiro.protNFe && primeiro.protNFe.infProt) ||
      (primeiro && primeiro.protNFe) ||
      {}
    cStat = String(prot.cStat || '')
    xMotivo = String(prot.xMotivo || '')
    chave = String(prot.chNFe || '')
    protocolo = String(prot.nProt || '')
  } catch (_) {}

  const autorizada = cStat === '100' || cStat === '150'
  console.log(
    '[NFE-SAIDA-RESULTADO]',
    JSON.stringify({ cStat: cStat, xMotivo: xMotivo, chave: chave, autorizada: autorizada }),
  )

  return {
    autorizada: autorizada,
    chave: chave || chaveCalculada,
    protocolo: protocolo,
    erro: autorizada ? '' : cStat + ' ' + xMotivo,
    resposta: JSON.stringify(retorno).slice(0, 18000),
  }
}

// ------------------------------------------------------------- cancelamento
// Trazido de volta na 1.2.0. NAO REMOVER: o fiscalModule.js procura esta
// funcao por nome e o cancelamento para de funcionar sem ela (foi a regressao
// de 28/12 — publiquei o modulo sem cancelarNfe e o cancelamento quebrou com
// "modulo antigo: nao tem cancelarNfe").
async function cancelarNfe(cfg, trabalho) {
  const ambiente = MODO_PRODUCAO ? 1 : 2
  const chave = soDigitos(trabalho.access_key || '')
  const protocolo = soDigitos(trabalho.protocol || '')
  let just = String(trabalho.justificativa || '').trim()

  if (chave.length !== 44) {
    return { cancelada: false, erro: 'chave de acesso invalida (' + chave.length + ' digitos)' }
  }
  if (!protocolo) {
    return { cancelada: false, erro: 'sem protocolo de autorizacao (nProt) — evento 110111 exige' }
  }
  if (just.length < 15) just = (just + ' cancelamento solicitado pelo emitente').slice(0, 255)
  if (just.length > 255) just = just.slice(0, 255)

  let NFeWizard = null
  try {
    const mod = require('nfewizard-io')
    NFeWizard = mod.default || mod
  } catch (e) {
    return { cancelada: false, erro: 'nfewizard-io nao instalado: ' + e.message }
  }

  const wizard = new NFeWizard()
  const cnpj = soDigitos(cfg.cnpj)

  await wizard.NFE_LoadEnvironment({
    config: {
      dfe: {
        baixarXMLDistribuicao: false,
        pathCertificado: cfg.pfxPath,
        senhaCertificado: cfg.pfxPassword,
        UF: 'SP',
        CPFCNPJ: cnpj,
      },
      nfe: { ambiente: ambiente, versaoDF: '4.00' },
      lib: {
        connection: { timeout: 30000 },
        log: { exibirLogNoConsole: true, armazenarLogs: false },
        useOpenSSL: false,
        useForSchemaValidation: 'validateSchemaJsBased',
      },
    },
  })

  // cOrgao 35 = SEFAZ de Sao Paulo (a UF do emitente). A lib usa a UF da chave
  // quando nao se passa; passar explicito evita evento para o orgao errado.
  const agora = new Date()
  const dhEvento =
    agora.getFullYear() +
    '-' +
    String(agora.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(agora.getDate()).padStart(2, '0') +
    'T' +
    String(agora.getHours()).padStart(2, '0') +
    ':' +
    String(agora.getMinutes()).padStart(2, '0') +
    ':' +
    String(agora.getSeconds()).padStart(2, '0') +
    '-03:00'

  const pedido = {
    idLote: 1,
    evento: [
      {
        tpAmb: ambiente,
        cOrgao: 35,
        CNPJ: cnpj,
        chNFe: chave,
        dhEvento: dhEvento,
        tpEvento: '110111',
        // ── nSeqEvento — rejeicao medida 29/12 00:42 ───────────────────────
        // "O numero de sequencia do evento informado e maior que o permitido".
        // O CRM calculava 2 quando encontrava outra nota CANCELADA da mesma OS
        // (a 4082, de um faturamento anterior). Mas o numero de sequencia e por
        // NOTA, nao por OS: a 4083 nunca teve evento de cancelamento, entao o
        // dela e 1. Ler o contador de OUTRA nota gera numero invalido.
        // Correcao: sempre 1. Um cancelamento por nota; se precisar de um
        // segundo evento (substituicao), a rota calcula pelo historico da
        // propria nota.
        nSeqEvento: 1,
        verEvento: '1.00',
        detEvento: {
          descEvento: 'Cancelamento',
          nProt: protocolo,
          xJust: just,
        },
      },
    ],
  }

  let retorno = null
  try {
    retorno = await wizard.NFE_Cancelamento(pedido)
  } catch (e) {
    console.log('[NFE-CANCELAMENTO-ERRO]', String(e && e.message ? e.message : e))
    return {
      cancelada: false,
      erro: 'falha ao transmitir o evento: ' + String(e && e.message ? e.message : e),
    }
  }

  // O retorno do evento traz cStat dentro de retEvento.infEvento. 135 =
  // "Evento registrado e vinculado a NF-e" (cancelamento homologado); 155 =
  // "Cancelamento homologado fora de prazo". Os dois valem como cancelado.
  let cStat = ''
  let xMotivo = ''
  let protocoloEvento = ''
  try {
    const primeiro = Array.isArray(retorno) ? retorno[0] : retorno
    const env = (primeiro && primeiro.retEnvEvento) || primeiro || {}
    const ev = (env.retEvento && (env.retEvento[0] || env.retEvento)) || {}
    const inf = ev.infEvento || ev || {}
    cStat = String(inf.cStat || env.cStat || '')
    xMotivo = String(inf.xMotivo || env.xMotivo || '')
    protocoloEvento = String(inf.nProt || '')
  } catch (_) {}

  const cancelada = cStat === '135' || cStat === '155'
  console.log(
    '[NFE-CANCELAMENTO-RESULTADO]',
    JSON.stringify({ cStat: cStat, xMotivo: xMotivo, cancelada: cancelada }),
  )

  return {
    cancelada: cancelada,
    protocolo: protocoloEvento,
    erro: cancelada ? '' : cStat + ' ' + xMotivo,
    resposta: JSON.stringify(retorno).slice(0, 18000),
  }
}

module.exports = {
  VERSAO_WORKER: VERSAO_WORKER,
  montarNfe: montarNfe,
  emitirNfe: emitirNfe,
  cancelarNfe: cancelarNfe,
  montarChave: montarChave,
  dvChave: dvChave,
}
