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

const path = require('path')
const fs = require('fs')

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

// ---------------------------------------------------------------- montagem
// payload esperado (vem do CRM):
// {
//   numero, serie,
//   natureza,                    // "VENDA DE MERCADORIA"
//   emitente: { cnpj, nome, fantasia, ie, crt, endereco:{...}, fone },
//   destinatario: { documento, nome, ie, ind_ie_dest, endereco:{...}, email },
//   itens: [{ sku, descricao, ncm, cest, cfop, unidade, quantidade,
//             valor_unitario, tax_code, tem_st }],
//   pagamento: { forma, valor, parcelas: [{vencimento, valor}] },
//   transporte: { modalidade } | 9 = sem frete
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

    const prod = {
      cProd: String(it.sku || 'ITEM' + (i + 1)),
      cEAN: 'SEM GTIN',
      xProd: String(it.descricao || '').slice(0, 120),
      NCM: soDigitos(it.ncm),
      CFOP: Number(it.cfop || (dest.uf && dest.uf !== 'SP' ? 6102 : 5102)),
      uCom: String(it.unidade || 'UN'),
      qCom: qtd,
      vUnCom: fmt(vUnit),
      vProd: fmt(vProd),
      cEANTrib: 'SEM GTIN',
      uTrib: String(it.unidade || 'UN'),
      qTrib: qtd,
      vUnTrib: fmt(vUnit),
      indTot: 1,
    }
    if (it.cest) prod.CEST = soDigitos(it.cest)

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

  const vNF = vTotalProd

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
  // O codigo montava { xNome, indIEDest } e so depois atribuia CNPJ/CPF e
  // enderDest — os dois ultimos, no fim. Por isso o documento saia como
  // xNome, indIEDest, CPF, enderDest... e o enderDest caia fora de lugar.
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
            cNF: String(Date.now()).slice(-8),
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
              vFrete: '0.00',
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
          transp: { modFrete: Number((p.transporte && p.transporte.modalidade) || 9) },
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

  console.log(
    '[NFE-SAIDA-MONTADA]',
    JSON.stringify({
      os: trabalho.order_code,
      numero: nfe.NFe[0].infNFe.ide.nNF,
      serie: nfe.NFe[0].infNFe.ide.serie,
      ambiente: ambiente === 1 ? 'producao' : 'homologacao',
      itens: nfe.NFe[0].infNFe.det.length,
      csosn: nfe.NFe[0].infNFe.det.map(function (d) {
        return d.imposto.ICMS[Object.keys(d.imposto.ICMS)[0]].CSOSN
      }),
    }),
  )

  if (process.argv.indexOf('--dry') >= 0) {
    console.log('[NFE-SAIDA-DRY]', JSON.stringify(nfe).slice(0, 4000))
    return { autorizada: false, dry: true, resposta: 'dry' }
  }

  let NFeWizard = null
  try {
    const mod = require('nfewizard-io')
    NFeWizard = mod.default || mod
  } catch (e) {
    return {
      autorizada: false,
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
        connection: { timeout: 30000 },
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
    console.log('[NFE-SAIDA-ERRO]', String(e && e.message ? e.message : e))
    return {
      autorizada: false,
      erro: 'falha ao transmitir: ' + String(e && e.message ? e.message : e),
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
    chave: chave,
    protocolo: protocolo,
    erro: autorizada ? '' : cStat + ' ' + xMotivo,
    resposta: JSON.stringify(retorno).slice(0, 18000),
  }
}

module.exports = {
  montarNfe: montarNfe,
  emitirNfe: emitirNfe,
}
