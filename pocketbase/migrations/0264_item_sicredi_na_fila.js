/// <reference path="../pb_data/types.d.ts" />
// 0264 — O ITEM DO SICREDI NA FILA.
//
// Pedido do Raphael (24/12/2026): "acrescenta na fila isso também", com a
// mensagem do Rodrigo do Sicredi. O banco pede o processo da API Pix antes de
// liberar a senha provisória.
//
// Os passos abaixo saem da documentação oficial do Sicredi (Portal do
// Desenvolvedor, guia da API Pix, consultado em 24/12/2026):
//   - adesão na cooperativa e assinatura do termo
//   - ID de Adesão por e-mail
//   - cadastro no Portal do Desenvolvedor
//   - chamado "Acesso à API Pix" informando o ID de Adesão
//   - registro do CSR e validação
//   - download do certificado e da chave privada
//   - geração de Client ID e Client Secret
//   - credenciais de HOMOLOGAÇÃO são pedidas à parte (não saem na geração padrão)
//
// A senha provisória do Internet Banking NÃO é gravada aqui: senha não vai para
// o banco de dados nem para a tela.
migrate(
  (app) => {
    let jaTem = false
    try {
      const l = app.findRecordsByFilter('integration_tasks', 'title ~ "Sicredi"', '-created', 1, 0)
      jaTem = l && l.length > 0
    } catch (_) {
      jaTem = false
    }
    if (jaTem) {
      console.log('[0264] item do Sicredi ja existe')
      return
    }

    const col = app.findCollectionByNameOrId('integration_tasks')
    const rec = new Record(col)
    rec.set('title', 'Sicredi — liberação da API Pix')
    rec.set('area', 'banco')
    rec.set('state', 'pendente')
    rec.set('priority', 'alta')
    rec.set('contact_name', 'Rodrigo (Sicredi)')
    rec.set(
      'contact_channel',
      'Mensagem do Rodrigo: concluir o processo da API Pix e avisar; ele então libera a senha provisória.',
    )
    rec.set(
      'source_note',
      '"Sou o Rodrigo do Sicredi — developers.sicredi.com.br/public/docs/general-information. ' +
        'Você precisa fazer o processo indicado para a API Pix. Assim que finalizar me avisa ' +
        'que libero a senha provisória para poder dar continuidade."',
    )
    rec.set(
      'next_step',
      'Confirmar com o Rodrigo se a adesão à API Pix já está assinada e qual é o ID de Adesão; ' +
        'sem esse número não abre o chamado de acesso no Portal do Desenvolvedor.',
    )
    rec.set('owner_name', 'Raphael')
    rec.set('docs_url', 'https://developers.sicredi.com.br/public/docs/getting-started-pix')
    rec.set(
      'steps_done',
      JSON.stringify([
        { passo: 'Adesão à API Pix na cooperativa (assinar o termo)', feito: false },
        { passo: 'Receber o ID de Adesão por e-mail', feito: false },
        {
          passo: 'Criar conta no Portal do Desenvolvedor com o e-mail informado na adesão',
          feito: false,
        },
        {
          passo: 'Abrir chamado "Acesso à API Pix" informando o ID de Adesão (só na primeira vez)',
          feito: false,
        },
        { passo: 'Aguardar a liberação do catálogo de APIs de Recebimento', feito: false },
        { passo: 'Registrar o CSR em Certificados e Credenciais', feito: false },
        { passo: 'Aguardar a validação do CSR pelo Sicredi', feito: false },
        { passo: 'Baixar o certificado assinado e a chave privada', feito: false },
        { passo: 'Gerar Client ID e Client Secret sobre o certificado validado', feito: false },
        {
          passo:
            'Pedir as credenciais de homologação à parte (chamado "Cadastro Ambiente Homologação API PIX" ou Internet Banking)',
          feito: false,
        },
        { passo: 'Avisar o Rodrigo e receber a senha provisória', feito: false },
        {
          passo:
            'Instalar a credencial no CRM por segredo de ambiente — nunca na tela nem no código',
          feito: false,
        },
      ]),
    )
    app.save(rec)
    console.log('[0264] item do Sicredi criado na fila')
  },
  (app) => {
    try {
      const l = app.findRecordsByFilter('integration_tasks', 'title ~ "Sicredi"', '-created', 5, 0)
      for (let i = 0; i < l.length; i++) app.delete(l[i])
    } catch (_) {}
  },
)
