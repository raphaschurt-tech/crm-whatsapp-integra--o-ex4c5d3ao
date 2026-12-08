// DESLIGADO em 08/12/2026.
//
// Esta rotina nasceu em 26/11 supondo que o campo "unread" do endpoint de chats da
// Z-API refletisse o que foi lido no celular. Foi provado FALSO no mesmo dia: 800
// chats paginados + 3 conversas com badge alto devolveram SEMPRE "0".
//
// Mesmo assim o arquivo ficou no projeto e continuava rodando a cada 5 minutos,
// chamando a Z-API 20 vezes por rodada para chegar à mesma conclusão inútil
// (log de 08/12: [UNREAD-RECONCILE-FINISH] verificadas:20, zeradas:20, modo "medindo").
//
// O sinal que funciona é o webhook READ_BY_ME, tratado em whatsapp_read_receipt.js.
// Zerar badge por leitura no CRM já é feito por markWhatsAppAsRead (whatsappChat.ts).
//
// Mantido como arquivo sem cronAdd: sem o registro do agendador, nada roda.

// Nada a fazer: rotina desligada.
