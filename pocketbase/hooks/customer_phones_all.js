// ============================================
// customers: mantem `phones_all` sincronizado com os numeros do cadastro
// ============================================
// Motivo: a busca de cliente compara DIGITOS ("11912452830"), mas 3.950 cadastros
// tem o telefone gravado formatado ("(11) 91245-2830"). Sem este campo a IA nao
// encontrava quase metade da base e tratava cliente antigo como desconhecido.
//
// `phones_all` guarda todos os numeros (phone + whatsapp_phone + phones_extra),
// so digitos, com e sem DDI 55, separados por ';'.
//
// Regra do JSVM: logica 100% INLINE em cada callback. Nada de funcao de topo —
// o QA do Skip recusa e em runtime daria ReferenceError.

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const soDigitos = (v) => String(v || '').replace(/\D/g, '')
    const lista = []
    const vistos = {}
    const acrescenta = (bruto) => {
      const partes = String(bruto || '').split(/[;,/|]/)
      for (let p = 0; p < partes.length; p++) {
        const dg = soDigitos(partes[p])
        if (!dg || dg.length < 10 || dg.length > 13) continue
        if (!vistos[dg]) {
          vistos[dg] = 1
          lista.push(dg)
        }
        if (dg.indexOf('55') === 0 && dg.length >= 12) {
          const sem = dg.slice(2)
          if (sem && sem.length >= 10 && !vistos[sem]) {
            vistos[sem] = 1
            lista.push(sem)
          }
        }
      }
    }
    acrescenta(rec.get('phone'))
    acrescenta(rec.get('whatsapp_phone'))
    acrescenta(rec.get('phones_extra'))
    const novo = lista.join(';')
    if (novo && String(rec.get('phones_all') || '') !== novo) {
      rec.set('phones_all', novo)
      $app.save(rec)
      console.log('[PHONES-ALL-CRIADO]', JSON.stringify({ id: rec.id }))
    }
  } catch (err) {
    console.log('[PHONES-ALL-ERR-CREATE]', String(err).slice(0, 160))
  }
  e.next()
}, 'customers')

onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const soDigitos = (v) => String(v || '').replace(/\D/g, '')
    const lista = []
    const vistos = {}
    const acrescenta = (bruto) => {
      const partes = String(bruto || '').split(/[;,/|]/)
      for (let p = 0; p < partes.length; p++) {
        const dg = soDigitos(partes[p])
        if (!dg || dg.length < 10 || dg.length > 13) continue
        if (!vistos[dg]) {
          vistos[dg] = 1
          lista.push(dg)
        }
        if (dg.indexOf('55') === 0 && dg.length >= 12) {
          const sem = dg.slice(2)
          if (sem && sem.length >= 10 && !vistos[sem]) {
            vistos[sem] = 1
            lista.push(sem)
          }
        }
      }
    }
    acrescenta(rec.get('phone'))
    acrescenta(rec.get('whatsapp_phone'))
    acrescenta(rec.get('phones_extra'))
    const novo = lista.join(';')
    if (String(rec.get('phones_all') || '') !== novo) {
      rec.set('phones_all', novo)
      $app.save(rec)
      console.log('[PHONES-ALL-ATUALIZADO]', JSON.stringify({ id: rec.id }))
    }
  } catch (err) {
    console.log('[PHONES-ALL-ERR-UPDATE]', String(err).slice(0, 160))
  }
  e.next()
}, 'customers')
