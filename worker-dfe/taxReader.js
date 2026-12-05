// Leitura tributaria do XML de entrada (NF-e de fornecedor)
//
// Regra do Raphael (05/12): o CSOSN da nossa SAIDA tem que acompanhar o que o
// fornecedor mandou na entrada. Se o item veio com ICMS ja recolhido por
// substituicao tributaria (ST), a nossa venda e 500 — senao a receita entra no
// DAS de novo e ele paga imposto duas vezes. Se veio sem ST, e 102.
//
// O codigo tributario NUNCA e chutado: quem diz e o XML, item por item.
// Nota que nao traz o grupo (fornecedor Simples que omitiu) fica como
// "desconhecido" e NAO altera o cadastro.

function soNum(s) {
  return String(s == null ? '' : s).replace(/[^0-9]/g, '')
}

// Extrai o primeiro bloco <tag>...</tag> do texto.
function bloco(xml, tag) {
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>')
  const m = String(xml || '').match(re)
  return m ? m[1] : ''
}

// Le a tributacao de um item (<det>).
// Devolve { tem_st, codigo, origem, cst, csosn, cfop, cest }
function lerTributacaoDoDet(detXml) {
  const det = String(detXml || '')
  const icms = bloco(det, 'ICMS')
  const cfop = soNum(bloco(det, 'CFOP')).slice(0, 4)

  // CSOSN = empresa do Simples (CRT 1 e 4). CST = regime normal (CRT 2 e 3).
  let csosn = ''
  let cst = ''
  if (icms) {
    // O grupo do ICMS tem nome variavel (ICMS00, ICMS102, ICMSSN102...).
    // Por isso procura-se a tag pelo sufixo em qualquer subgrupo.
    const mCsosn = icms.match(/<CSOSN>\s*(\d{3})\s*<\/CSOSN>/)
    if (mCsosn) csosn = mCsosn[1]
    const mCst = icms.match(/<CST>\s*(\d{2,3})\s*<\/CST>/)
    if (mCst) cst = mCst[1]
  }

  const cest = soNum(bloco(det, 'CEST')).slice(0, 7)

  // CSOSN de ST: 201, 202, 203 (cobranca pelo emitente) e 500 (ICMS ja
  // cobrado antes por ST ou antecipacao). 500 e o caso da revenda: o imposto
  // foi pago na fabrica e o nosso DAS nao pode cobrar de novo.
  const csosnSt = ['201', '202', '203', '500']
  // CST de ST no regime normal: 10 (com ST), 60 (ja retido), 70 (reducao+ST)
  const cstSt = ['10', '60', '70']

  let temSt = false
  let codigo = ''
  let origem = ''

  if (csosn) {
    temSt = csosnSt.indexOf(csosn) >= 0
    codigo = csosn
    origem = 'csosn'
  } else if (cst) {
    temSt = cstSt.indexOf(cst) >= 0
    codigo = cst
    origem = 'cst'
  } else {
    // Sem grupo de ICMS legivel: nao afirma nada.
    return {
      tem_st: null,
      codigo: '',
      origem: 'ausente',
      cst: cst,
      csosn: csosn,
      cfop: cfop,
      cest: cest,
    }
  }

  return {
    tem_st: temSt,
    codigo: codigo,
    origem: origem,
    cst: cst,
    csosn: csosn,
    cfop: cfop,
    cest: cest,
  }
}

// Aplica a leitura num array de itens crus da nota, devolvendo o mesmo array
// com dois campos a mais em cada item: tax_code e has_st.
function anotarItens(itens, xmlCompleto) {
  const lista = Array.isArray(itens) ? itens : []
  const dets = String(xmlCompleto || '').match(/<det\b[\s\S]*?<\/det>/g) || []

  return lista.map(function (item, i) {
    // O XML preserva a ordem dos <det>. Se as contagens divergirem, casa pelo
    // numero do item; se ainda assim falhar, procura pelo cProd.
    let det = dets[i] || ''
    if (!det && item && item.cProd) {
      for (let k = 0; k < dets.length; k++) {
        if (bloco(dets[k], 'cProd').trim() === String(item.cProd).trim()) {
          det = dets[k]
          break
        }
      }
    }
    const t = lerTributacaoDoDet(det)
    const saida = {}
    for (const k in item) saida[k] = item[k]
    saida.tax_code = t.codigo
    saida.tax_origin = t.origem
    saida.has_st = t.tem_st
    saida.cest = t.cest || item.cest || ''
    return saida
  })
}

// CSOSN de saida a partir do que veio na entrada.
// ST na entrada => 500 na saida. Sem ST => 102 (venda normal do Simples).
function csosnDeSaida(temSt) {
  if (temSt === true) return '500'
  if (temSt === false) return '102'
  return ''
}

module.exports = {
  lerTributacaoDoDet: lerTributacaoDoDet,
  anotarItens: anotarItens,
  csosnDeSaida: csosnDeSaida,
}
