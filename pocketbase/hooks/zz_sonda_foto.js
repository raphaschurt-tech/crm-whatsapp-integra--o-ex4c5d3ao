// Sonda TEMPORÁRIA (09/12) — descobre como ler o arquivo da foto no JSVM.
// APAGAR depois do teste.
routerAdd('GET', '/backend/v1/zz_sonda_foto', (e) => {
  const out = { ok: true, passos: [] }
  const p = (k, v) => out.passos.push(k + ': ' + String(v).slice(0, 200))

  try {
    p('tem $filesystem', typeof $filesystem !== 'undefined')
    p('tem toBytes', typeof toBytes !== 'undefined')
    p('tem toString', typeof toString !== 'undefined')
    p('tem $os', typeof $os !== 'undefined')
  } catch (er) {
    p('globais ERRO', er)
  }

  let rec = null
  try {
    const lista = $app.findRecordsByFilter('products', "images != ''", '-created', 1, 0)
    if (lista && lista.length > 0) rec = lista[0]
    p('produto', rec ? rec.getString('sku') : 'nenhum')
  } catch (er) {
    p('busca ERRO', er)
  }

  if (rec) {
    let imgs = []
    try {
      imgs = rec.get('images')
      if (typeof imgs === 'string') imgs = imgs.split(',')
      p('tipo de images', typeof imgs + ' / ' + (imgs && imgs.length))
      p('primeiro arquivo', imgs && imgs[0])
    } catch (er) {
      p('images ERRO', er)
    }

    const arquivo = imgs && imgs[0] ? String(imgs[0]) : ''
    if (arquivo) {
      const chave = rec.baseFilesPath() + '/' + arquivo
      p('chave', chave)
      let fsys = null
      let reader = null
      try {
        fsys = $app.newFilesystem()
        reader = fsys.getReader(chave)
        const texto = String(reader)
        p('leu como string, tamanho', texto.length)
        if (typeof toBytes !== 'undefined') {
          const bytes = toBytes(reader)
          p('toBytes, tamanho', bytes && bytes.length)
        }
      } catch (er) {
        p('LER ERRO', er)
      } finally {
        try {
          reader && reader.close()
        } catch (_) {}
        try {
          fsys && fsys.close()
        } catch (_) {}
      }
    }
  }

  return e.json(200, out)
})
