'use client'
// Страница «Сырьё» — СПИСОК всех товаров с ценами и графиками.
// Раньше этот файл был страницей одного товара и требовал id из адреса,
// поэтому при заходе на /commodities сразу показывал «Товар не найден».
import { useEffect, useState, useCallback } from 'react'
import { createClient } from '@supabase/supabase-js'
import Link from 'next/link'
import { COMMODITIES, COMMODITY_CATEGORIES, formatPrice } from '@/lib/commodities'
import { loadWallet } from '@/lib/wallet'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

interface PriceRow {
  commodity_id: string
  price: number
  change_24h?: number
  high_24h?: number
  low_24h?: number
}

/** Мини-график по реальной истории цен */
function Sparkline({ data, up }: { data: number[]; up: boolean }) {
  if (!data || data.length < 2) {
    return <div className="h-10 w-full bg-zinc-800/30 rounded animate-pulse" />
  }
  const min = Math.min(...data), max = Math.max(...data)
  const range = max - min || 1
  const W = 160, H = 40
  const pts = data.map((v, i) =>
    `${(i / (data.length - 1)) * W},${H - ((v - min) / range) * (H - 6) - 3}`
  ).join(' ')
  const color = up ? '#22c55e' : '#ef4444'
  const id = `sg${up ? 'u' : 'd'}${Math.round(min * 100)}`
  return (
    <svg width={W} height={H} className="overflow-visible w-full" preserveAspectRatio="none" viewBox={`0 0 ${W} ${H}`}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${H} ${pts} ${W},${H}`} fill={`url(#${id})`} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function CommoditiesListPage() {
  const [prices, setPrices] = useState<Record<string, number>>({})
  const [changes, setChanges] = useState<Record<string, number>>({})
  const [history, setHistory] = useState<Record<string, number[]>>({})
  const [holdings, setHoldings] = useState<Record<string, number>>({})
  const [balance, setBalance] = useState(0)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<'name' | 'price' | 'change'>('name')
  const [category, setCategory] = useState<string>('all')

  const load = useCallback(async () => {
    // Текущие цены
    const { data: cur } = await sb.from('commodity_current_prices').select('*')
    const p: Record<string, number> = {}
    const ch: Record<string, number> = {}
    ;(cur || []).forEach((r: PriceRow) => {
      p[r.commodity_id] = Number(r.price) || 0
      ch[r.commodity_id] = Number(r.change_24h) || 0
    })
    setPrices(p); setChanges(ch)

    // История — берём последние точки по каждому товару
    const { data: hist } = await sb.from('commodity_prices')
      .select('commodity_id, price, created_at')
      .order('created_at', { ascending: false })
      .limit(1200)
    const h: Record<string, number[]> = {}
    ;(hist || []).forEach((r: any) => {
      if (!h[r.commodity_id]) h[r.commodity_id] = []
      if (h[r.commodity_id].length < 40) h[r.commodity_id].unshift(Number(r.price) || 0)
    })
    setHistory(h)

    // Мои запасы
    const w = await loadWallet()
    const pid = w.mapPlayerId || w.profileId
    setBalance(w.balance)
    if (pid) {
      const { data: hold } = await sb.from('commodity_holdings')
        .select('commodity_id, quantity').eq('user_id', pid)
      const hm: Record<string, number> = {}
      ;(hold || []).forEach((r: any) => { hm[r.commodity_id] = Number(r.quantity) || 0 })
      setHoldings(hm)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    // Обновляем цены в реальном времени
    const ch = sb.channel('commodities-list')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'commodity_current_prices' }, load)
      .subscribe()
    return () => { sb.removeChannel(ch) }
  }, [load])

  // Фильтр и сортировка
  let list = COMMODITIES.filter(c =>
    !search.trim() || c.name.toLowerCase().includes(search.trim().toLowerCase())
  )
  if (category !== 'all') list = list.filter(c => c.category === category)
  if (sort === 'price') {
    list = [...list].sort((a, b) => (prices[b.id] || b.basePrice) - (prices[a.id] || a.basePrice))
  } else if (sort === 'change') {
    list = [...list].sort((a, b) => (changes[b.id] || 0) - (changes[a.id] || 0))
  }

  // Стоимость портфеля
  const portfolioValue = COMMODITIES.reduce((sum, c) => {
    const q = holdings[c.id] || 0
    return sum + q * (prices[c.id] || c.basePrice)
  }, 0)

  return (
    <main className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      {/* Шапка */}
      <header className="border-b border-zinc-800 bg-[#12161c] px-4 md:px-6 py-3 sticky top-0 z-50">
        <div className="max-w-[1200px] mx-auto flex justify-between items-center flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <Link href="/market" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-white hover:border-zinc-500 transition-all">← Биржа</Link>
            <div className="h-5 w-[1px] bg-zinc-700" />
            <h1 className="text-amber-400 font-black text-xl italic tracking-tighter">🪙 СЫРЬЁ</h1>
          </div>
          <div className="flex items-center gap-3">
            <div className="bg-[#1e2329] border border-zinc-700 px-3 py-2 rounded-xl">
              <span className="text-[9px] text-zinc-500 uppercase font-bold mr-2">Баланс</span>
              <span className="text-sm font-mono font-black text-green-400">${balance.toLocaleString('ru')}</span>
            </div>
            <div className="bg-[#1e2329] border border-zinc-700 px-3 py-2 rounded-xl">
              <span className="text-[9px] text-zinc-500 uppercase font-bold mr-2">Запасы</span>
              <span className="text-sm font-mono font-black text-amber-400">${Math.round(portfolioValue).toLocaleString('ru')}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Бегущая строка с ценами */}
      <div className="bg-[#1e2329] border-b border-zinc-800 py-1.5 overflow-hidden">
        <div className="flex gap-5 px-4 text-[10px] font-bold overflow-x-auto whitespace-nowrap scrollbar-none">
          {COMMODITIES.map(c => {
            const p = prices[c.id] ?? c.basePrice
            const ch = changes[c.id] || 0
            return (
              <span key={c.id} className="shrink-0 flex items-center gap-1">
                {c.emoji} <span className="text-zinc-400">{c.name}</span>
                <span className="text-white">{formatPrice(p)}</span>
                <span className={ch >= 0 ? 'text-green-400' : 'text-red-400'}>
                  {ch >= 0 ? '+' : ''}{ch.toFixed(2)}%
                </span>
              </span>
            )
          })}
        </div>
      </div>

      <div className="max-w-[1200px] mx-auto p-4 md:p-6">
        {/* Категории */}
        <div className="flex gap-2 mb-4 overflow-x-auto pb-1 scrollbar-none">          <button onClick={() => setCategory('all')}
            className={`shrink-0 px-4 py-2 rounded-xl text-xs font-black uppercase transition-all ${category === 'all' ? 'bg-amber-500 text-black' : 'bg-[#12161c] border border-zinc-800 text-zinc-400 hover:border-zinc-600'}`}>
            Все ({COMMODITIES.length})
          </button>
          {COMMODITY_CATEGORIES.map(cat => {
            const n = COMMODITIES.filter(c => c.category === cat.id).length
            return (
              <button key={cat.id} onClick={() => setCategory(cat.id)}
                className={`shrink-0 px-4 py-2 rounded-xl text-xs font-black uppercase transition-all ${category === cat.id ? 'bg-amber-500 text-black' : 'bg-[#12161c] border border-zinc-800 text-zinc-400 hover:border-zinc-600'}`}>
                {cat.label} ({n})
              </button>
            )
          })}
        </div>

        {/* Поиск и сортировка */}
        <div className="flex flex-wrap gap-3 mb-5">
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Поиск товара..."
            className="flex-1 min-w-[200px] bg-[#12161c] border border-zinc-800 rounded-xl px-4 py-2.5 text-white outline-none focus:border-amber-500/50" />
          <div className="flex gap-2">
            {([['name', 'По названию'], ['price', 'По цене'], ['change', 'По росту']] as const).map(([k, label]) => (
              <button key={k} onClick={() => setSort(k)}
                className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase transition-all ${sort === k ? 'bg-amber-500 text-black' : 'bg-[#12161c] border border-zinc-800 text-zinc-400 hover:border-zinc-600'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-40 bg-[#12161c] border border-zinc-800 rounded-2xl animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {list.map(c => {
              const p = prices[c.id] ?? c.basePrice
              const ch = changes[c.id] || 0
              const up = ch >= 0
              const mine = holdings[c.id] || 0
              const hist = history[c.id] || []
              return (
                <Link key={c.id} href={`/commodities/${c.id}`}
                  className="bg-[#12161c] border border-zinc-800 hover:border-amber-500/50 rounded-2xl p-5 transition-all group">
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex items-center gap-3">
                      <span className="text-3xl">{c.emoji}</span>
                      <div>
                        <p className="font-black text-white">{c.name}</p>
                        <p className="text-[10px] text-zinc-500">{c.unit}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="font-mono font-black text-white">{formatPrice(p)}</p>
                      <p className={`text-[11px] font-bold ${up ? 'text-green-400' : 'text-red-400'}`}>
                        {up ? '▲' : '▼'} {Math.abs(ch).toFixed(2)}%
                      </p>
                    </div>
                  </div>

                  <Sparkline data={hist} up={up} />

                  <div className="flex justify-between items-center mt-3 pt-3 border-t border-zinc-800">
                    <span className="text-[10px] text-zinc-500">
                      {mine > 0 ? `У вас: ${mine.toFixed(2)} ${c.unit}` : 'Нет в запасах'}
                    </span>
                    <span className="text-[10px] font-black text-amber-500 opacity-0 group-hover:opacity-100 transition-opacity">
                      Торговать →
                    </span>
                  </div>
                </Link>
              )
            })}
          </div>
        )}

        {!loading && list.length === 0 && (
          <div className="text-center py-20 text-zinc-600">
            <p className="text-4xl mb-3">🔍</p>
            <p>Ничего не найдено по запросу «{search}»</p>
          </div>
        )}
      </div>
    </main>
  )
}
