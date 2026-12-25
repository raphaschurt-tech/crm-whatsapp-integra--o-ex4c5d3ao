// 0275 — NBS por servico: conserto de veiculo rodoviario motorizado.
//
// NOTA DE NUMERACAO (25/12): escrito como 0274 na arvore, o banco registrou
// como 0275. Renomeado para casar com o banco (ver comentario em 0274).
//
// PEDIDO DO RAPHAEL (24/12/2026): "vamos focar no codigo para conseguirmos
// resolver isso e seguir em diante... traga cada codigo sugerido para cada
// servico existente em uma lista".
//
// FONTE (conferida em 24/12/2026, nao e de memoria):
//  - Anexo B da NFS-e (lista oficial NBS 2.0, v1.01): o item 1.2001.31.10
//    "Servicos de manutencao e reparacao de veiculos rodoviarios motorizados"
//    tem cNBS 120013110. gov.br/nfse > Biblioteca > Documentacao tecnica.
//  - Anexo VIII (tabela de correlacao v1.02.00, vigencia 07/12/2026): o NBS
//    1.2001.31.10 e aceito com o codigo de tributacao nacional 14.01.01,
//    cIndOp 050101 (IBS no municipio do prestador) ou 050102 (IBS no municipio
//    da prestacao) e cClassTrib 000001 (CST 000, tributacao integral).
//  - NEBS do 1.2001.31.10 lista expressamente: regulagem de motores, reparacao
//    e ajuste de direcao, reparacao da suspensao, reparacao e ajuste dos freios.
//    Ou seja: alinhamento, balanceamento, freio, suspensao, amortecedor, pivo,
//    terminal de direcao e bandeja caem todos neste mesmo codigo.
//
// O QUE ESTA MIGRATION FAZ
//  1. Corrige o NBS dos 12 servicos do CRM, hoje todos com 120013900.
//  2. Corrige settings.fiscal_nbs.
//     Junto com a correcao no hook fiscal_enfileirar_completo.js, a partir de
//     agora o NBS do SERVICO da linha da OS e o que vai no cNBS.
//
// O QUE ELA NAO FAZ
//  - Nao mexe em ISS. No Simples Nacional o ISS NAO se destaca nota a nota:
//    e apurado no PGDAS-D e pago dentro do DAS (FAQ do Portal da NFS-e, item
//    20.2; regras E1302/E1307 bloqueiam o campo para opSimpNac=3). Os servicos
//    com iss_percent = 0 estao CORRETOS.
//  - Nao define codigo municipal. Na NFS-e NACIONAL o campo nao existe: a DPS
//    leva cTribNac (6 digitos) e cNBS (9). O codigo municipal 07455 de Sao
//    Paulo e da nota paulistana antiga, nao do emissor nacional.
//  - Nao emite nada.
migrate(
  (app) => {
    const NBS_CONSERTO_VEICULO = '120013110'

    // Mapa nome do servico -> NBS. Todos os 12 sao conserto/manutencao de
    // veiculo rodoviario motorizado.
    const mapa = {
      alinhamento: NBS_CONSERTO_VEICULO,
      balanceamento: NBS_CONSERTO_VEICULO,
      'diagnostico / avaliacao': NBS_CONSERTO_VEICULO,
      'montagem de bandeja completa': NBS_CONSERTO_VEICULO,
      'troca de amortecedor': NBS_CONSERTO_VEICULO,
      'troca de bucha de bandeja': NBS_CONSERTO_VEICULO,
      'troca de coxim de amortecedor': NBS_CONSERTO_VEICULO,
      'troca de disco de freio': NBS_CONSERTO_VEICULO,
      'troca de pastilha de freio': NBS_CONSERTO_VEICULO,
      'troca de pivo de suspensao': NBS_CONSERTO_VEICULO,
      'troca de terminal de direcao': NBS_CONSERTO_VEICULO,
      'servico de torno / usinagem': NBS_CONSERTO_VEICULO,
    }

    let atualizados = 0
    let naoMapeados = []
    try {
      const servicos = app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < servicos.length; i++) {
        const s = servicos[i]
        const nome = String(s.getString('name') || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
        const alvo = mapa[nome]
        if (!alvo) {
          naoMapeados.push(s.getString('name'))
          continue
        }
        if (s.getString('nbs_code') !== alvo) {
          s.set('nbs_code', alvo)
          try {
            app.save(s)
            atualizados++
          } catch (err) {
            console.log('[0275-ERR] servico ' + nome + ': ' + String(err).slice(0, 120))
          }
        }
      }
    } catch (err) {
      console.log('[0275-ERR] listar servicos: ' + String(err).slice(0, 160))
    }

    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_nbs', NBS_CONSERTO_VEICULO)
      app.save(st)
    } catch (err) {
      console.log('[0275-ERR] settings.fiscal_nbs: ' + String(err).slice(0, 160))
    }

    console.log(
      '[0275-RESUMO] nbs=' +
        NBS_CONSERTO_VEICULO +
        ' atualizados=' +
        atualizados +
        ' nao_mapeados=[' +
        naoMapeados.join(', ') +
        ']',
    )
  },
  (app) => {
    try {
      const servicos = app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < servicos.length; i++) {
        servicos[i].set('nbs_code', '120013900')
        app.save(servicos[i])
      }
    } catch (_) {}
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      st.set('fiscal_nbs', '120013900')
      app.save(st)
    } catch (_) {}
  },
)
