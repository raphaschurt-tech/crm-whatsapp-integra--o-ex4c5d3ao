import { useEffect, useState } from 'react'
import { Plus, Save, Trash2, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'
import type { Service } from '@/types/crm'

const criar = async (data: Partial<Service>): Promise<Service> => {
  return pb.collection<Service>('services').create({ active: true, ...data })
}

const atualizar = async (id: string, data: Partial<Service>): Promise<Service> => {
  return pb.collection<Service>('services').update(id, data)
}

const apagar = async (id: string): Promise<void> => {
  await pb.collection<Service>('services').delete(id)
}

const todos = async (): Promise<Service[]> => {
  return pb.collection<Service>('services').getFullList({ sort: 'name' })
}

const formatCurrency = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0)

export default function ServicesPage() {
  const [items, setItems] = useState<Service[]>([])
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState<string | null>(null)

  const load = async () => {
    setLoading(true)
    setItems(await todos())
    setLoading(false)
  }

  useEffect(() => {
    load()
  }, [])

  const patch = (id: string, field: keyof Service, value: unknown) => {
    setItems((prev) => prev.map((s) => (s.id === id ? { ...s, [field]: value } : s)))
  }

  const salvar = async (s: Service) => {
    setSavingId(s.id)
    try {
      await atualizar(s.id, {
        name: s.name,
        description: s.description || '',
        price: Number(s.price) || 0,
        cost: Number(s.cost) || 0,
        duration_minutes: Number(s.duration_minutes) || 0,
        service_group: s.service_group || '',
        ctrib_nac: s.ctrib_nac || '',
        nbs_code: s.nbs_code || '',
        municipal_service_code: s.municipal_service_code || '',
        iss_percent: Number(s.iss_percent) || 0,
        active: s.active !== false,
        notes: s.notes || '',
      })
      toast({ title: 'Serviço salvo', description: s.name })
    } catch (e: unknown) {
      toast({
        title: 'Não salvou',
        description: e instanceof Error ? e.message : String(e),
        variant: 'destructive',
      })
    } finally {
      setSavingId(null)
    }
  }

  const novo = async () => {
    try {
      const s = await criar({
        name: 'Novo serviço',
        price: 0,
        ctrib_nac: '140101',
        nbs_code: '120013900',
        active: true,
      })
      setItems((prev) => [...prev, s])
    } catch (e: unknown) {
      toast({
        title: 'Não criou',
        description: e instanceof Error ? e.message : String(e),
        variant: 'destructive',
      })
    }
  }

  const remover = async (s: Service) => {
    if (!window.confirm('Apagar o serviço "' + s.name + '"?')) return
    try {
      await apagar(s.id)
      setItems((prev) => prev.filter((x) => x.id !== s.id))
    } catch (e: unknown) {
      toast({
        title: 'Não apagou',
        description: e instanceof Error ? e.message : String(e),
        variant: 'destructive',
      })
    }
  }

  const semPreco = items.filter((s) => !(Number(s.price) > 0)).length

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Wrench className="h-5 w-5" /> Serviços
          </h1>
          <p className="text-sm text-slate-500">
            {items.length} serviços · {semPreco} sem preço. O preço é livre: cada serviço tem o seu.
          </p>
        </div>
        <Button onClick={novo}>
          <Plus className="h-4 w-4 mr-1" /> Novo serviço
        </Button>
      </div>

      {semPreco > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <strong>{semPreco} serviço(s) sem preço.</strong> No orçamento o preço pode ser digitado à
          mão, mas cadastrar aqui evita digitar toda vez.
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-500">Carregando…</p>
      ) : (
        <div className="space-y-3">
          {items.map((s) => (
            <Card key={s.id}>
              <CardHeader className="py-3">
                <CardTitle className="text-base flex flex-wrap items-center justify-between gap-2">
                  <Input
                    value={s.name || ''}
                    onChange={(e) => patch(s.id, 'name', e.target.value)}
                    className="max-w-md font-semibold"
                  />
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-emerald-700">
                      {formatCurrency(Number(s.price) || 0)}
                    </span>
                    <Button size="sm" onClick={() => salvar(s)} disabled={savingId === s.id}>
                      <Save className="h-4 w-4 mr-1" />
                      {savingId === s.id ? 'Salvando…' : 'Salvar'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remover(s)}>
                      <Trash2 className="h-4 w-4 text-rose-600" />
                    </Button>
                  </div>
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 md:grid-cols-6 gap-3">
                <div className="md:col-span-2 space-y-1">
                  <Label className="text-xs">Preço (R$) — livre</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={s.price ?? 0}
                    onChange={(e) => patch(s.id, 'price', e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Custo (R$)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={s.cost ?? 0}
                    onChange={(e) => patch(s.id, 'cost', e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">ISS %</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={s.iss_percent ?? 0}
                    onChange={(e) => patch(s.id, 'iss_percent', e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Duração (min)</Label>
                  <Input
                    type="number"
                    value={s.duration_minutes ?? 0}
                    onChange={(e) => patch(s.id, 'duration_minutes', e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Ativo</Label>
                  <select
                    value={s.active === false ? 'nao' : 'sim'}
                    onChange={(e) => patch(s.id, 'active', e.target.value === 'sim')}
                    className="w-full h-10 rounded-md border border-slate-200 bg-white px-2 text-sm"
                  >
                    <option value="sim">Sim</option>
                    <option value="nao">Não</option>
                  </select>
                </div>
                <div className="md:col-span-3 space-y-1">
                  <Label className="text-xs">Descrição</Label>
                  <Input
                    value={s.description || ''}
                    onChange={(e) => patch(s.id, 'description', e.target.value)}
                    placeholder="O que está incluso"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Cód. tributação nacional</Label>
                  <Input
                    value={s.ctrib_nac || ''}
                    onChange={(e) => patch(s.id, 'ctrib_nac', e.target.value)}
                    placeholder="140101"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">NBS</Label>
                  <Input
                    value={s.nbs_code || ''}
                    onChange={(e) => patch(s.id, 'nbs_code', e.target.value)}
                    placeholder="120013900"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Cód. municipal (opcional)</Label>
                  <Input
                    value={s.municipal_service_code || ''}
                    onChange={(e) => patch(s.id, 'municipal_service_code', e.target.value)}
                    placeholder="se a prefeitura exigir"
                  />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
