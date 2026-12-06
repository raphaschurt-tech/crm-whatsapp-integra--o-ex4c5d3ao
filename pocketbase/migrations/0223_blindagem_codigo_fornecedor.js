/**
 * Migração 0223 — BLINDAGEM DO CÓDIGO DO FORNECEDOR
 *
 * PEDIDO DO RAPHAEL (06/12/2026, voz):
 *   "eu não vou entrar na Suíça pra alterar o código reduzido. Então a gente tem
 *    que arrumar um jeito de todos que a gente alterar aqui no CRM, a Suíça não vir
 *    e trocar de novo pro errado. A gente vai ter que blindar o que vier da Suíça."
 *
 * O PROBLEMA (provado):
 *   pocketbase/hooks/souis_sync_cron.js roda de hora em hora em dia útil e, no loop
 *   final, faz existing.set(fieldName, fieldsToSet[fieldName]) para todo
 *   ALLOWED_SYNC_FIELDS — e 'reduced_code' está nessa lista. Ou seja: TODO valor
 *   gravado em reduced_code é sobrescrito pelo que a view do SOU.IS mandar.
 *   (Os 962 produtos DPA estão idênticos ao SOU.IS justamente por isso.)
 *
 * A SOLUÇÃO:
 *   Um campo NOVO que a sincronização não conhece. 'supplier_code' não está em
 *   ALLOWED_SYNC_FIELDS, então nada sobrescreve.
 *
 *   reduced_code ........ segue sendo do SOU.IS (não mexo, não apago)
 *   supplier_code ....... código do fornecedor, confiável, só o CRM escreve
 *   supplier_code_source  de onde veio ('DANFE 22968', 'corrigido por ele', ...)
 */
migrate(
  (db) => {
    const dao = new Dao(db)
    const col = dao.findCollectionByNameOrId('products')
    if (!col) return

    const tem = (nome) => col.schema.getFieldByName(nome)

    if (!tem('supplier_code')) {
      col.schema.addField(
        new SchemaField({
          name: 'supplier_code',
          type: 'text',
          required: false,
          max: 40,
          presentable: false,
          system: false,
        }),
      )
    }

    if (!tem('supplier_code_source')) {
      col.schema.addField(
        new SchemaField({
          name: 'supplier_code_source',
          type: 'text',
          required: false,
          max: 120,
          presentable: false,
          system: false,
        }),
      )
    }

    dao.saveCollection(col)
  },
  (db) => {
    const dao = new Dao(db)
    const col = dao.findCollectionByNameOrId('products')
    if (!col) return
    for (const nome of ['supplier_code', 'supplier_code_source']) {
      const f = col.schema.getFieldByName(nome)
      if (f) col.schema.removeField(f.id)
    }
    dao.saveCollection(col)
  },
)
