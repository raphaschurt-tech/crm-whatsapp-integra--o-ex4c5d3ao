import React, { useMemo, useState } from 'react'
import { Check, ChevronsUpDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export interface SearchableSelectOption {
  value: string
  label: string
}

export interface SearchableSelectProps {
  /** aria-label para o gatilho (o Label visual fica fora do combobox) */
  ariaLabel: string
  value: string
  onChange: (value: string) => void
  options: SearchableSelectOption[]
  placeholder: string
  /** Texto exibido quando nenhum item casa com a busca */
  emptyMessage?: string
  /** Texto exibido quando não há opções cadastradas */
  noOptionsMessage?: string
  disabled?: boolean
  /** Se informado, mostra um botão "X" para limpar a seleção */
  clearable?: boolean
  id?: string
}

/**
 * Combobox com campo de busca (padrão shadcn: Popover + Command).
 * Digitação filtra as opções (case-insensitive, ignora acentos, contains).
 * Seleção marca o valor e fecha; com clearable, botão "X" limpa a seleção
 * voltando ao placeholder.
 */
export function SearchableSelect({
  ariaLabel,
  value,
  onChange,
  options,
  placeholder,
  emptyMessage = 'Nenhum resultado encontrado.',
  noOptionsMessage,
  disabled = false,
  clearable = false,
  id,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  const selected = useMemo(() => options.find((o) => o.value === value), [options, value])

  // Filtro case-insensitive, ignora acentos, contains.
  const filtered = useMemo(() => {
    const q = search
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
    if (!q) return options
    return options.filter((o) =>
      o.label
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .includes(q),
    )
  }, [options, search])

  const showClear = clearable && Boolean(value) && !disabled && !open

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="relative w-full">
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            disabled={disabled}
            className={cn(
              'h-9 w-full justify-between px-3 font-normal text-xs',
              !selected && 'text-slate-400',
            )}
          >
            <span className="truncate">{selected ? selected.label : placeholder}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        {showClear && (
          <button
            type="button"
            aria-label="Limpar seleção"
            onClick={(e) => {
              e.stopPropagation()
              onChange('')
            }}
            className="absolute right-8 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-slate-400 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-500"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <PopoverContent className="w-[--radix-popover-trigger-width] min-w-[200px] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Buscar..." value={search} onValueChange={setSearch} />
          <CommandList className="max-h-60">
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-400">
                {noOptionsMessage || 'Nenhuma opção cadastrada.'}
              </div>
            ) : filtered.length === 0 ? (
              <CommandEmpty>{emptyMessage}</CommandEmpty>
            ) : (
              <CommandGroup>
                {filtered.map((o) => (
                  <CommandItem
                    key={o.value}
                    value={o.value}
                    onSelect={() => {
                      onChange(o.value === value ? '' : o.value)
                      setOpen(false)
                      setSearch('')
                    }}
                    className="text-xs"
                  >
                    <Check
                      className={cn(
                        'mr-2 h-4 w-4',
                        value === o.value ? 'opacity-100' : 'opacity-0',
                      )}
                    />
                    {o.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
