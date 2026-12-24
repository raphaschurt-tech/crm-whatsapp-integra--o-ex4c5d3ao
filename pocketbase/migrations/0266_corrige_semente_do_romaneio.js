/// <reference path="../pb_data/types.d.ts" />
// 0266 — corrige a semente do ROMANEIO que a 0265 não conseguiu gravar.
//
// O que aconteceu: na 0265 os campos `romaneio_last`/`romaneio_next` foram
// adicionados à coleção settings e o MESMO record (carregado antes da alteração)
// tentou receber o valor. O record velho não conhece os campos novos e o set
// não chegou ao banco — resultado: os dois campos ficaram em 0 e a numeração do
// romaneio se perdeu na virada.
//
// Aqui os campos são criados (se não existirem), a coleção é salva e SÓ DEPOIS o
// record é carregado de novo para receber o valor. Idempotente e sem regressão:
// nunca puxa o número para trás.
//
// Recado do Raphael (24/12/2026): "ROMANEIO (documento SEM nota fiscal): último
// ROM-821, de 17/12/2026. Romaneio não tem chave de acesso, não se manifesta e
// não entra na numeração fiscal."
migrate(
  (app) => {
    const SEMENTE_ROMANEIO = 821

    // 1. garante os campos e SALVA a coleção antes de qualquer leitura.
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
      console.log('[0266] ERRO nos campos: ' + String(e))
      return
    }

    // 2. agora sim, record novo, já com os campos.
    let st = null
    try {
      const lista = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0) st = lista[0]
    } catch (e) {
      console.log('[0266] ERRO ao ler settings: ' + String(e))
    }
    if (!st) {
      console.log('[0266] settings vazio — semente do romaneio NAO gravada')
      return
    }

    const antes = Number(st.get('romaneio_last') || 0)
    if (antes < SEMENTE_ROMANEIO) {
      st.set('romaneio_last', SEMENTE_ROMANEIO)
      if (Number(st.get('romaneio_next') || 0) < SEMENTE_ROMANEIO + 1)
        st.set('romaneio_next', SEMENTE_ROMANEIO + 1)
      try {
        app.save(st)
      } catch (e) {
        console.log('[0266] ERRO ao gravar: ' + String(e))
        return
      }
    }

    // 3. relê para confirmar de verdade (não confia no objeto em memória).
    let confirmado = { last: 0, next: 0 }
    try {
      const l = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (l && l.length > 0)
        confirmado = {
          last: Number(l[0].get('romaneio_last') || 0),
          next: Number(l[0].get('romaneio_next') || 0),
        }
    } catch (_) {}

    console.log(
      '[0266] ROMANEIO ' +
        JSON.stringify({
          antes: antes,
          gravado: SEMENTE_ROMANEIO,
          confirmado_last: confirmado.last,
          confirmado_next: confirmado.next,
          fiscal: false,
        }),
    )
  },
  (app) => {},
)
