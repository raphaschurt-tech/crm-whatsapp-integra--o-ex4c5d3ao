import pb from '@/lib/pocketbase/client'
import { Settings } from '@/types/crm'

/**
 * ⚠️ Mudanca de 07/12/2026 (pedido dele: "somente o ADM podia enxergar essas
 * coisas"): a colecao `settings` tem chave da OpenAI, token da Z-API e chave
 * Pix. Ela passou a ser somente do admin.
 *
 * Esta rota e o caminho de leitura:
 *   - admin logado  -> recebe TODOS os campos (a tela de Configuracoes precisa);
 *   - qualquer outro (ou visitante) -> recebe so a parte nao sensivel
 *     (formas de pagamento, taxas do cartao, boleto, horario, etc.).
 * A lista branca e a protecao vivem no servidor:
 * pocketbase/hooks/settings_publico.js
 */
export const getSettings = async (): Promise<Settings | null> => {
  try {
    const r = await pb.send<{ ok: boolean; settings: Settings }>('/backend/v1/settings/publico', {
      method: 'POST',
      body: {},
    })
    const s = r && r.settings ? r.settings : null
    return (s as Settings) || null
  } catch (_) {
    // fallback: so o admin consegue ler a colecao direta
    try {
      const list = await pb.collection<Settings>('settings').getList(1, 1)
      return list.items[0] || null
    } catch (_) {
      return null
    }
  }
}

export const saveSettings = async (data: Partial<Settings>): Promise<Settings> => {
  const current = await getSettings()
  if (current) {
    const id = (current as any).id
    if (id) return pb.collection<Settings>('settings').update(id, data)
  }
  return pb.collection<Settings>('settings').create(data)
}
