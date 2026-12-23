// 0260 — tira o campo nibo_token de settings.
//
// 23/12/2026: a onzset liberou a chave da API do Nibo com a condicao de que ela
// nao fique em codigo, print, e-mail nem acessivel a IA — "guarde em variavel de
// ambiente ou cofre de senhas". Entao a chave passou a morar no segredo de
// ambiente do CRM (NIBO_API_TOKEN, lido por $secrets.get nos hooks), e nao mais
// no banco. Este campo existia para a tela colar a chave; agora nao serve para
// nada e so aumentaria a chance de alguem colar um segredo no banco.
//
// O que NAO muda: nibo_enabled, nibo_sync_paused e nibo_last_sync_* continuam
// (sao estado, nao segredo).
migrate(
  (app) => {
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (st.fields.getByName('nibo_token')) {
        st.fields.removeByName('nibo_token')
        app.save(st)
        console.log('[0260] settings.nibo_token removido')
      }
    } catch (e) {
      console.log('[0260-ERR]', String(e).slice(0, 200))
    }
  },
  (app) => {
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('nibo_token')) {
        st.fields.add(new TextField({ name: 'nibo_token', max: 200 }))
        app.save(st)
      }
    } catch (_) {}
  },
)
