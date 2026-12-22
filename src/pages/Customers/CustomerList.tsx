import { useEffect, useState, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plus,
  Search,
  X,
  MessageCircle,
  Eye,
  Edit,
  Trash2,
  RefreshCw,
  AlertTriangle,
  Users,
  CheckCircle2,
} from 'lucide-react'
import {
  getCustomers,
  deleteCustomer,
  syncWhatsAppContacts,
  SyncContactsResult,
} from '@/services/customers'
import { Customer } from '@/types/crm'
import { matchCustomerSearch, normalizeSearchText } from '@/lib/fuzzySearch'
import { openWhatsApp } from '@/lib/whatsapp'
import { useAuth } from '@/hooks/use-auth'
import { useRealtime } from '@/hooks/use-realtime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { LeadSourceBadge } from '@/components/LeadSourceBadge'

import { useTabs } from '@/contexts/TabsContext'

export default function CustomerList() {
  const navigate = useNavigate()
  const { user, isAdmin } = useAuth()
  const { activeTab, updateTabState, updateTabTitle } = useTabs()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [search, setSearch] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)

  // PEDIDO DELE (08/12): a tela desenhava 8.621 linhas de uma vez, cada uma com
  // varios botoes — era isso que travava. Agora desenha em partes de 100.
  const [limite, setLimite] = useState(100)

  const loadCustomers = async () => {
    setLoading(true)
    try {
      const data = await getCustomers()
      setCustomers(data)
    } catch (err) {
      console.error('Erro ao carregar clientes:', err)
      toast({ title: 'Erro ao carregar', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadCustomers()
  }, [])

  useRealtime('customers', () => {
    loadCustomers()
  })

  const handleSync = async () => {
    setSyncing(true)
    try {
      const result: SyncContactsResult = await syncWhatsAppContacts()
      toast({
        title: 'Sincronização concluída',
        description: `${result.imported ?? 0} importados · ${result.updated ?? 0} atualizados · ${result.ignored ?? 0} ignorados`,
      })
      await loadCustomers()
    } catch (err: any) {
      toast({
        title: 'Falha na sincronização',
        description: err?.message || 'Erro ao sincronizar contatos',
        variant: 'destructive',
      })
    } finally {
      setSyncing(false)
    }
  }

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Excluir o cadastro ${name}?`)) return
    setDeletingId(id)
    try {
      await deleteCustomer(id)
      toast({ title: 'Cadastro excluído' })
      await loadCustomers()
    } catch (err: any) {
      toast({
        title: 'Erro ao excluir',
        description: err?.message || 'Tente novamente',
        variant: 'destructive',
      })
    } finally {
      setDeletingId(null)
    }
  }

  // PEDIDO DELE (08/12): buscando "Pedro", tem que vir primeiro quem COMECA com
  // Pedro ("Pedro Lima"), não "AUTO CENTER DOM PEDRO". A busca antiga filtrava
  // mas mantinha a ordem alfabetica do banco.
  const filtered = useMemo(() => {
    if (!search.trim()) return customers
    const termo = normalizeSearchText(search)
    const peso = (c: Customer) => {
      const nome = normalizeSearchText(c.name)
      if (nome.startsWith(termo)) return 0
      if (nome.split(/\s+/).some((p) => p.startsWith(termo))) return 1
      const contato = normalizeSearchText(c.contact_name)
      if (contato.startsWith(termo)) return 2
      if (nome.includes(termo)) return 3
      return 4
    }
    return customers
      .filter((c) => matchCustomerSearch(c, search))
      .sort(
        (a, b) =>
          peso(a) - peso(b) ||
          normalizeSearchText(a.name).localeCompare(normalizeSearchText(b.name)),
      )
  }, [customers, search])

  useEffect(() => {
    if (updateTabTitle && activeTab) updateTabTitle(activeTab.id, `Clientes (${customers.length})`)
  }, [customers.length])

  // Volta para 100 ao trocar a busca, para nao desenhar tudo de novo.
  useEffect(() => {
    setLimite(100)
  }, [search])

  const visiveis = useMemo(() => filtered.slice(0, limite), [filtered, limite])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-slate-900">Clientes</h1>
        <span className="text-sm text-slate-500">
          {filtered.length} de {customers.length}
        </span>
        <div className="flex-1" />
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nome, código, CPF/CNPJ ou telefone…"
            className="max-w-md pl-9"
          />
        </div>
        <Button variant="outline" onClick={handleSync} disabled={syncing}>
          <RefreshCw className={`h-4 w-4 mr-1 ${syncing ? 'animate-spin' : ''}`} />
          Sincronizar WhatsApp
        </Button>
        <Button onClick={() => navigate('/clientes/novo')}>
          <Plus className="h-4 w-4 mr-1" />
          Novo Contato
        </Button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 text-xs uppercase font-semibold text-slate-500 border-b border-slate-200">
              <th className="p-4 border-r border-slate-200">Código</th>
              <th className="p-4 border-r border-slate-200">Nome</th>
              <th className="p-4 border-r border-slate-200">CPF / CNPJ</th>
              <th className="p-4 border-r border-slate-200">Celular</th>
              <th className="p-4 border-r border-slate-200">Tipo</th>
              <th className="p-4 border-r border-slate-200">E-mail</th>
              <th className="p-4 border-r border-slate-200">Origem</th>
              <th className="p-4 text-right">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {loading ? (
              <tr>
                <td colSpan={8} className="p-8 text-center text-slate-500">
                  Carregando…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-8 text-center text-slate-500">
                  Nenhum cliente encontrado
                </td>
              </tr>
            ) : (
              visiveis.map((c) => {
                const resolvedType = c.type || (c.cnpj ? 'PJ' : 'PF')
                const doc = resolvedType === 'PF' ? c.cpf : c.cnpj
                return (
                  <tr key={c.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-4 border-r border-slate-100 font-mono text-xs text-slate-600">
                      {c.souis_code || '-'}
                    </td>
                    <td className="p-4 border-r border-slate-100 font-bold text-slate-900">
                      <div>
                        {c.name === '(sem nome)' ? (
                          <span className="italic font-normal text-slate-400">
                            Número não salvo
                          </span>
                        ) : (
                          c.name
                        )}
                      </div>
                      {c.contact_name && c.contact_name !== c.name && (
                        <div className="text-xs font-normal text-slate-500">{c.contact_name}</div>
                      )}
                    </td>
                    <td className="p-4 border-r border-slate-100 text-slate-600 font-mono text-xs">
                      {doc || '-'}
                    </td>
                    <td className="p-4 border-r border-slate-100 text-slate-700 font-mono text-xs">
                      {c.phone || '-'}
                    </td>
                    <td className="p-4 border-r border-slate-100">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {(() => {
                          const raw = (c.customer_type || '').toLowerCase()
                          if (raw === 'ambos') {
                            return (
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-indigo-100 text-indigo-800">
                                Ambos
                              </span>
                            )
                          }
                          if (raw === 'fornecedor') {
                            return (
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800">
                                Fornecedor
                              </span>
                            )
                          }
                          return (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-slate-100 text-slate-700">
                              Cliente
                            </span>
                          )
                        })()}
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-bold ${
                            resolvedType === 'PJ'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {resolvedType}
                        </span>
                        {c.source === 'erp' && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                            ERP
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-4 border-r border-slate-100 text-slate-500">
                      {c.email || '-'}
                    </td>
                    <td className="p-4 border-r border-slate-100">
                      <LeadSourceBadge source={c.lead_source} />
                    </td>
                    <td className="p-4 text-right space-x-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(`/clientes/${c.id}`)}
                      >
                        <Eye className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => openWhatsApp(c.phone, `Olá, ${c.name}!`)}
                        className="bg-emerald-500 hover:bg-emerald-600 text-white"
                      >
                        <MessageCircle className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(`/clientes/${c.id}/editar`)}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDelete(c.id, c.name)}
                          className="text-red-500"
                          disabled={deletingId === c.id}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {filtered.length > limite && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-sm text-slate-500">
            Mostrando {visiveis.length} de {filtered.length}
          </span>
          <Button variant="outline" onClick={() => setLimite((n) => n + 100)}>
            Mostrar mais 100
          </Button>
        </div>
      )}
    </div>
  )
}
