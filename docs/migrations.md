// docs/migrations.md — inventário das migrations que fogem do repositório
//
// Escrito em 25/12/2026 por causa de uma divergência medida: o banco tem 273
// migrations aplicadas e a árvore tem 252 arquivos. Publicar com essa diferença
// é seguro (o PocketBase identifica migration por NOME, não por número), mas o
// banco de produção NÃO pode ser reconstruído a partir do repositório. Este
// arquivo existe para que isso não seja descoberto na hora ruim.
//
// ⚠️ NUNCA renomeie um arquivo desta pasta para "casar" com o nome do banco sem
// conferir: nome novo = migration nova = ela roda de novo em produção.

## Números (medidos em 25/12/2026)

- Banco: **273** migrations aplicadas
- Árvore: **252** arquivos
- Registros no banco sem arquivo: **33**
- Arquivos com nome diferente do registrado no banco: **12**
- Último ordinal no banco: **0277** · próximo livre: **0278**

## 1. Registros no banco SEM arquivo (33)

Foram apagados depois de aplicados. Não têm corpo para ler e não podem ser
deletados do banco. Só importam como documentação do passado:

```
0012_enable_ai
0023_cleanup_duplicate_echoes
0030_cleanup_duplicate_echoes
0036_cleanup_duplicate_echoes
0038_cleanup_duplicate_echoes
0039_cleanup_duplicate_echoes
0057_test_sync_runner
0061_resync_souis_prices
0066_audit_migration_results          <- corrida do arquivo 0066_record_audit_info
0067_record_audit_info
0068_record_audit_info
0069_standardize_customers_and_families
0079_test_sync_runner                 <- corrida do arquivo 0079_add_sou_family...
0080_add_sou_family_and_sync_integrity
0102_create_financial_module
0103_cleanup_ghost_recurring_templates_and_payable
0106_audit_and_backup_chat_summaries
0135_create_bank_statement_lines_and_reconciliatio
0142_link_test_quote_to_authorized_phone
0143_repair_quote_link
0144_nfe_email_inbox_retry_count_and_erro_final
0145_backfill_nfe_email_inbox_erro_final
0147_reset_nfe_email_inbox_reprocess
0148_reset_nfe_email_inbox_reprocess
0149_reset_nfe_email_inbox_reprocess
0150_reset_nfe_email_inbox_reprocess_corrective
0152_reset_stuck_message_processing_m018r348s62tq4
0156_saneia_allowed_families_e_cria_ai_blocked_fam
0157_saneia_allowed_families_e_cria_ai_blocked_fam
0158_popula_ai_blocked_families
0189_funcionarios_internos
0271_medicao_de_pendencias
updated_users
```

**Não recriar como migration nova.** Se recriar com outro nome, ela executa de
novo em produção. Este arquivo é o registro; o código não.

## 2. Arquivos cujo NOME difere do banco (12)

Risco: se alguém publicar depois de mudar um desses nomes, ou se o registro
sumir, a migration roda de novo. Os pares abaixo **já rodaram** — o arquivo
está com o nome "novo" e o banco guarda o "velho":

```
arquivo 0066_record_audit_info                        banco 0066_audit_migration_results
arquivo 0079_add_sou_family_and_sync_integrity        banco 0079_test_sync_runner
arquivo 0103_cleanup_ghost_recurring_templates_and_payables
                                                      banco 0103_cleanup_ghost_recurring_templates_and_payable
arquivo 0135_create_bank_statement_lines_and_reconciliations
                                                      banco 0135_create_bank_statement_lines_and_reconciliatio
arquivo 0142_nfe_email_inbox_retry_count_and_erro_final
                                                      banco 0142_link_test_quote_to_authorized_phone
arquivo 0142_repair_quote_link                        banco 0142_link_test_quote_to_authorized_phone
arquivo 0143_backfill_nfe_email_inbox_erro_final      banco 0143_repair_quote_link
arquivo 0147_reset_nfe_email_inbox_reprocess_corrective
                                                      banco 0147_reset_nfe_email_inbox_reprocess
arquivo 0152_reset_stuck_message_processing_m018r348s62tq4u
                                                      banco 0152_reset_stuck_message_processing_m018r348s62tq4
arquivo 0156_saneia_allowed_families_e_cria_ai_blocked_families
                                                      banco 0156_saneia_allowed_families_e_cria_ai_blocked_fam
arquivo 0157_popula_ai_blocked_families
                                                      banco 0157_saneia_allowed_families_e_cria_ai_blocked_fam
arquivo 0187_funcionarios_internos                    banco 0187_unread_reconcile_flag
```

As diferenças de 0103/0135/0152/0156 são só **truncamento do nome no banco**
(limite de caracteres). As de 0066, 0079, 0142, 0143, 0147 e 0187 são **nomes de
assunto diferente** — essas nasceram de corrida entre duas sessões.

## 3. Regra para a próxima migration

1. `skip_cloud_list_migrations` (banco) **e** `pocketbase/migrations` (disco).
2. Maior componente dos dois **+ 1**.
3. Rodar `node scripts/check_migration_numbers.mjs` antes de publicar — ele
   pega ordinal repetido entre arquivos (allowlist: 0142, 0187, 0250).
4. O script **não** pega banco × disco. É para isso que existe este arquivo.
