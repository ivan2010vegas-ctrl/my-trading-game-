'use client'
import { useEffect, useState, useRef, useCallback } from 'react'
import { createClient } from '@supabase/supabase-js'
import Link from 'next/link'
import { toast } from '../components/Notifications'
import { loadWallet, changeBalance } from '@/lib/wallet'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

const toUSD   = (a: number, r: number) => Math.round(a * r * 100) / 100
const fromUSD = (u: number, r: number) => r > 0 ? Math.round(u / r * 10000) / 10000 : 0
const fmt     = (n: number) => n?.toLocaleString('ru', { maximumFractionDigits: 4 }) ?? '0'

// Свечной мини-график
function SparkLine({ data, up }: { data: number[], up: boolean }) {
  if (!data || data.length < 2) return <div className="h-8 w-24 bg-zinc-900 rounded animate-pulse"/>
  const min = Math.min(...data), max = Math.max(...data), range = max - min || min * 0.01 || 1
  const W = 96, H = 32
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * W},${H - ((v - min) / range) * (H - 4) - 2}`).join(' ')
  const col = up ? '#22c55e' : '#ef4444'
  return (
    <svg width={W} height={H} className="overflow-visible">
      <defs><linearGradient id={`gx${up}`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={col} stopOpacity=".3"/>
        <stop offset="100%" stopColor={col} stopOpacity="0"/>
      </linearGradient></defs>
      <polygon points={`0,${H} ${pts} ${W},${H}`} fill={`url(#gx${up})`}/>
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

// Полный интерактивный свечной график
function CandleChart({ candles, onAddCandle }: { candles: any[], onAddCandle?: () => void }) {
  const [hovered, setHovered] = useState<number | null>(null)
  if (!candles || candles.length < 2) return (
    <div className="w-full h-full flex items-center justify-center">
      <div className="text-center"><div className="text-4xl mb-2">📊</div><p className="text-zinc-600 text-sm animate-pulse">Загрузка...</p></div>
    </div>
  )
  const W = 800, H = 280, padL = 8, padR = 65, padT = 16, padB = 28
  const cW = W - padL - padR, cH = H - padT - padB
  const allP = candles.flatMap(c => [c.high, c.low])
  const minP = Math.min(...allP), maxP = Math.max(...allP), range = maxP - minP || 1
  const toY = (p: number) => padT + (1 - (p - minP) / range) * cH
  const gap = cW / candles.length
  const bW = Math.max(2, gap * 0.6)
  const grids = Array.from({ length: 6 }, (_, i) => minP + (range / 5) * i)
  const last = candles[candles.length - 1]
  const hc = hovered !== null ? candles[hovered] : last

  return (
    <div className="relative w-full h-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none"
        onMouseLeave={() => setHovered(null)}>
        {/* Grid */}
        {grids.map((p, i) => {
          const y = toY(p)
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth=".8" strokeDasharray="4,4"/>
              <text x={W - padR + 4} y={y + 4} fill="#52525b" fontSize="9" fontFamily="monospace">{p.toFixed(p < 1 ? 5 : p < 10 ? 3 : 2)}</text>
            </g>
          )
        })}
        {/* Candles */}
        {candles.map((c, i) => {
          const x = padL + i * gap + gap / 2
          const up = c.close >= c.open
          const col = up ? '#22c55e' : '#ef4444'
          const oY = toY(c.open), clY = toY(c.close)
          const bTop = Math.min(oY, clY), bH = Math.max(1.5, Math.abs(clY - oY))
          const isHov = hovered === i
          return (
            <g key={i} className="cursor-crosshair" onMouseEnter={() => setHovered(i)}>
              <rect x={x - gap / 2} y={padT} width={gap} height={cH} fill="transparent"/>
              <line x1={x} y1={toY(c.high)} x2={x} y2={toY(c.low)} stroke={col} strokeWidth={isHov ? 2 : 1.2}/>
              <rect x={x - bW / 2} y={bTop} width={bW} height={bH} fill={col} rx="1" opacity={isHov ? 1 : 0.85}/>
            </g>
          )
        })}
        {/* Last price line */}
        {(() => {
          const y = toY(last.close)
          const col = last.close >= last.open ? '#22c55e' : '#ef4444'
          const label = last.close.toFixed(last.close < 1 ? 5 : last.close < 10 ? 3 : 2)
          return (
            <>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={col} strokeWidth=".8" strokeDasharray="3,3" opacity=".7"/>
              <rect x={W - padR + 1} y={y - 9} width={padR - 3} height={18} fill={col} rx="3"/>
              <text x={W - padR + 5} y={y + 4} fill="black" fontSize="9" fontFamily="monospace" fontWeight="bold">{label}</text>
            </>
          )
        })()}
        {/* Hover crosshair vertical */}
        {hovered !== null && (() => {
          const x = padL + hovered * gap + gap / 2
          return <line x1={x} y1={padT} x2={x} y2={H - padB} stroke="#ffffff20" strokeWidth="1" strokeDasharray="3,3"/>
        })()}
        {/* Time labels */}
        {candles.filter((_, i) => i % Math.max(1, Math.floor(candles.length / 8)) === 0).map((c, idx) => {
          const oi = candles.indexOf(c)
          const x = padL + oi * gap + gap / 2
          const t = new Date(c.time)
          return (
            <text key={idx} x={x} y={H - 6} fill="#52525b" fontSize="8" textAnchor="middle" fontFamily="monospace">
              {`${String(t.getHours()).padStart(2,'0')}:${String(t.getMinutes()).padStart(2,'0')}:${String(t.getSeconds()).padStart(2,'0')}`}
            </text>
          )
        })}
      </svg>
      {/* OHLC tooltip */}
      {hc && (
        <div className="absolute top-2 left-3 flex gap-3 text-[10px] pointer-events-none">
          {[['O', hc.open, 'text-zinc-400'], ['H', hc.high, 'text-green-400'], ['L', hc.low, 'text-red-400'], ['C', hc.close, hc.close >= hc.open ? 'text-green-400' : 'text-red-400']].map(([l, v, cl]) => (
            <span key={String(l)}><span className="text-zinc-600">{l}: </span><span className={`font-mono font-bold ${cl}`}>{Number(v).toFixed(Number(v) < 1 ? 5 : 3)}</span></span>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ExchangePage() {
  const [player, setPlayer] = useState<any>(null)
  const [currencies, setCurrencies] = useState<any[]>([])
  const [myHoldings, setMyHoldings] = useState<any[]>([])
  const [allHoldings, setAllHoldings] = useState<any[]>([])
  const [candles, setCandles] = useState<Record<string, any[]>>({})
  const [sparkData, setSparkData] = useState<Record<string, number[]>>({})

  // Конвертация
  const [fromCur, setFromCur] = useState<string>('USD')
  const [toCur, setToCur] = useState<string>('')
  const [fromAmt, setFromAmt] = useState('')
  const [convertResult, setConvertResult] = useState<number | null>(null)
  const [converting, setConverting] = useState(false)
  const [convertMsg, setConvertMsg] = useState<string | null>(null)

  // Выбранный график
  const [selectedCur, setSelectedCur] = useState<string | null>(null)
  const [chartFull, setChartFull] = useState(false)

  // IPO новой валюты
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [newName, setNewName] = useState('')
  const [newTicker, setNewTicker] = useState('')
  const [newEmoji, setNewEmoji] = useState('💎')
  const [newSupply, setNewSupply] = useState('1000000')
  const [newRate, setNewRate] = useState('0.01')
  const [creating, setCreating] = useState(false)

  const priceRef = useRef<Record<string, number>>({})
  const timerRef = useRef<NodeJS.Timeout | null>(null)

  const fetchAll = useCallback(async () => {
    const pid = localStorage.getItem('selectedPlayerId')
    const [{ data: curs }, { data: allH }] = await Promise.all([
      sb.from('custom_currencies').select('*').eq('is_active', true).order('created_at', { ascending: false }),
      sb.from('currency_holdings').select('*, custom_currencies(*)'),
    ])
    if (curs) {
      setCurrencies(curs)
      curs.forEach((c: any) => { priceRef.current[c.ticker] = c.current_rate })
      // Инициализируем/обновляем спарклайны
      setSparkData(prev => {
        const next = { ...prev }
        curs.forEach((c: any) => {
          if (!next[c.ticker]) {
            const base = c.current_rate
            next[c.ticker] = Array.from({ length: 20 }, (_, i) => base * (1 + (Math.random() * 0.08 - 0.04) * (i / 20)))
          }
        })
        return next
      })
      if (!selectedCur && curs.length > 0) setSelectedCur(curs[0].ticker)
    }
    if (allH) setAllHoldings(allH)
    if (pid) {
      // Баланс берём из общего кошелька (карта + биржа)
      const w = await loadWallet()
      setPlayer({ id: pid, balance: w.balance, preferred_currency: player?.preferred_currency || 'USD' } as any)

      // ВАЖНО: id — это uuid (строка), parseInt(uuid) даёт NaN,
      // из-за чего список своих валют ВСЕГДА был пустым.
      // Сравнивать надо строками.
      const myH = allH?.filter((h: any) => String(h.user_id) === String(pid)) || []
      setMyHoldings(myH)
    }
  }, [selectedCur])

  // Генерация свечей для валюты
  const buildCandles = useCallback((ticker: string, rate: number) => {
    const now = Date.now()
    const result: any[] = []
    let p = rate
    for (let i = 60; i >= 0; i--) {
      const open = p
      const d = (Math.random() * 2 - 1) * p * 0.04 * Math.random()
      const close = Math.max(p * 0.01, open + d)
      result.push({
        time: new Date(now - i * 30000).toISOString(),
        open: Math.round(open * 100000) / 100000,
        close: Math.round(close * 100000) / 100000,
        high: Math.max(open, close) * (1 + Math.random() * 0.008),
        low: Math.min(open, close) * (1 - Math.random() * 0.008)
      })
      p = close
    }
    return result
  }, [])

  // Тик цен каждые 30 сек — добавляем новую свечу и меняем rate ±2%
  const tick = useCallback(async () => {
    const { data: curs } = await sb.from('custom_currencies').select('*').eq('is_active', true)
    if (!curs?.length) return
    const updates: any[] = []
    curs.forEach((c: any) => {
      const old = c.current_rate
      const delta = (Math.random() * 2 - 1) * old * 0.02 * Math.random()
      const newRate = Math.max(0.00001, Math.round((old + delta) * 100000) / 100000)
      updates.push({ id: c.id, ticker: c.ticker, newRate, old })
    })
    for (const u of updates) {
      await sb.from('custom_currencies').update({ current_rate: u.newRate }).eq('id', u.id)
    }
    // Обновляем свечи
    setCandles(prev => {
      const next = { ...prev }
      updates.forEach(u => {
        const prev_candles = next[u.ticker] || []
        if (prev_candles.length === 0) return
        const last = prev_candles[prev_candles.length - 1]
        const newCandle = {
          time: new Date().toISOString(),
          open: last.close,
          close: u.newRate,
          high: Math.max(last.close, u.newRate) * (1 + Math.random() * 0.005),
          low: Math.min(last.close, u.newRate) * (1 - Math.random() * 0.005)
        }
        next[u.ticker] = [...prev_candles.slice(-99), newCandle]
      })
      return next
    })
    // Обновляем спарклайны
    setSparkData(prev => {
      const next = { ...prev }
      updates.forEach(u => {
        next[u.ticker] = [...(next[u.ticker] || []).slice(-29), u.newRate]
      })
      return next
    })
    await fetchAll()
  }, [fetchAll])

  useEffect(() => {
    fetchAll()
    const ch = sb.channel('ex-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'custom_currencies' }, fetchAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'currency_holdings' }, fetchAll)
      .subscribe()
    timerRef.current = setInterval(tick, 30000)
    return () => { sb.removeChannel(ch); if (timerRef.current) clearInterval(timerRef.current) }
  }, [])

  // Инициализируем свечи при выборе валюты
  useEffect(() => {
    if (!selectedCur) return
    if (!candles[selectedCur]) {
      const cur = currencies.find(c => c.ticker === selectedCur)
      if (cur) setCandles(prev => ({ ...prev, [selectedCur]: buildCandles(selectedCur, cur.current_rate) }))
    }
  }, [selectedCur, currencies])

  // ── Конвертация валют ────────────────────────────────────────────────────
  const calcConvert = useCallback(() => {
    const amt = parseFloat(fromAmt)
    if (!amt || !fromCur || !toCur) { setConvertResult(null); return }
    // fromCur → USD → toCur
    let usd = 0
    if (fromCur === 'USD') { usd = amt }
    else {
      const cur = currencies.find(c => c.ticker === fromCur)
      if (!cur) return
      usd = toUSD(amt, cur.current_rate)
    }
    if (toCur === 'USD') { setConvertResult(Math.round(usd * 100) / 100) }
    else {
      const cur = currencies.find(c => c.ticker === toCur)
      if (!cur) return
      setConvertResult(fromUSD(usd, cur.current_rate))
    }
  }, [fromAmt, fromCur, toCur, currencies])

  useEffect(() => { calcConvert() }, [calcConvert])

  const executeConvert = async () => {
    if (!player || !fromAmt || !fromCur || !toCur || convertResult === null) return
    const amt = parseFloat(fromAmt)
    if (isNaN(amt) || amt <= 0) return
    setConverting(true)
    setConvertMsg(null)
    try {
      // 1. Снимаем fromCur
      if (fromCur === 'USD') {
        const usdNeeded = amt
        if (player.balance < usdNeeded) { setConvertMsg('❌ Недостаточно USD'); setConverting(false); return }
        // Через общий кошелёк, чтобы не разойтись с картой
        await changeBalance(-usdNeeded)
      } else {
        const fromH = myHoldings.find((h: any) => h.custom_currencies?.ticker === fromCur)
        if (!fromH || fromH.amount < amt) { setConvertMsg(`❌ Недостаточно ${fromCur}`); setConverting(false); return }
        await sb.from('currency_holdings').update({ amount: Math.round((fromH.amount - amt) * 10000) / 10000 }).eq('id', fromH.id)
      }
      // 2. Начисляем toCur
      if (toCur === 'USD') {
        await changeBalance(convertResult)
      } else {
        const toH = myHoldings.find((h: any) => h.custom_currencies?.ticker === toCur)
        const toCurObj = currencies.find(c => c.ticker === toCur)
        if (!toCurObj) { setConvertMsg('❌ Валюта не найдена'); setConverting(false); return }
        if (toH) {
          await sb.from('currency_holdings').update({ amount: Math.round((toH.amount + convertResult) * 10000) / 10000 }).eq('id', toH.id)
        } else {
          await sb.from('currency_holdings').insert([{ user_id: player.id, currency_id: toCurObj.id, amount: convertResult }])
        }
      }
      // 3. Запись транзакции
      const fromCurObj = currencies.find(c => c.ticker === fromCur)
      const toCurObj2  = currencies.find(c => c.ticker === toCur)
      await sb.from('currency_transactions').insert([{
        from_user_id: player.id, to_user_id: player.id,
        currency_id: fromCurObj?.id || toCurObj2?.id || null,
        amount: amt, rate_at_time: fromCurObj?.current_rate || 1,
        usd_equivalent: fromCur === 'USD' ? amt : toUSD(amt, fromCurObj?.current_rate || 1),
        tx_type: 'convert',
        description: `${amt} ${fromCur} → ${convertResult} ${toCur}`
      }])
      setConvertMsg(`✅ ${fmt(amt)} ${fromCur} → ${fmt(convertResult)} ${toCur}`)
      setFromAmt('')
      setConvertResult(null)
      await fetchAll()
    } catch (err) { setConvertMsg('❌ Ошибка: ' + String(err)) }
    setConverting(false)
  }

  const swapCurrencies = () => { setFromCur(toCur); setToCur(fromCur); setFromAmt(''); setConvertResult(null) }

  // ── Создание валюты ──────────────────────────────────────────────────────
const createCurrency = async () => {
  if (!player || !newName || !newTicker || !newSupply || !newRate) return
  setCreating(true)

  // Проверка на существующую валюту (только одна)
  const { data: existing } = await sb.from('custom_currencies')
    .select('id').eq('owner_id', player.id).eq('is_active', true).maybeSingle()
  if (existing) {
    toast.warning('У вас уже есть активная валюта. Сначала удалите или деактивируйте её.')
    setCreating(false)
    return
  }

  const supply = parseInt(newSupply)
  const rate = parseFloat(newRate)
  const costUSD = Math.round(supply * rate * 100) / 100 // стоимость эмиссии в USD

  if (player.balance < costUSD) {
    toast.error(`Недостаточно средств! Нужно $${costUSD.toLocaleString()}, у вас $${player.balance.toLocaleString()}`)
    setCreating(false)
    return
  }

  // 1. Сначала создаём валюту, и только потом списываем деньги —
  //    иначе при ошибке игрок терял средства без результата.
  const { error, data: newC } = await sb.from('custom_currencies').insert([{
    name: newName,
    ticker: newTicker.toUpperCase(),
    emoji: newEmoji,
    total_supply: supply,
    current_rate: rate,
    owner_id: player.id,
    is_active: true
  }]).select().single()

  if (error) {
    toast.error('Ошибка: ' + error.message)
    setCreating(false)
    return
  }

  // 2. Теперь списываем деньги через общий кошелёк
  await changeBalance(-costUSD)

  // 3. Выдаём игроку всю эмиссию (он её купил)
  if (newC) {
    await sb.from('currency_holdings').insert([{
      user_id: player.id,
      currency_id: newC.id,
      amount: supply
    }])
  }

  // 4. Оповещение (опционально) – можно добавить уведомление
  await sb.from('notifications').insert([{
    player_id: player.id,
    notification_type: 'info',
    title: '💰 Валюта создана!',
    message: `Вы выпустили ${newTicker} (${supply} шт) за $${costUSD.toLocaleString()}`,
    priority: 'low'
  }])

  // Сброс формы и обновление данных
  setShowCreateModal(false)
  setNewName('')
  setNewTicker('')
  setNewSupply('1000000')
  setNewRate('0.01')
  await fetchAll()
  setCreating(false)
}
  // Баланс у выбранной валюты
  const getBalance = (ticker: string) => {
    if (ticker === 'USD') return player?.balance || 0
    const h = myHoldings.find((h: any) => h.custom_currencies?.ticker === ticker)
    return h?.amount || 0
  }

  const allCurrencyOptions = ['USD', ...currencies.map((c: any) => c.ticker)]
  const selectedCurObj = currencies.find(c => c.ticker === selectedCur)
  const selectedCandles = selectedCur ? (candles[selectedCur] || []) : []
  const selectedSpark = selectedCur ? (sparkData[selectedCur] || []) : []
  const isSelectedUp = selectedCandles.length >= 2 ? selectedCandles[selectedCandles.length - 1].close >= selectedCandles[0].open : true

  return (
    <main className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      {/* Шапка */}
      <header className="border-b border-zinc-800 bg-[#12161c] px-4 md:px-6 py-3 sticky top-0 z-50">
        <div className="max-w-[1400px] mx-auto flex justify-between items-center flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-white hover:border-zinc-500 transition-all">← Главная</Link>
            <div className="h-5 w-[1px] bg-zinc-700"/>
            <h1 className="text-emerald-400 font-black text-xl italic tracking-tighter">💱 БИРЖА ВАЛЮТ</h1>
            <Link href="/commodities" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-amber-400 transition-all">🪙 Сырьё</Link>
          </div>
          <div className="flex items-center gap-3">
            {player && (
              <div className="bg-[#1e2329] border border-zinc-700 px-3 py-2 rounded-xl">
                <span className="text-[9px] text-zinc-500 font-bold mr-2">Баланс</span>
                <span className="text-sm font-mono font-black text-green-400">${player.balance?.toLocaleString()}</span>
              </div>
            )}
            <button onClick={() => setShowCreateModal(true)} className="bg-emerald-500 hover:bg-emerald-400 text-black px-4 py-2 rounded-xl font-black text-[11px] uppercase transition-all">
              + Создать валюту
            </button>
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"/>
              <span className="text-[10px] text-zinc-500 font-bold">Live · 30с</span>
            </div>
          </div>
        </div>
      </header>

      {/* Тикер */}
      <div className="bg-[#1e2329] border-b border-zinc-800 py-1.5">
        <div className="flex gap-5 px-4 text-[10px] font-bold overflow-x-auto whitespace-nowrap scrollbar-none">
          <span className="shrink-0 flex items-center gap-1"><span className="text-zinc-400">💵 USD</span><span className="text-white">$1.00</span></span>
          {currencies.map((c: any) => {
            const sp = sparkData[c.ticker] || []
            const up = sp.length >= 2 ? sp[sp.length - 1] >= sp[0] : true
            return (
              <button key={c.ticker} onClick={() => setSelectedCur(c.ticker)}
                className={`shrink-0 flex items-center gap-1 transition-all ${selectedCur === c.ticker ? 'opacity-100' : 'opacity-60 hover:opacity-100'}`}>
                {c.emoji} <span className="text-zinc-400">{c.ticker}</span>
                <span className="text-white">${c.current_rate}</span>
                <span className={up ? 'text-green-400' : 'text-red-400'}>{up ? '▲' : '▼'}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto p-4 md:p-6 grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-5">

        {/* Левая колонка: График + список валют */}
        <div className="space-y-4">

          {/* График выбранной валюты */}
          {selectedCurObj && (
            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-zinc-800 flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <span className="text-2xl">{selectedCurObj.emoji}</span>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-black text-white">{selectedCurObj.name}</h2>
                      <span className="text-[10px] bg-zinc-800 text-zinc-400 px-2 py-0.5 rounded font-black">{selectedCurObj.ticker}/USD</span>
                    </div>
                    <p className="text-[10px] text-zinc-500">1 {selectedCurObj.ticker} = <span className="text-white font-mono">${selectedCurObj.current_rate}</span></p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <p className="text-2xl font-mono font-black text-white">${selectedCurObj.current_rate}</p>
                  <span className={`text-sm font-bold px-2 py-0.5 rounded-full ${isSelectedUp ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                    {isSelectedUp ? '▲' : '▼'} {Math.abs(Math.round(((selectedCurObj.current_rate - (selectedCandles[0]?.open || selectedCurObj.current_rate)) / (selectedCandles[0]?.open || selectedCurObj.current_rate)) * 10000) / 100)}%
                  </span>
                  <button onClick={() => setChartFull(v => !v)} className="text-[10px] text-zinc-500 hover:text-white font-bold border border-zinc-700 px-2 py-1 rounded-lg transition-all">
                    {chartFull ? '⊠ Уменьш.' : '⊞ Полный'}
                  </button>
                </div>
              </div>
              <div className={`p-4 ${chartFull ? 'h-[500px]' : 'h-[280px] md:h-[320px]'} transition-all duration-300`}>
                <CandleChart candles={selectedCandles} />
              </div>
              <div className="px-5 py-2 border-t border-zinc-800 flex gap-4 text-[10px] flex-wrap">
                {selectedCandles.length > 0 && [
                  ['O', selectedCandles[selectedCandles.length-1]?.open, 'text-zinc-400'],
                  ['H', selectedCandles[selectedCandles.length-1]?.high, 'text-green-400'],
                  ['L', selectedCandles[selectedCandles.length-1]?.low,  'text-red-400'],
                  ['C', selectedCandles[selectedCandles.length-1]?.close, selectedCandles[selectedCandles.length-1]?.close >= selectedCandles[selectedCandles.length-1]?.open ? 'text-green-400' : 'text-red-400'],
                ].map(([l,v,c]) => (
                  <span key={String(l)}><span className="text-zinc-600">{l}: </span><span className={`font-mono font-bold ${c}`}>{Number(v)?.toFixed(5)}</span></span>
                ))}
                <span className="ml-auto text-zinc-600">Свеча = 30 сек · {selectedCandles.length} свечей</span>
              </div>
            </div>
          )}

          {/* Список валют */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {currencies.map((cur: any) => {
              const myAmt = myHoldings.find((h: any) => h.custom_currencies?.ticker === cur.ticker)?.amount || 0
              const sp = sparkData[cur.ticker] || []
              const up = sp.length >= 2 ? sp[sp.length - 1] >= sp[0] : true
              const allH = allHoldings.filter((h: any) => h.currency_id === cur.id)
              const holders = allH.length
              const isSelected = selectedCur === cur.ticker

              return (
                <div key={cur.id} onClick={() => setSelectedCur(cur.ticker)}
                  className={`bg-[#12161c] border rounded-2xl p-5 cursor-pointer transition-all ${isSelected ? 'border-emerald-500/50 bg-emerald-900/5' : 'border-zinc-800 hover:border-zinc-600'}`}>
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">{cur.emoji}</span>
                      <div>
                        <p className="font-black text-white text-sm">{cur.name}</p>
                        <p className="text-[10px] text-zinc-500">{cur.ticker} · {holders} держателей</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-base font-mono font-black text-white">${cur.current_rate}</p>
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${up ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                        {up ? '▲' : '▼'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-end justify-between">
                    <div>
                      <p className="text-[9px] text-zinc-600 mb-1">Supply: {Number(cur.total_supply).toLocaleString()}</p>
                      {myAmt > 0 && <p className="text-[10px] text-emerald-400 font-bold">У вас: {fmt(myAmt)} {cur.ticker}</p>}
                    </div>
                    <SparkLine data={sp} up={up}/>
                  </div>
                </div>
              )
            })}
            {currencies.length === 0 && (
              <div className="col-span-2 text-center py-16 bg-[#12161c] border border-dashed border-zinc-800 rounded-2xl">
                <div className="text-5xl mb-3">💎</div>
                <p className="text-zinc-400 font-bold mb-2">Нет валют</p>
                <button onClick={() => setShowCreateModal(true)} className="text-emerald-400 hover:underline text-sm font-bold">Создать первую →</button>
              </div>
            )}
          </div>
        </div>

        {/* Правая колонка: Конвертер + кошелёк */}
        <div className="space-y-4">

          {/* КОНВЕРТЕР */}
          <div className="bg-[#12161c] border border-zinc-800 rounded-2xl overflow-hidden">
            <div className="bg-[#1e2329] px-5 py-3 border-b border-zinc-800">
              <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">🔄 Конвертер валют</h3>
            </div>
            <div className="p-5 space-y-4">
              {/* FROM */}
              <div>
                <label className="text-[9px] text-zinc-600 font-black uppercase mb-1.5 block">Из</label>
                <div className="flex gap-2">
                  <select value={fromCur} onChange={e => { setFromCur(e.target.value); setFromAmt(''); setConvertResult(null) }}
                    className="bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2.5 text-white font-black text-sm outline-none focus:border-emerald-500/50 min-w-[90px]">
                    {allCurrencyOptions.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <input type="number" min="0" value={fromAmt} onChange={e => setFromAmt(e.target.value)}
                    placeholder="0"
                    className="flex-1 bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2.5 text-white font-mono font-bold text-lg outline-none focus:border-emerald-500/50"/>
                </div>
                <p className="text-[9px] text-zinc-600 mt-1 ml-1">Баланс: <span className="text-white font-mono">{fmt(getBalance(fromCur))} {fromCur}</span></p>
              </div>

              {/* SWAP кнопка */}
              <div className="flex items-center gap-3">
                <div className="flex-1 h-[1px] bg-zinc-800"/>
                <button onClick={swapCurrencies} className="w-10 h-10 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-xl font-black text-lg transition-all hover:rotate-180 duration-300">
                  ⇅
                </button>
                <div className="flex-1 h-[1px] bg-zinc-800"/>
              </div>

              {/* TO */}
              <div>
                <label className="text-[9px] text-zinc-600 font-black uppercase mb-1.5 block">В</label>
                <div className="flex gap-2">
                  <select value={toCur} onChange={e => { setToCur(e.target.value); setConvertResult(null) }}
                    className="bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2.5 text-white font-black text-sm outline-none focus:border-emerald-500/50 min-w-[90px]">
                    <option value="">Выбрать</option>
                    {allCurrencyOptions.filter(t => t !== fromCur).map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <div className="flex-1 bg-zinc-900/50 border border-zinc-700 rounded-xl px-3 py-2.5 text-emerald-400 font-mono font-bold text-lg">
                    {convertResult !== null ? fmt(convertResult) : '—'}
                  </div>
                </div>
                {toCur && <p className="text-[9px] text-zinc-600 mt-1 ml-1">Баланс: <span className="text-white font-mono">{fmt(getBalance(toCur))} {toCur}</span></p>}
              </div>

              {/* Курс */}
              {fromCur && toCur && convertResult !== null && fromAmt && (
                <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-3 text-[11px] space-y-1">
                  <div className="flex justify-between"><span className="text-zinc-500">Курс:</span><span className="font-mono text-white">1 {fromCur} = {(() => {
                    const fRate = fromCur === 'USD' ? 1 : (currencies.find(c=>c.ticker===fromCur)?.current_rate||1)
                    const tRate = toCur  === 'USD' ? 1 : (currencies.find(c=>c.ticker===toCur)?.current_rate||1)
                    const r = fromCur === 'USD' ? fromUSD(1, tRate) : toCur === 'USD' ? toUSD(1,fRate) : fromUSD(toUSD(1,fRate),tRate)
                    return `${fmt(r)} ${toCur}`
                  })()}</span></div>
                  <div className="flex justify-between"><span className="text-zinc-500">Получите:</span><span className="font-mono font-black text-emerald-400">{fmt(convertResult)} {toCur}</span></div>
                </div>
              )}

              {convertMsg && (
                <div className={`rounded-xl px-4 py-3 text-sm font-bold border ${convertMsg.startsWith('✅') ? 'bg-green-900/20 border-green-800/30 text-green-400' : 'bg-red-900/20 border-red-800/30 text-red-400'}`}>
                  {convertMsg}
                </div>
              )}

              <button onClick={executeConvert}
                disabled={!fromAmt || !toCur || convertResult === null || converting || !player}
                className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-black rounded-xl font-black text-sm uppercase transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                {converting ? '⏳ Конвертируем...' : `Конвертировать ${fromCur} → ${toCur || '?'}`}
              </button>
              {!player && <p className="text-[10px] text-zinc-600 text-center">Войдите с главной страницы для операций</p>}
            </div>
          </div>

          {/* МОЙ КОШЕЛЁК */}
          {player && (
            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl overflow-hidden">
              <div className="bg-[#1e2329] px-5 py-3 border-b border-zinc-800">
                <div className="flex justify-between items-center">
                  <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">💼 Кошелёк</h3>
                  <span className="text-[10px] text-zinc-600">{player.username}</span>
                </div>
              </div>
              <div className="p-4 space-y-2">
                {/* USD */}
                <div className="flex justify-between items-center bg-zinc-900/40 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xl">💵</span>
                    <div>
                      <p className="text-xs font-black text-white">USD</p>
                      <p className="text-[9px] text-zinc-500">Базовая валюта</p>
                    </div>
                  </div>
                  <p className="font-mono font-black text-yellow-400">${fmt(player.balance)}</p>
                </div>
                {/* Кастомные */}
                {myHoldings.filter((h: any) => h.custom_currencies && h.amount > 0).map((h: any) => {
                  const up2 = (sparkData[h.custom_currencies.ticker] || [])
                  const isUp = up2.length >= 2 ? up2[up2.length-1] >= up2[0] : true
                  return (
                    <div key={h.id} className="flex justify-between items-center bg-zinc-900/40 rounded-xl px-4 py-3 cursor-pointer hover:bg-zinc-800/40 transition-all"
                      onClick={() => setSelectedCur(h.custom_currencies.ticker)}>
                      <div className="flex items-center gap-2">
                        <span className="text-xl">{h.custom_currencies.emoji}</span>
                        <div>
                          <p className="text-xs font-black text-white">{h.custom_currencies.ticker}</p>
                          <p className="text-[9px] text-zinc-500">≈${toUSD(h.amount, h.custom_currencies.current_rate).toLocaleString()}</p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-mono font-black text-white">{fmt(h.amount)}</p>
                        <p className={`text-[9px] ${isUp ? 'text-green-400' : 'text-red-400'}`}>${h.custom_currencies.current_rate}</p>
                      </div>
                    </div>
                  )
                })}
                {myHoldings.filter((h: any) => h.custom_currencies && h.amount > 0).length === 0 && (
                  <p className="text-center text-zinc-600 text-xs py-3">Только USD · купите валюту ниже</p>
                )}
              </div>
            </div>
          )}

          {/* Быстрая покупка */}
          {currencies.length > 0 && player && (
            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl overflow-hidden">
              <div className="bg-[#1e2329] px-5 py-3 border-b border-zinc-800">
                <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">⚡ Быстрая покупка</h3>
              </div>
              <div className="p-4 space-y-2">
                {currencies.slice(0, 5).map((cur: any) => {
                  const myH = myHoldings.find((h: any) => h.custom_currencies?.ticker === cur.ticker)
                  const myAmt = myH?.amount || 0
                  return (
                    <div key={cur.id} className="flex items-center justify-between bg-zinc-900/40 rounded-xl px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="text-lg">{cur.emoji}</span>
                        <div>
                          <p className="text-xs font-bold text-white">{cur.ticker}</p>
                          <p className="text-[9px] text-zinc-500">${cur.current_rate}/шт</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {myAmt > 0 && <span className="text-[9px] text-emerald-400 font-mono">{fmt(myAmt)}</span>}
                        <button onClick={() => { setFromCur('USD'); setToCur(cur.ticker); setFromAmt(String(Math.round(player.balance * 0.1 * 100) / 100)) }}
                          className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 px-3 py-1 rounded-lg text-[10px] font-black transition-all">
                          Купить
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ===== МОДАЛКА СОЗДАНИЯ ВАЛЮТЫ ===== */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[300]" onClick={() => setShowCreateModal(false)}>
          <div className="bg-[#12161c] border border-zinc-700 rounded-3xl p-6 w-full max-w-md shadow-2xl" onClick={e => e.stopPropagation()}>
            <h2 className="text-xl font-black text-white mb-5 uppercase">💎 Создать валюту</h2>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[9px] text-zinc-500 font-black uppercase mb-1.5 block">Название</label>
                  <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="ArtCoin"
                    className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2.5 text-white font-bold outline-none focus:border-emerald-500/50"/>
                </div>
                <div>
                  <label className="text-[9px] text-zinc-500 font-black uppercase mb-1.5 block">Тикер (3-5 букв)</label>
                  <input value={newTicker} onChange={e => setNewTicker(e.target.value.toUpperCase().slice(0,6))} placeholder="ART"
                    className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2.5 text-white font-mono font-black outline-none focus:border-emerald-500/50"/>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[9px] text-zinc-500 font-black uppercase mb-1.5 block">Эмодзи</label>
                  <div className="flex flex-wrap gap-1">
                    {['💎','🪙','⭐','🔥','💫','🌟','🎯','💰','🏆','🌙','⚡','🎪','🔮','💠','♾️','🌀','🌈','🌍','🍀','💊'].map(e => (
                      <button key={e} onClick={() => setNewEmoji(e)}
                        className={`text-xl p-1 rounded-lg border transition-all ${newEmoji === e ? 'border-emerald-500 bg-emerald-500/20' : 'border-zinc-700 hover:border-zinc-500'}`}>
                        {e}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="text-[9px] text-zinc-500 font-black uppercase mb-1.5 block">Supply</label>
                    <input type="number" value={newSupply} onChange={e => setNewSupply(e.target.value)}
                      className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2 text-white font-mono outline-none text-sm focus:border-emerald-500/50"/>
                  </div>
                  <div>
                    <label className="text-[9px] text-zinc-500 font-black uppercase mb-1.5 block">Курс USD</label>
                    <input type="number" value={newRate} onChange={e => setNewRate(e.target.value)} step="0.001"
                      className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl px-3 py-2 text-white font-mono outline-none text-sm focus:border-emerald-500/50"/>
                  </div>
                </div>
              </div>
              {newName && newTicker && (
                <div className="bg-emerald-900/20 border border-emerald-800/30 rounded-xl p-4 flex items-center gap-3">
                  <span className="text-3xl">{newEmoji}</span>
                  <div>
                    <p className="font-black text-white">{newName} <span className="text-zinc-500 font-normal text-sm">({newTicker})</span></p>
                    <p className="text-xs text-zinc-500">Supply: {Number(newSupply).toLocaleString()} · Курс: ${newRate}</p>
                  </div>
                </div>
              )}
              <div className="flex gap-3 pt-2">
                <button onClick={() => setShowCreateModal(false)} className="flex-1 bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
                <button onClick={createCurrency} disabled={!newName || !newTicker || creating}
                  className="flex-1 bg-emerald-500 hover:bg-emerald-400 text-black py-3 rounded-xl font-black text-sm transition-all disabled:opacity-40">
                  {creating ? '⏳...' : 'Создать'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
