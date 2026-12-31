import React, { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/hooks/use-toast'
import { formatCurrency } from '@/lib/whatsapp'
import { createProductFromItem } from '@/services/financial'
import { getLightFamilyNames } from '@/services/families'
import { SearchableSelect } from '@/components/SearchableSelect'
import type { NfePriceQueueItem } from '@/types/crm'

export interface NfeCadastrarProdutoFormProps {
  item: NfePriceQueueItem
  onBack: () => void
  onSaved: () => void
}

/**
 * EAN capturado do XML (cEAN/cEANTrib gravados no raw_item_data do item da
 * fila pelo parser do nfe_pipeline). Pré-preenche o campo editável do
 * formulário: usa o primeiro que vier preenchido e não seja "SEM GTIN".
 */
function pickEanFromXmlItem(raw: unknown): string {
  const d = (raw || {}) as Record<string, unknown>
  const candidates = [d.cEAN, d.cEANTrib]
  for (const c of candidates) {
    const v = String(c ?? '').trim()
    if (v && v.toUpperCase() !== 'SEM GTIN') return v
  }
  return ''
}

// Formulário "Cadastrar a partir do XML" dentro do modal de Reconciliação de Item.
// Cria o produto ativo, grava o aprendizado (CNPJ + cProd -> SKU) e reconcilia o item.
// Regras do dono: família OBRIGATÓRIA (produto sem família não é aceito) e marca
// selecionada apenas entre as já cadastradas (sem digitação livre).
export function NfeCadastrarProdutoForm({ item, onBack, onSaved }: NfeCadastrarProdutoFormProps) {
  const { toast } = useToast()
  const [name, setName] = useState(item.description || '')
  const [ncm, setNcm] = useState((item.ncm || '').replace(/\D/g, ''))
  const [ean, setEan] = useState(() => pickEanFromXmlItem(item.raw_item_data))
  const [originalCode, setOriginalCode] = useState('')
  const [family, setFamily] = useState('')
  const [brand, setBrand] = useState('')
  const [saving, setSaving] = useState(false)

  const [familyOptions, setFamilyOptions] = useState<string[]>([])
  const [brandOptions, setBrandOptions] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    const loadOptions = async () => {
      try {
        const [fams, prods] = await Promise.all([
          getLightFamilyNames(),
          import('@/services/products').then((m) => m.getProducts()),
        ])
        if (cancelled) return
        setFamilyOptions(fams)
        const brands = new Set<string>()
        for (const p of prods) {
          const b = (p.brand || '').trim()
          if (b) brands.add(b)
        }
        setBrandOptions(Array.from(brands).sort((a, b) => a.localeCompare(b)))
      } catch (_) {
        if (!cancelled) {
          setFamilyOptions([])
          setBrandOptions([])
        }
      }
    }
    loadOptions()
    return () => {
      cancelled = true
    }
  }, [])

  const canSubmit = useMemo(() => Boolean(name.trim() && family && !saving), [name, family, saving])

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!name.trim()) {
      toast({
        title: 'Descrição obrigatória',
        description: 'Informe a descrição do produto, incluindo o carro/aplicação.',
        variant: 'destructive',
      })
      return
    }
    if (!family) {
      toast({
        title: 'Família obrigatória',
        description: 'Todo produto cadastrado no CRM deve estar vinculado a uma família.',
        variant: 'destructive',
      })
      return
    }
    if (saving) return
    setSaving(true)
    try {
      const res = await createProductFromItem(item.id, {
        name: name.trim(),
        family: family,
        brand: brand === 'none' ? '' : brand.trim(),
        ean: ean.trim(),
        ncm: ncm.trim(),
        supplier_code: item.supplier_code || '',
        original_code: originalCode.trim(),
      })
      if (res.success) {
        toast({
          title: 'Produto cadastrado!',
          description: `SKU ${res.sku} criado e item reconciliado. Aprendizado registrado para as próximas notas.`,
        })
        onSaved()
      } else {
        toast({
          title: 'Erro ao cadastrar',
          description: res.error || 'Falha ao cadastrar produto a partir do XML.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      toast({
        title: 'Erro',
        description: err?.message || 'Falha na requisição.',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 py-2" noValidate>
      <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs text-slate-700">
        <div className="font-bold text-slate-800">Dados do item no XML</div>
        <div className="grid grid-cols-2 gap-2 mt-2 text-[11px]">
          <div>
            Código do fornecedor (cProd): <strong>{item.supplier_code || '-'}</strong>
          </div>
          <div>
            Custo real NF: <strong>{formatCurrency(item.unit_cost)}</strong>
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="cadx-name" className="text-xs font-bold text-slate-700">
          Descrição do produto
        </Label>
        <Input
          id="cadx-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          autoComplete="off"
          className="h-9 text-xs"
        />
        <p className="text-[10px] text-slate-400">
          Vem da descrição do XML e continua editável — o XML não traz o carro/aplicação: inclua
          aqui o carro a que o produto se aplica antes de salvar.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="cadx-family" className="text-xs font-bold text-slate-700">
            Família <span className="text-red-600">*</span>
          </Label>
          <SearchableSelect
            id="cadx-family"
            ariaLabel="Família"
            value={family}
            onChange={setFamily}
            placeholder="Selecione a família..."
            noOptionsMessage="Nenhuma família cadastrada."
            emptyMessage="Nenhuma família encontrada para esta busca."
            options={familyOptions.map((f) => ({ value: f, label: f }))}
          />
          <p className="text-[10px] text-slate-400">
            Obrigatório — todo produto cadastrado no CRM deve estar vinculado a uma família.
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="cadx-brand" className="text-xs font-bold text-slate-700">
            Marca
          </Label>
          <SearchableSelect
            id="cadx-brand"
            ariaLabel="Marca"
            value={brand}
            onChange={setBrand}
            placeholder="Selecione a marca..."
            noOptionsMessage="Nenhuma marca cadastrada."
            emptyMessage="Nenhuma marca encontrada para esta busca."
            clearable
            options={[
              { value: 'none', label: 'Sem marca' },
              ...brandOptions.map((b) => ({ value: b, label: b })),
            ]}
          />
          <p className="text-[10px] text-slate-400">
            Somente marcas já cadastradas (ex.: DPA, Jahu, Axos) — sem digitação livre.
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="cadx-ncm" className="text-xs font-bold text-slate-700">
            NCM
          </Label>
          <Input
            id="cadx-ncm"
            type="text"
            inputMode="numeric"
            maxLength={8}
            value={ncm}
            onChange={(e) => setNcm(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs font-mono"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cadx-ean" className="text-xs font-bold text-slate-700">
            Código de barras (EAN) — opcional
          </Label>
          <Input
            id="cadx-ean"
            type="text"
            inputMode="numeric"
            value={ean}
            onChange={(e) => setEan(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs font-mono"
          />
          <p className="text-[10px] text-slate-400">
            {ean
              ? 'Pré-preenchido com o EAN do XML (cEAN/cEANTrib) — editável.'
              : 'XML sem EAN válido (vazio ou "SEM GTIN") — informe manualmente se houver.'}
          </p>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="cadx-original-code" className="text-xs font-bold text-slate-700">
            Código Original (OEM) — opcional
          </Label>
          <Input
            id="cadx-original-code"
            type="text"
            value={originalCode}
            onChange={(e) => setOriginalCode(e.target.value)}
            autoComplete="off"
            className="h-9 text-xs font-mono"
          />
          <p className="text-[10px] text-slate-400">
            Número OEM do fabricante — não vem do XML, digite manualmente se souber. Pode ficar em
            branco.
          </p>
        </div>
      </div>

      <div className="flex justify-between gap-2 pt-2">
        <Button type="button" variant="outline" size="sm" onClick={onBack} disabled={saving}>
          Voltar à busca
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={!canSubmit}
          className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
        >
          {saving ? 'Cadastrando...' : 'Cadastrar produto e reconciliar'}
        </Button>
      </div>
    </form>
  )
}
