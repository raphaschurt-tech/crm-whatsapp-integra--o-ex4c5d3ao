// TEMPORARIO — lista as categorias do CRM (nome, grupo, parent) para montar o
// de-para que falta com as categorias do Nibo.
onBootstrap((e) => {
  e.next()
  try {
    const cs = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    const out = []
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]
      out.push({
        n: c.getString('name'),
        g: c.getString('dre_group') || '',
        a: c.get('active') === false ? 0 : 1,
      })
    }
    console.log('[NIBOCATS] ' + JSON.stringify(out))
  } catch (err) {
    console.log('[NIBOCATS-ERR] ' + String(err).slice(0, 200))
  }
})
