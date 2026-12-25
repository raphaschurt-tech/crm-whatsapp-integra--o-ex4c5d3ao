// DESATIVADO em 25/12/2026 — era um `onBootstrap` de TESTE que rodava a cada
// reinicio do backend, sem ninguem pedir.
//
// O QUE ELE FAZIA: a cada boot, chamava a API do Nibo e gravava linhas em
// `bank_statement_lines` com `import_batch_id = 'nibo-teste'` e
// `source_file_name = 'Nibo extrato ...'`. Nos logs de 25/12 rodou varias
// vezes no mesmo dia (14:52, 14:47...) — uma por restart. Hoje nao duplicava
// porque a dedupe por `dedupe_hash` funcionava, mas era codigo de teste
// escrevendo em tabela real de conciliacao bancaria em producao.
//
// Se algum dia a dedupe falhar, isso suja a conciliacao com lancamento que
// ninguem lembra de onde veio. A leitura do Nibo continua no lugar certo:
// `nibo_sync.js` / `nibo_sync_cron.js` (cron das 06h).
//
// Nada a registrar: onBootstrap so existia para isso. Arquivo mantido como
// stub vazio de proposito, para o diff mostrar que a remocao foi consciente.
console.log('[ZZ-NIBO-DIAG] desativado em 25/12/2026 — sem acao no boot')
