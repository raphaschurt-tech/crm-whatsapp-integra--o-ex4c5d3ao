import { useTabs, TabItem } from '@/contexts/TabsContext'
import { useCallback, useRef } from 'react'

/**
 * Hook para páginas registrarem e restaurarem termo de busca e filtros de sua aba ativa.
 *
 * ⚠️ IDENTIDADE ESTÁVEL (01/12): `activeTab` muda de referência sempre que o
 * estado da aba é gravado. Se `setTabState`/`setTitle`/`markDirty` dependerem
 * dele, elas mudam de identidade a cada gravação — e um `useEffect` que use uma
 * delas nas dependências entra em LOOP INFINITO (grava -> aba muda -> função
 * nova -> efeito roda -> grava). Em produção isso travou a tela: o endereço
 * mudava e nada renderizava. Agora as funções leem a aba ativa de uma ref e
 * têm identidade fixa; `activeTabIdRef` guarda só o id.
 */
export function useTabState<T extends Record<string, any>>(initialDefault?: Partial<T>) {
  const { activeTab, updateTabState, updateTabTitle, setTabDirty, closeTab } = useTabs()

  // Ref com o id da aba ativa: permite função de identidade estável sem
  // capturar o objeto `activeTab` (que muda a cada gravação de estado).
  const activeTabIdRef = useRef<string | undefined>(activeTab?.id)
  activeTabIdRef.current = activeTab?.id

  const tabState = (activeTab?.state || {}) as Partial<T>

  const setTabState = useCallback(
    (newState: Partial<T>) => {
      const tabId = activeTabIdRef.current
      if (!tabId) return
      updateTabState(tabId, newState as Record<string, any>)
    },
    [updateTabState],
  )

  const setTitle = useCallback(
    (title: string) => {
      const tabId = activeTabIdRef.current
      if (!tabId) return
      updateTabTitle(tabId, title)
    },
    [updateTabTitle],
  )

  const markDirty = useCallback(
    (dirty: boolean) => {
      const tabId = activeTabIdRef.current
      if (!tabId) return
      setTabDirty(dirty, tabId)
    },
    [setTabDirty],
  )

  return {
    activeTab,
    tabState: { ...initialDefault, ...tabState } as T,
    setTabState,
    setTitle,
    markDirty,
    isDirty: Boolean(activeTab?.isDirty),
    closeTab: (tabId?: string, force = true) => {
      const targetId = tabId || activeTab?.id
      if (targetId) {
        closeTab(targetId, force)
      }
    },
  }
}
