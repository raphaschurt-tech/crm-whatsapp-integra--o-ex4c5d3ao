import { useEffect, useMemo, useState } from 'react'
import {
  Users,
  RefreshCw,
  Search,
  UserPlus,
  Phone,
  BadgeCheck,
  Bus,
  ExternalLink,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'

// RH — Funcionários (somente os dados da pessoa)
//
// PEDIDO (30/11, corrigindo o que eu fiz errado): "Funcionários era pra aparecer
// somente os funcionários, os dados deles. Mas tá aparecendo o valor do vale
// transporte." Ele está certo: aqui é a ficha da pessoa. O vale tem a própria
// tela, em RH → Vale Transporte.
//
// Uma pessoa = UM cadastro em `customers`, com os papéis que tiver (cliente,
// fornecedor, funcionário — ou os três). Esta tela mostra quem tem o papel de
// funcionário.

interface Funcionario {
  id: string
  name: string
  contact_name?: string
  phone?: string
  email?: string
  cpf?: string
  roles?: string[]
  is_internal?: boolean
  internal_role?: string
  hire_date?: string
  souis_code?: string
  vale_active?: boolean
}

export default function RHFuncionariosPage() {
  const navigate = useNavigate()
  const [funcionarios, setFuncionarios] = useState<Funcionario[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')

  const carregar = async () => {
    setLoading(true)
    try {
      const pessoas = await pb.collection<Funcionario>('customers').getFullList({
        filter: 'roles ~ "funcionario" || is_internal = true',
        sort: 'name',
      })
      setFuncionarios(pessoas)
    } catch (err: any) {
      console.error('Erro ao carregar funcionários:', err)
      toast({
        title: 'Erro ao carregar',
        description: err?.message || 'Falha ao buscar os funcionários.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase()
    if (!q) return funcionarios
    return funcionarios.filter(
      (f) =>
        (f.name || '').toLowerCase().includes(q) ||
        (f.contact_name || '').toLowerCase().includes(q) ||
        (f.phone || '').includes(q.replace(/\D/g, '')),
    )
  }, [funcionarios, busca])

  const formatarTelefone = (tel?: string) => {
    const d = (tel || '').replace(/\D/g, '')
    if (d.length === 13) return `(${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`
    if (d.length === 12) return `(${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`
    return tel || '—'
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600" />
            RH — Funcionários
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Os dados de cada funcionário. O vale transporte fica em RH → Vale Transporte.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input
          placeholder="Buscar funcionário por nome ou telefone..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="pl-9"
        />
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
      ) : filtrados.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <UserPlus className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum funcionário encontrado</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Para alguém aparecer aqui, o cadastro dele precisa ter o papel{' '}
            <strong>funcionário</strong> — no mesmo registro que já é cliente ou fornecedor.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {filtrados.map((f) => {
            const papeis = Array.isArray(f.roles) ? f.roles.filter((r) => r !== 'funcionario') : []
            return (
              <div key={f.id} className="p-3.5 hover:bg-slate-50/70">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => navigate(`/clientes/${f.id}`)}
                        className="font-bold text-slate-900 text-sm hover:text-emerald-700 hover:underline text-left"
                        title="Abrir a ficha completa do cadastro"
                      >
                        {f.contact_name || f.name}
                      </button>
                      {f.internal_role && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-slate-50">
                          {f.internal_role}
                        </Badge>
                      )}
                      {papeis.map((p) => (
                        <Badge
                          key={p}
                          variant="outline"
                          className="text-[10px] px-1.5 py-0 bg-emerald-50 text-emerald-700 border-emerald-200"
                        >
                          {p}
                        </Badge>
                      ))}
                    </div>

                    <div className="flex items-center gap-x-4 gap-y-1 mt-1.5 flex-wrap text-[11px] text-slate-600">
                      <span className="flex items-center gap-1">
                        <Phone className="w-3 h-3 text-slate-400" />
                        {formatarTelefone(f.phone)}
                      </span>
                      {f.cpf && <span>CPF {f.cpf}</span>}
                      {f.email && <span>{f.email}</span>}
                      {f.hire_date && (
                        <span>
                          Admissão:{' '}
                          {String(f.hire_date).slice(0, 10).split('-').reverse().join('/')}
                        </span>
                      )}
                      {f.souis_code && (
                        <span className="flex items-center gap-1">
                          <BadgeCheck className="w-3 h-3 text-slate-400" />
                          Cód. SOU.IS {f.souis_code}
                        </span>
                      )}
                    </div>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`/clientes/${f.id}`)}
                    className="h-7 text-[11px] text-slate-600 shrink-0"
                    title="Abrir a ficha completa"
                  >
                    <ExternalLink className="w-3.5 h-3.5 mr-1" />
                    Ficha
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-start gap-2">
        <Bus className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
        <p className="text-[11px] text-slate-600">
          O valor do vale transporte de cada um fica em{' '}
          <button
            type="button"
            onClick={() => navigate('/rh/vale-transporte')}
            className="font-semibold text-emerald-700 hover:underline"
          >
            RH → Vale Transporte
          </button>
          .
        </p>
      </div>
    </div>
  )
}
