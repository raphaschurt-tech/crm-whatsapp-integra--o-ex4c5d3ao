// AUTOR: Sistemas (27/12/2026)
//
// ALIQUOTA DO SIMPLES NA NFS-e — campo configuravel no CRM.
//
// POR QUE (27/12/2026): a DPS do Simples Nacional precisa do grupo <totTrib>
// (obrigatorio, ocorrencia 1-1 em TCInfoTributacao). Dentro dele o schema
// oferece um xs:choice com quatro alternativas:
//     vTotTrib | pTotTrib | indTotTrib | pTotTribSN
// Para ME/EPP (opSimpNac=3) a Sefin recusa `indTotTrib` com **E0712**
// ("Para ME/EPP o indicador de informacao de valor total de tributos nao pode
// ser informado") e recusa a ausencia do grupo com **E1235** ("incomplete
// content. List of possible elements expected: 'tribFed, totTrib'"). Logo, no
// Simples Nacional a alternativa valida e `pTotTribSN`.
//
// O VALOR MUDA TODO MES. Fonte oficial (conferida em 27/12/2026):
//   - LC 123/2006, art. 18, §1o-A: aliquota efetiva =
//     (RBT12 x aliquota nominal - parcela a deduzir) / RBT12
//     https://www2.camara.leg.br/legin/fed/leicom/2006/leicomplementar-123-14-dezembro-2006-548099-normaatualizada-pl.html
//   - Manual do PGDAS-D, secao 8.1 ("Aliquota nominal e aliquota efetiva")
//     https://www8.receita.fazenda.gov.br/simplesnacional/arquivos/manual/manual_pgdas-d_2018_v4.pdf
//   - Perguntas e Respostas do Simples Nacional, item 5.3
// Quem calcula e o PGDAS-D da Receita Federal; o valor do DAS nao e escolhido
// pelo contador nem por nos.
//
// POR QUE NO CRM E NAO NO config.json DA VPS: assim o dono (ou quem cuida do
// DAS) atualiza o percentual pela tela e o worker passa a usar no ciclo
// seguinte, sem editar arquivo, sem WinSCP e sem reiniciar processo. O worker
// le este valor na rota /backend/v1/fiscal/estado, que ele ja chama antes de
// cada ciclo por causa da trava de producao.
//
// DIAGNOSTICO ERRADO A EVITAR: o percentual de 8,46% (set/2026) e a aliquota
// EFETIVA total do DAS — R$ 1.451,62 / R$ 17.160,00. Ele combina dois anexos
// (revenda Anexo I 7,25% e servico Anexo III 10,64%). Nao existe "a aliquota
// do Simples" unica: por isso o campo e um valor informado, com a competencia
// de referencia, e nao um calculo nosso.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('settings')

    if (!col.fields.getByName('fiscal_p_tot_trib_sn')) {
      col.fields.add(
        new TextField({
          name: 'fiscal_p_tot_trib_sn',
          required: false,
          max: 10,
          // Ex.: "8.46". Formato aceito pelo tipo TSDec2V2 do XSD da DPS:
          // 0 | 0.00 | 1 a 2 digitos inteiros com 2 decimais.
          help:
            'Aliquota EFETIVA total do Simples Nacional (%) para o grupo totTrib/pTotTribSN da NFS-e. ' +
            'Ex.: 8.46. Vem do DAS: valor do DAS / receita do mes. Muda todo mes.',
        }),
      )
    }

    if (!col.fields.getByName('fiscal_p_tot_trib_sn_competencia')) {
      col.fields.add(
        new TextField({
          name: 'fiscal_p_tot_trib_sn_competencia',
          required: false,
          max: 7,
          // Ex.: "2026-09". Serve para o operador saber a que mes o percentual
          // se refere, e para o worker avisar quando o numero estiver velho.
          help: 'Competencia (AAAA-MM) a que se refere a aliquota acima. Ex.: 2026-09.',
        }),
      )
    }

    // Valor medido em 27/12/2026, competencia set/2026, informado pelo dono:
    // DAS de R$ 1.451,62 sobre receita de R$ 17.160,00 = 8,46%.
    // So preenche se ainda estiver vazio: uma migracao nunca sobrescreve o que
    // o operador ja ajustou.
    try {
      const st = app.findFirstRecordByFilter('settings', "id != ''")
      if (st && !String(st.getString('fiscal_p_tot_trib_sn') || '').trim()) {
        st.set('fiscal_p_tot_trib_sn', '8.46')
        st.set('fiscal_p_tot_trib_sn_competencia', '2026-09')
        app.save(st)
      }
    } catch (_) {
      // Sem registro de settings ainda: o campo fica vazio e a tela preenche.
    }

    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('settings')
    const a = col.fields.getByName('fiscal_p_tot_trib_sn')
    if (a) col.fields.removeById(a.id)
    const b = col.fields.getByName('fiscal_p_tot_trib_sn_competencia')
    if (b) col.fields.removeById(b.id)
    app.save(col)
  },
)
