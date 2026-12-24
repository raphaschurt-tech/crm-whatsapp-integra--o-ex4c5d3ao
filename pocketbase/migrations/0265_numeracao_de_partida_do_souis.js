/// <reference path="../pb_data/types.d.ts" />
// 0265 — NUMERAÇÃO DE PARTIDA (virada do SOU.IS) — recado do Raphael 24/12/2026
//
// Recado dele, literal:
//   "NOTA DE SERVIÇO (RPS / NFS-e): a última autorizada é a RPS-3, de 26/11/2026."
//   "NOTA DE PRODUTO (NF-e, série 1): a última autorizada é a 4081, de 17/12/2026
//    (na tela do SOU.IS aparece como '1-4081'). A próxima é a 4082."
//   "ROMANEIO (documento SEM nota fiscal): último ROM-821, de 17/12/2026.
//    Romaneio não tem chave de acesso, não se manifesta e não entra na numeração
//    fiscal."
//
// O que este arquivo faz: grava a SEMENTE. É a única coisa da virada fiscal que
// não depende do Raphael nem do SOU.IS ligado.
//
// Por que é uma migration e não um clique na rota /fiscal/definir-numeracao:
//   • a rota exige sessão de admin; a migration roda no deploy, vale para preview
//     e produção e fica registrada no histórico do banco (reproduzível);
//   • o valor precisa estar certo ANTES de qualquer nota entrar na fila.
//
// REGRAS QUE VALEM PARA O NÚMERO (estão no desenho da 0214 e no hook
// fiscal_enfileirar_completo.js):
//   • o número de uma nota nova = maior entre (semente + 1) e (maior número
//     não-rejeitado da fila + 1) — rejeitada não ocupa número, devolve;
//   • série de teste (série 2) não consome a numeração de produção;
//   • depois desta semente, quem conta é o CRM. A SOU.IS não volta a emitir:
//     a contagem é uma só e é handoff.
//
// IDEMPOTENTE: nunca puxa a numeração para trás. Se o valor já estiver igual ou
// maior que a semente, não toca e só registra no log.
migrate(
  (app) => {
    const SEMENTE_NFE = 4081 // última autorizada no SOU.IS, 17/12/2026 ("1-4081")
    const SEMENTE_NFSE = 3 // última RPS autorizada, 26/11/2026 (RPS-3)
    const SEMENTE_ROMANEIO = 821 // último ROM-821, 17/12/2026 — NÃO é fiscal

    let st = null
    try {
      const lista = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) st = lista[0]
    } catch (e) {
      console.log('[0265] ERRO ao ler settings: ' + String(e))
    }
    if (!st) {
      console.log('[0265] settings vazio — semente NAO gravada')
      return
    }

    // ---------------------------------------------- 1. campos do romaneio
    // Romaneio não entra na numeração fiscal (sem chave, sem manifestação), mas o
    // número dele não pode se perder na virada: fica guardado aqui, só informativo.
    try {
      const col = app.findCollectionByNameOrId('settings')
      let mudou = false
      if (!col.fields.getByName('romaneio_last')) {
        col.fields.add(
          new NumberField({ name: 'romaneio_last', required: false, min: 0, onlyInt: true }),
        )
        mudou = true
      }
      if (!col.fields.getByName('romaneio_next')) {
        col.fields.add(
          new NumberField({ name: 'romaneio_next', required: false, min: 0, onlyInt: true }),
        )
        mudou = true
      }
      if (mudou) app.save(col)
    } catch (e) {
      console.log('[0265] ERRO nos campos do romaneio: ' + String(e))
    }

    // ------------------------------------------------- 2. semente da NF-e
    const antesNfe = Number(st.get('fiscal_nfe_last_souis') || 0)
    const antesNfeProx = Number(st.get('fiscal_next_nfe') || 0)
    if (antesNfe < SEMENTE_NFE) {
      st.set('fiscal_nfe_last_souis', SEMENTE_NFE)
      if (antesNfeProx < SEMENTE_NFE + 1) st.set('fiscal_next_nfe', SEMENTE_NFE + 1)
    }
    if (!String(st.getString('fiscal_nfe_serie') || '').trim()) st.set('fiscal_nfe_serie', '1')

    // ------------------------------------------------ 3. semente da NFS-e
    const antesNfse = Number(st.get('fiscal_nfse_last_souis') || 0)
    const antesNfseProx = Number(st.get('fiscal_next_nfse') || 0)
    if (antesNfse < SEMENTE_NFSE) {
      st.set('fiscal_nfse_last_souis', SEMENTE_NFSE)
      if (antesNfseProx < SEMENTE_NFSE + 1) st.set('fiscal_next_nfse', SEMENTE_NFSE + 1)
    }
    // A série do RPS não veio no recado. Mantém a que estiver; se estiver vazia,
    // assume 1 e deixa isso escrito no log para conferência com a contabilidade.
    let serieNfseAssumida = false
    if (!String(st.getString('fiscal_nfse_serie') || '').trim()) {
      st.set('fiscal_nfse_serie', '1')
      serieNfseAssumida = true
    }

    // -------------------------------------------------- 4. semente do romaneio
    const antesRom = Number(st.get('romaneio_last') || 0)
    if (antesRom < SEMENTE_ROMANEIO) {
      st.set('romaneio_last', SEMENTE_ROMANEIO)
      if (Number(st.get('romaneio_next') || 0) < SEMENTE_ROMANEIO + 1)
        st.set('romaneio_next', SEMENTE_ROMANEIO + 1)
    }

    try {
      app.save(st)
    } catch (e) {
      console.log('[0265] ERRO ao gravar a semente: ' + String(e))
      return
    }

    console.log(
      '[0265] SEMENTE GRAVADA ' +
        JSON.stringify({
          nfe: {
            antes: antesNfe,
            agora_ultimo_souis: Number(st.get('fiscal_nfe_last_souis') || 0),
            proximo: Number(st.get('fiscal_next_nfe') || 0),
            serie: String(st.getString('fiscal_nfe_serie') || ''),
          },
          nfse: {
            antes: antesNfse,
            agora_ultimo_souis: Number(st.get('fiscal_nfse_last_souis') || 0),
            proximo: Number(st.get('fiscal_next_nfse') || 0),
            serie: String(st.getString('fiscal_nfse_serie') || ''),
            serie_assumida: serieNfseAssumida,
          },
          romaneio: {
            antes: antesRom,
            agora_ultimo: Number(st.get('romaneio_last') || 0),
            proximo: Number(st.get('romaneio_next') || 0),
            fiscal: false,
          },
          ambiente: String(st.getString('fiscal_environment') || ''),
          emissao_liberada: Boolean(st.getBool('fiscal_live_enabled')),
        }),
    )
  },
  (app) => {
    // Desfazer a semente não devolve número já emitido — só limpa os campos.
    // Os dois do romaneio são removidos junto porque nasceram aqui.
    try {
      const lista = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) {
        const st = lista[0]
        st.set('fiscal_nfe_last_souis', 0)
        st.set('fiscal_nfe_serie', '')
        st.set('fiscal_next_nfe', 0)
        st.set('fiscal_nfse_last_souis', 0)
        st.set('fiscal_nfse_serie', '')
        st.set('fiscal_next_nfse', 0)
        st.set('romaneio_last', 0)
        st.set('romaneio_next', 0)
        app.save(st)
      }
    } catch (_) {}
  },
)
