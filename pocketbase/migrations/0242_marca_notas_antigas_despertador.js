/// <reference path="../pb_data/types.d.ts" />
// 0242 — marca as 41 notas JÁ existentes para o despertador não processar em massa
//
// O despertador do Almoxarifado (almoxarifado_despertador.js) pega as notas de
// `nfe_processed` que ainda não têm `almoxarifado_em`. Quando ele sobe, existem
// 41 notas antigas com esse campo vazio — e ele rodaria o agente em todas, uma
// por minuto, mexendo em `products` sem o Raphael ter autorizado.
//
// Regra dele: carga retroativa em massa NÃO é para rodar sozinha. Então estas
// 41 ficam marcadas como `ignorado_carga`. A partir de agora, nota NOVA (a da
// semana passada, que vai entrar quando o DF-e voltar) é processada normalmente.
//
// Reverter: apagar o almoxarifado_em dessas 41 e o despertador volta a pegá-las.
migrate(
  (app) => {
    let marcadas = 0
    try {
      const todas = app.findRecordsByFilter('nfe_processed', "id != ''", '-created', 1000, 0)
      for (let i = 0; i < todas.length; i++) {
        const r = todas[i]
        if (!r.getString('almoxarifado_em')) {
          r.set('almoxarifado_em', new Date().toISOString())
          r.set('almoxarifado_status', 'ignorado_carga')
          r.set(
            'almoxarifado_resposta',
            'Marcada na entrada do despertador: carga retroativa nao e processada sozinha.',
          )
          app.save(r)
          marcadas++
        }
      }
      console.log('[0242] notas antigas marcadas como ignorado_carga:', marcadas)
    } catch (e) {
      console.log('[0242-ERR]', String(e).slice(0, 200))
    }
  },
  (app) => {
    // não desfaz: as marcas são dado
  },
)
