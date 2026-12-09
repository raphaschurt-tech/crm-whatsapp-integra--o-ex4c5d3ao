// Sonda TEMPORÁRIA (09/12) — descobre como ler o arquivo da foto no JSVM.
// APAGAR depois do teste.
routerAdd('GET', '/backend/v1/zz_sonda_foto', (e) => {
  const out = { ok: true, passos: [] }
  const p = (k, v) => out.passos.push(k + ': ' + String(v).slice(0, 200))

  try {
    p('tem $filesystem', typeof $filesystem !== 'undefined')
    p('tem toBytes', typeof toBytes !== 'undefined')
    p('tem toString', typeof toString !== 'undefined')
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

  if (!rec) return e.json(200, out)

  let arquivo = ''
  try {
    const imgs = rec.get('images')
    p('typeof images', typeof imgs)
    p('Array.isArray', Array.isArray(imgs))
    p('length', imgs && imgs.length)
    if (Array.isArray(imgs) && imgs.length > 0) arquivo = String(imgs[0])
    else if (typeof imgs === 'string' && imgs.length > 0) arquivo = imgs.split(',')[0]
    p('arquivo', arquivo || '(vazio)')
  } catch (er) {
    p('images ERRO', er)
  }

  if (!arquivo) return e.json(200, out)

  const chave = rec.baseFilesPath() + '/' + arquivo
  p('chave', chave)

  let fsys = null
  let reader = null
  try {
    fsys = $app.newFilesystem()
    reader = fsys.getReader(chave)
    const texto = String(reader)
    p('String(reader) tamanho', texto.length)
    p('primeiros bytes', texto.slice(0, 4))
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

  // segunda tentativa: toBytes (se existir)
  let fsys2 = null
  let reader2 = null
  try {
    fsys2 = $app.newFilesystem()
    reader2 = fsys2.getReader(chave)
    if (typeof toBytes !== 'undefined') {
      const bytes = toBytes(reader2)
      p('toBytes tamanho', bytes && bytes.length)
    }
  } catch (er) {
    p('toBytes ERRO', er)
  } finally {
    try {
      reader2 && reader2.close()
    } catch (_) {}
    try {
      fsys2 && fsys2.close()
    } catch (_) {}
  }

  return e.json(200, out)
})
