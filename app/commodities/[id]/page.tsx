'use client'
// Страница одного товара: график с РЕАЛЬНОЙ историей цен, торговля.
import { useEffect, useState, useRef, useCallback } from 'react'
import { createClient } from '@supabase/supabase-js'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { toast } from '../../components/Notifications'
import { COMMODITIES, formatPrice } from '@/lib/commodities'
import { loadWallet, changeBalance } from '@/lib/wallet'
import { loadPayCurrencies, usdToCurrency, payWith, type CurrencyOption } from '@/lib/pay'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

interface Candle { time: string; open: number; high: number; low: number; close: number }

/** Свечной график по реальной истории */
function CandleChart({ candles }: { candles: Candle[] }) {
  if (!candles || candles.length < 2) {
    return <div className="w-full h-full flex items-center justify-center text-zinc-600 text-sm">Собираем историю цен...</div>
  }
  const W = 900, H = 320, padL = 8, padR = 78, padT = 16, padB = 28
  const cW = W - padL - padR, cH = H - padT - padB
  const allP = candles.flatMap(c => [c.high, c.low])
  const minP = Math.min(...allP), maxP = Math.max(...allP), range = maxP - minP || 1
  const toY = (p: number) => padT + (1 - (p - minP) / range) * cH
  const gap = cW / candles.length
  const bW = Math.max(2, gap * 0.65)
  const gridPs = Array.from({ length: 6 }, (_, i) => minP + (range / 5) * i)
  const last = candles[candles.length - 1]
  const isLastUp = last.close >= last.open

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none">
      {gridPs.map((p, i) => {
        const y = toY(p)
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth="0.8" strokeDasharray="5,5" />
            <text x={W - padR + 6} y={y + 4} fill="#52525b" fontSize="9.5" fontFamily="monospace">
              {formatPrice(p).replace('$', '')}
            </text>
          </g>
        )
      })}
      {candles.map((c, i) => {
        const x = padL + i * gap + gap / 2
        const up = c.close >= c.open
        const col = up ? '#22c55e' : '#ef4444'
        const oY = toY(c.open), clY = toY(c.close)
        const bTop = Math.min(oY, clY), bH = Math.max(1.5, Math.abs(clY - oY))
        return (
          <g key={i}>
            <line x1={x} y1={toY(c.high)} x2={x} y2={toY(c.low)} stroke={col} strokeWidth="1.2" />
            <rect x={x - bW / 2} y={bTop} width={bW} height={bH} fill={col} rx="1" />
          </g>
        )
      })}
      {(() => {
        const y = toY(last.close)
        const c = isLastUp ? '#22c55e' : '#ef4444'
        return (
          <>
            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={c} strokeWidth="0.8" strokeDasharray="3,3" opacity="0.8" />
            <rect x={W - padR + 1} y={y - 10} width={padR - 3} height={20} fill={c} rx="3" />
            <text x={W - padR + 5} y={y + 4} fill="black" fontSize="9" fontFamily="monospace" fontWeight="bold">
              {formatPrice(last.close).replace('$', '')}
            </text>
          </>
        )
      })()}
      {candles.filter((_, i) => i % Math.max(1, Math.floor(candles.length / 7)) === 0).map((c, i) => {
        const origI = candles.indexOf(c)
        const x = padL + origI * gap + gap / 2
        const t = new Date(c.time)
        return (
          <text key={i} x={x} y={H - 6} fill="#52525b" fontSize="8.5" textAnchor="middle" fontFamily="monospace">
            {`${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`}
          </text>
        )
      })}
    </svg>
  )
}

/** Линейный график */
function LineChart({ data }: { data: number[] }) {
  if (!data || data.length < 2) return <div className="w-full h-full bg-zinc-900/30 rounded animate-pulse" />
  const W = 900, H = 280, pad = 50
  const min = Math.min(...data), max = Math.max(...data), range = max - min || 1
  const cW = W - pad * 2, cH = H - pad
  const pts = data.map((v, i) => ({ x: pad + (i / (data.length - 1)) * cW, y: pad / 2 + (1 - (v - min) / range) * cH }))
  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ')
  const areaD = `${pathD} L${pts[pts.length - 1].x},${H} L${pts[0].x},${H} Z`
  const up = data[data.length - 1] >= data[0]
  const col = up ? '#22c55e' : '#ef4444'
  const gridPs = Array.from({ length: 5 }, (_, i) => min + (range / 4) * i)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none">
      <defs>
        <linearGradient id="lgc" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={col} stopOpacity="0.3" />
          <stop offset="100%" stopColor={col} stopOpacity="0" />
        </linearGradient>
      </defs>
      {gridPs.map((p, i) => {
        const y = pad / 2 + (1 - (p - min) / range) * cH
        return <line key={i} x1={pad} y1={y} x2={W - pad} y2={y} stroke="#27272a" strokeWidth="0.8" strokeDasharray="5,5" />
      })}
      <path d={areaD} fill="url(#lgc)" />
      <path d={pathD} fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r="4" fill={col} stroke="#0b0e11" strokeWidth="2" />
    </svg>
  )
}

export default function CommodityDetailPage() {
  const params = useParams<{ id: string }>()
  const id = params?.id
  const c = COMMODITIES.find(x => x.id === id)

  const [player, setPlayer] = useState<any>(null)
  const [myHolding, setMyHolding] = useState<any>(null)
  const [candles, setCandles] = useState<Candle[]>([])
  const [curPrice, setCurPrice] = useState(0)
  const [change24h, setChange24h] = useState(0)
  const [high24h, setHigh24h] = useState(0)
  const [low24h, setLow24h] = useState(0)
  const [chartType, setChartType] = useState<'candle' | 'line'>('candle')
  const [tradeMode, setTradeMode] = useState<'buy' | 'sell' | null>(null)
  const [tradeQty, setTradeQty] = useState('')
  const [loading, setLoading] = useState(false)
  const [historyCount, setHistoryCount] = useState(0)
  // Валюты, которыми можно платить (USD + свои валюты по курсу)
  const [payCurrencies, setPayCurrencies] = useState<CurrencyOption[]>([])
  const [payWith_, setPayWith_] = useState('USD')

  const timerRef = useRef<NodeJS.Timeout | null>(null)

  const fetchPlayer = useCallback(async () => {
    const w = await loadWallet()
    const pid = w.mapPlayerId || w.profileId
    if (!pid) return
    setPlayer({ id: pid, balance: w.balance })
    // Подтягиваем доступные валюты для оплаты
    setPayCurrencies(await loadPayCurrencies())
    if (!c) return
    const { data: h } = await sb.from('commodity_holdings')
      .select('*').eq('user_id', pid).eq('commodity_id', c.id).maybeSingle()
    setMyHolding(h)
  }, [c?.id])

  /** Загружаем РЕАЛЬНУЮ историю цен из базы и строим свечи */
  const loadHistory = useCallback(async () => {
    if (!c) return
    const { data: rows } = await sb.from('commodity_prices')
      .select('price, created_at')
      .eq('commodity_id', c.id)
      .order('created_at', { ascending: true })
      .limit(200)

    setHistoryCount(rows?.length || 0)

    if (rows && rows.length >= 2) {
      // Группируем точки в свечи по минутам
      const byMinute = new Map<string, number[]>()
      rows.forEach((r: any) => {
        const d = new Date(r.created_at)
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}-${d.getMinutes()}`
        if (!byMinute.has(key)) byMinute.set(key, [])
        byMinute.get(key)!.push(Number(r.price) || 0)
      })
      const built: Candle[] = []
      byMinute.forEach((vals, key) => {
        const [y, mo, d, h, mi] = key.split('-').map(Number)
        const time = new Date(y, mo, d, h, mi).toISOString()
        built.push({
          time,
          open: vals[0],
          close: vals[vals.length - 1],
          high: Math.max(...vals),
          low: Math.min(...vals),
        })
      })
      built.sort((a, b) => +new Date(a.time) - +new Date(b.time))
      setCandles(built)
    } else {
      // Истории ещё нет — показываем одну точку текущей цены
      const { data: cur } = await sb.from('commodity_current_prices')
        .select('*').eq('commodity_id', c.id).maybeSingle()
      if (cur) {
        const p = Number(cur.price) || c.basePrice
        setCandles([{ time: new Date().toISOString(), open: p, close: p, high: p, low: p }])
      }
    }

    // Текущая цена и статистика
    const { data: cur } = await sb.from('commodity_current_prices')
      .select('*').eq('commodity_id', c.id).maybeSingle()
    if (cur) {
      setCurPrice(Number(cur.price) || 0)
      setChange24h(Number(cur.change_24h) || 0)
      setHigh24h(Number(cur.high_24h) || Number(cur.price) || 0)
      setLow24h(Number(cur.low_24h) || Number(cur.price) || 0)
    }
  }, [c?.id])

  useEffect(() => {
    if (!c) return
    fetchPlayer(); loadHistory()
    const ch = sb.channel('commodity-detail-' + c.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'commodity_prices' }, loadHistory)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'commodity_current_prices' }, loadHistory)
      .subscribe()
    timerRef.current = setInterval(() => { loadHistory(); fetchPlayer() }, 15000)
    return () => { sb.removeChannel(ch); if (timerRef.current) clearInterval(timerRef.current) }
  }, [c?.id, loadHistory, fetchPlayer])

  // Если товар не найден — понятная страница, а не зависание
  if (!c) {
    return (
      <main className="min-h-screen bg-[#0b0e11] flex items-center justify-center text-white">
        <div className="text-center">
          <p className="text-5xl mb-4">🔍</p>
          <p className="text-red-400 text-xl font-bold mb-2">Товар не найден</p>
          <p className="text-zinc-500 text-sm mb-6">Возможно, ссылка устарела</p>
          <Link href="/commodities" className="inline-block bg-amber-500 text-black px-6 py-3 rounded-xl font-black">
            ← Ко всем товарам
          </Link>
        </div>
      </main>
    )
  }

  const executeTrade = async () => {
    if (!player || !tradeQty || !tradeMode) return
    const qty = parseFloat(tradeQty)
    const price = curPrice || c.basePrice
    const total = Math.round(price * qty * 100) / 100
    if (isNaN(qty) || qty <= 0) return
    setLoading(true)
    try {
      if (tradeMode === 'buy') {
        // Оплата выбранной валютой (USD или своя валюта по курсу)
        const cur = payCurrencies.find(p => p.code === payWith_) || payCurrencies[0]
        if (!cur) { setLoading(false); return toast.error('Не найдена валюта для оплаты') }
        if (cur.code === 'USD' && player.balance < total) {
          setLoading(false); return toast.error(`Нужно $${total.toFixed(2)}, у вас $${player.balance.toFixed(2)}`)
        }
        const pay = await payWith(total, cur)
        if (!pay.ok) { setLoading(false); return toast.error(pay.error || 'Не удалось оплатить') }
        if (myHolding) {
          const nQ = myHolding.quantity + qty
          const nA = Math.round(((myHolding.avg_buy_price * myHolding.quantity) + total) / nQ * 100) / 100
          await sb.from('commodity_holdings').update({ quantity: nQ, avg_buy_price: nA, updated_at: new Date().toISOString() }).eq('id', myHolding.id)
        } else {
          await sb.from('commodity_holdings').insert([{ user_id: player.id, commodity_id: c.id, quantity: qty, avg_buy_price: price }])
        }
        const imp = Math.min(0.05, qty / 10000 * 0.02)
        const newP = Math.round(price * (1 + imp) * 1000) / 1000
        await sb.from('commodity_current_prices').update({ price: newP, updated_at: new Date().toISOString() }).eq('commodity_id', c.id)
        // Пишем в историю — из неё строятся графики
        await sb.from('commodity_prices').insert([{ commodity_id: c.id, price: newP, change_percent: Math.round(imp * 10000) / 100 }])
        await sb.from('commodity_transactions').insert([{ user_id: player.id, commodity_id: c.id, transaction_type: 'buy', quantity: qty, price_per_unit: price, total_amount: total, price_impact: Math.round(imp * 10000) / 100 }])
      } else {
        if (!myHolding || myHolding.quantity < qty) { setLoading(false); return toast.error('Недостаточно товара!') }
        const nb = await changeBalance(total)
        if (nb === null) { setLoading(false); return toast.error('Не удалось начислить деньги') }
        const nQ = Math.round((myHolding.quantity - qty) * 1000) / 1000
        if (nQ <= 0) await sb.from('commodity_holdings').delete().eq('id', myHolding.id)
        else await sb.from('commodity_holdings').update({ quantity: nQ, updated_at: new Date().toISOString() }).eq('id', myHolding.id)
        const imp = Math.min(0.05, qty / 10000 * 0.02)
        const newP = Math.max(price * 0.01, Math.round(price * (1 - imp) * 1000) / 1000)
        await sb.from('commodity_current_prices').update({ price: newP, updated_at: new Date().toISOString() }).eq('commodity_id', c.id)
        await sb.from('commodity_prices').insert([{ commodity_id: c.id, price: newP, change_percent: -Math.round(imp * 10000) / 100 }])
        await sb.from('commodity_transactions').insert([{ user_id: player.id, commodity_id: c.id, transaction_type: 'sell', quantity: qty, price_per_unit: price, total_amount: total, price_impact: -Math.round(imp * 10000) / 100 }])
      }
      setTradeMode(null); setTradeQty('')
      await fetchPlayer(); await loadHistory()
    } catch (err) { toast.error('Ошибка: ' + err) }
    setLoading(false)
  }

  const isUp = change24h >= 0
  const lineData = candles.map(x => x.close)
  const holdingValue = myHolding ? myHolding.quantity * curPrice : 0
  const holdingCost = myHolding ? myHolding.quantity * myHolding.avg_buy_price : 0
  const pnl = holdingValue - holdingCost

  return (
    <main className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      <header className="border-b border-zinc-800 bg-[#12161c] px-4 md:px-6 py-3 sticky top-0 z-50">
        <div className="max-w-[1200px] mx-auto flex justify-between items-center flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <Link href="/commodities" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-white hover:border-zinc-500 transition-all">← Сырьё</Link>
            <div className="h-5 w-[1px] bg-zinc-700" />
            <h1 className="text-amber-400 font-black text-xl italic">{c.emoji} {c.name}</h1>
          </div>
          {player && (
            <div className="bg-[#1e2329] border border-zinc-700 px-3 py-2 rounded-xl">
              <span className="text-[9px] text-zinc-500 uppercase font-bold mr-2">Баланс</span>
              <span className="text-sm font-mono font-black text-green-400">${player.balance.toLocaleString('ru')}</span>
            </div>
          )}
        </div>
      </header>

      <div className="max-w-[1200px] mx-auto p-4 md:p-6">
        {/* Цена и статистика */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-4">
            <p className="text-[10px] text-zinc-500 uppercase font-bold mb-1">Цена</p>
            <p className="text-2xl font-mono font-black text-white">{formatPrice(curPrice || c.basePrice)}</p>
            <p className={`text-xs font-bold ${isUp ? 'text-green-400' : 'text-red-400'}`}>
              {isUp ? '▲' : '▼'} {Math.abs(change24h).toFixed(2)}%
            </p>
          </div>
          <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-4">
            <p className="text-[10px] text-zinc-500 uppercase font-bold mb-1">Максимум</p>
            <p className="text-xl font-mono font-black text-green-400">{formatPrice(high24h || curPrice)}</p>
          </div>
          <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-4">
            <p className="text-[10px] text-zinc-500 uppercase font-bold mb-1">Минимум</p>
            <p className="text-xl font-mono font-black text-red-400">{formatPrice(low24h || curPrice)}</p>
          </div>
          <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-4">
            <p className="text-[10px] text-zinc-500 uppercase font-bold mb-1">Точек истории</p>
            <p className="text-xl font-mono font-black text-amber-400">{historyCount}</p>
          </div>
        </div>

        {/* График */}
        <div className="bg-[#12161c] border border-zinc-800 rounded-2xl mb-5">
          <div className="p-4 border-b border-zinc-800 flex justify-between items-center flex-wrap gap-2">
            <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">График цены</h3>
            <div className="flex gap-1">
              {([['candle', '🕯️ Свечи'], ['line', '📈 Линия']] as const).map(([t, l]) => (
                <button key={t} onClick={() => setChartType(t)}
                  className={`px-3 py-1 rounded-lg text-[10px] font-black transition-all ${chartType === t ? 'bg-zinc-700 text-white' : 'text-zinc-500 hover:bg-zinc-800'}`}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="p-4 h-[300px] md:h-[400px]">
            {chartType === 'candle' ? <CandleChart candles={candles} /> : <LineChart data={lineData} />}
          </div>
          {historyCount < 5 && (
            <div className="px-4 pb-4 text-[11px] text-amber-500/80">
              ⓘ История только начинает собираться — график будет наполняться по мере торгов.
            </div>
          )}
        </div>

        {/* Моя позиция */}
        {myHolding && (
          <div className="bg-[#12161c] border border-amber-500/30 rounded-2xl p-5 mb-5">
            <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-3">Моя позиция</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <p className="text-[10px] text-zinc-500 mb-1">Количество</p>
                <p className="font-mono font-black text-white">{myHolding.quantity.toFixed(2)} {c.unit}</p>
              </div>
              <div>
                <p className="text-[10px] text-zinc-500 mb-1">Средняя цена</p>
                <p className="font-mono font-black text-white">{formatPrice(myHolding.avg_buy_price)}</p>
              </div>
              <div>
                <p className="text-[10px] text-zinc-500 mb-1">Стоимость</p>
                <p className="font-mono font-black text-white">${holdingValue.toFixed(2)}</p>
              </div>
              <div>
                <p className="text-[10px] text-zinc-500 mb-1">Прибыль</p>
                <p className={`font-mono font-black ${pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                  {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Торговля */}
        <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-5">
          <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-4">Торговля</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-green-900/10 border border-green-800/30 rounded-xl p-4">
              <p className="text-[10px] text-green-400 font-black uppercase mb-3">▲ Купить</p>

              {/* Выбор валюты оплаты */}
              {payCurrencies.length > 1 && (
                <div className="mb-3">
                  <p className="text-[10px] text-zinc-500 mb-1.5">Оплата</p>
                  <div className="flex flex-wrap gap-1.5">
                    {payCurrencies.map(pc => (
                      <button key={pc.code} onClick={() => setPayWith_(pc.code)}
                        className={`px-2.5 py-1.5 rounded-lg text-[10px] font-black transition-all ${payWith_ === pc.code ? 'bg-green-500 text-black' : 'bg-zinc-800 border border-zinc-700 text-zinc-400 hover:border-zinc-500'}`}>
                        {pc.emoji} {pc.code}
                        <span className="ml-1 opacity-70">
                          {pc.code === 'USD' ? `$${pc.amount.toFixed(0)}` : pc.amount.toFixed(2)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 mb-3">
                <button onClick={() => setTradeQty(q => {
                  const cur = parseFloat(q || '0')
                  return String(Math.max(0.01, Math.round(((isNaN(cur) ? 0 : cur) - 1) * 100) / 100))
                })} className="w-10 h-10 bg-zinc-800 rounded-xl font-black text-lg border border-zinc-700 shrink-0">−</button>
                <input type="number" value={tradeMode === 'buy' ? tradeQty : ''} min="0.01" step="0.01"
                  onFocus={() => setTradeMode('buy')}
                  onChange={e => { setTradeMode('buy'); setTradeQty(e.target.value) }}
                  placeholder="0"
                  className="flex-1 bg-[#1e2329] border border-zinc-700 p-2 rounded-xl text-center text-white font-mono font-bold outline-none focus:border-green-500/50" />
                <button onClick={() => { setTradeMode('buy'); setTradeQty(q => String(Math.round((parseFloat(q || '0') + 1) * 100) / 100)) }}
                  className="w-10 h-10 bg-zinc-800 rounded-xl font-black text-lg border border-zinc-700 shrink-0">+</button>
              </div>
              {tradeMode === 'buy' && tradeQty && parseFloat(tradeQty) > 0 && (
                <p className="text-xs text-zinc-500 mb-2">
                  = <span className="text-white font-mono">${(curPrice * parseFloat(tradeQty)).toFixed(2)}</span>
                  {payWith_ !== 'USD' && (() => {
                    const pc = payCurrencies.find(p => p.code === payWith_)
                    if (!pc) return null
                    const need = usdToCurrency(curPrice * parseFloat(tradeQty), pc.rate)
                    return <span className="ml-2 text-amber-400 font-mono">({need.toFixed(4)} {pc.code})</span>
                  })()}
                </p>
              )}
              <button onClick={executeTrade} disabled={loading || !tradeQty || parseFloat(tradeQty) <= 0}
                className="w-full py-3 bg-green-500 hover:bg-green-400 text-black rounded-xl font-black text-sm uppercase transition-all disabled:opacity-40">
                {loading && tradeMode === 'buy' ? '⏳...' : `Купить ${c.name}`}
              </button>
            </div>

            <div className="bg-red-900/10 border border-red-800/30 rounded-xl p-4">
              <p className="text-[10px] text-red-400 font-black uppercase mb-1">▼ Продать</p>
              {myHolding ? (
                <>
                  <p className="text-[10px] text-zinc-500 mb-3">Доступно: <span className="text-amber-400 font-bold">{myHolding.quantity.toFixed(2)} {c.unit}</span></p>
                  <div className="flex items-center gap-2 mb-3">
                    <button onClick={() => setTradeQty(q => {
                      const cur = parseFloat(q || '0')
                      return String(Math.max(0.01, Math.round(((isNaN(cur) ? 0 : cur) - 1) * 100) / 100))
                    })} className="w-10 h-10 bg-zinc-800 rounded-xl font-black text-lg border border-zinc-700 shrink-0">−</button>
                    <input type="number" value={tradeMode === 'sell' ? tradeQty : ''} min="0.01" step="0.01"
                      onFocus={() => setTradeMode('sell')}
                      onChange={e => { setTradeMode('sell'); setTradeQty(e.target.value) }}
                      placeholder="0"
                      className="flex-1 bg-[#1e2329] border border-zinc-700 p-2 rounded-xl text-center text-white font-mono font-bold outline-none focus:border-red-500/50" />
                    <button onClick={() => { setTradeMode('sell'); setTradeQty(String(myHolding.quantity)) }}
                      className="px-3 h-10 bg-zinc-800 rounded-xl font-black text-xs border border-zinc-700 shrink-0">ВСЁ</button>
                  </div>
                  <button onClick={executeTrade} disabled={loading || !tradeQty || parseFloat(tradeQty) <= 0}
                    className="w-full py-3 bg-red-500 hover:bg-red-400 text-white rounded-xl font-black text-sm uppercase transition-all disabled:opacity-40">
                    {loading && tradeMode === 'sell' ? '⏳...' : `Продать ${c.name}`}
                  </button>
                </>
              ) : (
                <p className="text-zinc-600 text-sm py-6 text-center">У вас нет этого товара</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
