// DESATIVADO em 21/11/2026.
//
// Este arquivo nasceu como um probe temporário de levantamento da ponte SOU.IS
// e ficou rodando por engano a cada minuto:
//   - baixava TODA a lista de produtos da ponte (milhares de linhas) a cada 60s;
//   - gravava o JSON completo dentro de `settings.payment_link_template`,
//     campo que pertence ao link de pagamento e não tem nada a ver com isso.
//
// Nada no sistema consome o que ele gravava. Foi removido para parar de gastar
// tempo de servidor e sujar o registro de configurações.
//
// O keep-alive legítimo da ponte continua no job 'souis-bridge-keepalive'.

cronAdd('souis-probe-temp', '0 0 1 1 *', () => {
  console.log('[SOUIS-PROBE-TEMP] job desativado — sem ação')
})
