'use client'

import { useEffect, useState, useRef } from 'react'
import Link from 'next/link'
import FloatingChat from '../components/FloatingChat'
import { toast } from '../components/Notifications'
import { loadWallet } from '@/lib/wallet'
import { MarketLogin } from './MarketLogin'
// E-01: единый клиент Supabase — свой createClient давал вторую анонимную
// сессию и второй WebSocket (гонка refresh-token → разлогин и потеря прогресса).
import { supabase as sb } from '@/lib/supabase'

// ==================== НАСТРОЙКИ ====================
const AVATARS = ['🏛️', '👑', '🦁', '🐉', '⚔️', '🛡️', '🌍', '🚀', '💎', '🔥', '🦅', '🐯', '🌊', '🏔️', '🎯', '⚡', '🌑', '🎪', '🦊', '🤴']

// Колонки профиля, доступные клиенту (password_hash серверу не отдаётся)
const PROFILE_COLS = 'id, username, balance, avatar, status, preferred_currency, created_at, owner_user_id'

// Вспомогательные функции
const toUSD = (a: number, r: number) => Math.round(a * r * 100) / 100
const fromUSD = (u: number, r: number) => (r > 0 ? Math.round((u / r) * 100) / 100 : 0)
const fmtBal = (n: number) => n?.toLocaleString('ru') ?? '0'

// ==================== КОМПОНЕНТЫ ИНТЕРФЕЙСА ====================
function NavBtn({ active, onClick, children, mobile }: any) {
  const base = active
    ? 'text-yellow-500 border-yellow-500/60 bg-yellow-500/10'
    : 'text-zinc-500 border-zinc-700 hover:text-zinc-200 hover:border-zinc-500'
  return mobile ? (
    <button
      onClick={onClick}
      className={`flex-1 text-[11px] font-black uppercase py-3 rounded-xl border transition-all ${base}`}
    >
      {children}
    </button>
  ) : (
    <button
      onClick={onClick}
      className={`text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border transition-all ${base}`}
    >
      {children}
    </button>
  )
}

function DivCountdown({ s, known }: { s: number; known: boolean }) {
  // D-09: отсчёт реальный — от последней выплаты (dividend_rounds.last_payout) до периода 55 с,
  // тот же try_lock('dividends', 55), из которого выдаёт run_dividends. Пока выплат не было —
  // «ещё не было», а не выдуманный «60 сек».
  const left = known ? Math.max(0, 55 - s) : null
  return (
    <span className="text-[9px] font-mono text-zinc-600">
      💰 {left === null ? 'выплат ещё не было' : (left > 0 ? `следующая ~${String(left).padStart(2, '0')} с` : 'выплата сейчас')}
    </span>
  )
}
/** Секунд с момента time (или null, если времени нет/оно в будущем/старше суток) */
function secSince(ts?: string | null): number | null {
  if (!ts) return null
  const t = new Date(ts).getTime()
  if (!Number.isFinite(t)) return null
  const d = (Date.now() - t) / 1000
  if (d < -5 || d > 86400) return null
  return Math.max(0, d)
}

// Мини-спарклайн
function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (!data || data.length < 2) return <div className="h-8 w-20 bg-zinc-900/50 rounded animate-pulse" />
  const min = Math.min(...data)
  const max = Math.max(...data)
  const range = max - min || 1
  const W = 80
  const H = 32
  const pts = data
    .map((v, i) => `${(i / (data.length - 1)) * W},${H - ((v - min) / range) * (H - 4) - 2}`)
    .join(' ')
  const c = up ? '#22c55e' : '#ef4444'
  return (
    <svg width={W} height={H} className="overflow-visible">
      <defs>
        <linearGradient id={`sp${up}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={c} stopOpacity=".25" />
          <stop offset="100%" stopColor={c} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${H} ${pts} ${W},${H}`} fill={`url(#sp${up})`} />
      <polyline points={pts} fill="none" stroke={c} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// Модалка свечного графика
function CandleModal({ candles, name, onClose }: { candles: any[]; name: string; onClose: () => void }) {
  const W = 560,
    H = 220,
    padR = 55,
    padT = 16,
    padB = 24,
    padL = 8
  const cW = W - padL - padR,
    cH = H - padT - padB
  const allP = candles.flatMap((c) => [c.high, c.low])
  const minP = Math.min(...allP),
    maxP = Math.max(...allP),
    range = maxP - minP || 1
  const toY = (p: number) => padT + (1 - (p - minP) / range) * cH
  const bW = Math.max(3, (cW / candles.length) * 0.6)
  const gap = cW / candles.length
  const grids = Array.from({ length: 5 }, (_, i) => minP + (range / 4) * i)
  const last = candles[candles.length - 1]
  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[400]" onClick={onClose}>
      <div
        className="bg-[#12161c] border border-zinc-700 rounded-3xl p-6 w-[620px] max-w-[96vw] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center mb-4">
          <div>
            <h3 className="text-lg font-black text-white uppercase">{name}</h3>
            <p className="text-[10px] text-zinc-500">
              {candles.length >= 2
                ? `Реальная история цен · последние ${candles.length} свечей`
                : 'История цен ещё собирается — график появится после первых тиков рынка'}
            </p>
          </div>
          <button onClick={onClose} className="text-zinc-500 hover:text-white text-2xl font-bold">
            ✕
          </button>
        </div>
        {candles.length < 2 ? (
          <div className="h-[220px] flex items-center justify-center text-zinc-500 text-sm">
            Недостаточно данных для графика
          </div>
        ) : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: 220 }} preserveAspectRatio="none">
          {grids.map((p, i) => {
            const y = toY(p)
            return (
              <g key={i}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth=".8" strokeDasharray="4,4" />
                <text x={W - padR + 4} y={y + 4} fill="#52525b" fontSize="9" fontFamily="monospace">
                  ${p.toFixed(0)}
                </text>
              </g>
            )
          })}
          {candles.map((c, i) => {
            const x = padL + i * gap + gap / 2
            const up = c.close >= c.open
            const col = up ? '#22c55e' : '#ef4444'
            const oY = toY(c.open),
              clY = toY(c.close)
            const bTop = Math.min(oY, clY),
              bH = Math.max(1.5, Math.abs(clY - oY))
            return (
              <g key={i}>
                <line x1={x} y1={toY(c.high)} x2={x} y2={toY(c.low)} stroke={col} strokeWidth="1.2" />
                <rect x={x - bW / 2} y={bTop} width={bW} height={bH} fill={col} rx="1" />
              </g>
            )
          })}
          {last &&
            (() => {
              const y = toY(last.close)
              const col = last.close >= last.open ? '#22c55e' : '#ef4444'
              return (
                <>
                  <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={col} strokeWidth=".8" strokeDasharray="3,3" opacity=".7" />
                  <rect x={W - padR + 1} y={y - 9} width={padR - 3} height={18} fill={col} rx="3" />
                  <text x={W - padR + 5} y={y + 4} fill="black" fontSize="9" fontFamily="monospace" fontWeight="bold">
                    ${last.close}
                  </text>
                </>
              )
            })()}
        </svg>
        )}
        <div className="flex gap-4 mt-3 text-[10px]">
          {[
            ['O', last?.open, 'text-zinc-400'],
            ['H', last?.high, 'text-green-400'],
            ['L', last?.low, 'text-red-400'],
            ['C', last?.close, last?.close >= last?.open ? 'text-green-400' : 'text-red-400'],
          ].map(([l, v, c]) => (
            <span key={String(l)}>
              <span className="text-zinc-600">{l}: </span>
              <span className={`font-mono font-bold ${c}`}>${v}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

// ==================== ОСНОВНОЙ КОМПОНЕНТ ====================
export default function Home() {
  // ========== Состояния ==========
  const [tab, setTab] = useState('market')
  const [player, setPlayer] = useState<any>(null)
  const [allPlayers, setAllPlayers] = useState<any[]>([])
  const [stocks, setStocks] = useState<any[]>([])
  const [portfolio, setPortfolio] = useState<any[]>([])
  const [transactions, setTransactions] = useState<any[]>([])
  const [notifications, setNotifications] = useState<any[]>([])
  const [showNotifs, setShowNotifs] = useState(false)
  const [compactView, setCompactView] = useState(false)
  const [showProfile, setShowProfile] = useState(false)
  // F-09: меню выбора валюты оплаты открывается кликом (на телефоне hover нет)
  const [curMenuOpen, setCurMenuOpen] = useState(false)
  const [profileAvatar, setProfileAvatar] = useState('🏛️')
  const [profileStatus, setProfileStatus] = useState('')
  const [buyModal, setBuyModal] = useState<any>(null)
  const [sellModal, setSellModal] = useState<any>(null)
  const [chartModal, setChartModal] = useState<any>(null)
  const [tooltipStock, setTooltipStock] = useState<string | null>(null)
  const [isMobile, setIsMobile] = useState(false)
  const [stockCandles, setStockCandles] = useState<Record<number, any[]>>({})
  // E-10: права администратора подтверждаются серверной функцией is_admin(),
  // пока ответа нет или вернулся не true — ссылка на админку не рендерится.
  const [isAdmin, setIsAdmin] = useState(false)
  const adminCheckRef = useRef(0)

  // Валюты
  const [currencies, setCurrencies] = useState<any[]>([])
  const [myHoldings, setMyHoldings] = useState<any[]>([])

  // Дивиденды
  const divTimerRef = useRef<NodeJS.Timeout | null>(null)
  const cntRef = useRef<NodeJS.Timeout | null>(null)
  // D-09: реальный штамп времени последней выплаты дивидендов с сервера (dividend_rounds.last_payout)
  const [lastDivPayout, setLastDivPayout] = useState<string | null>(null)
  const lastDivRef = useRef<string | null>(null)
  lastDivRef.current = lastDivPayout
  const [tickNow, setTickNow] = useState(0)
  const divCountdown = Math.floor(secSince(lastDivPayout) ?? 0)
  const divKnown = secSince(lastDivPayout) !== null

  // IPO
  const [stockName, setStockName] = useState('')
  const [stockPrice, setStockPrice] = useState('')
  const [stockType, setStockType] = useState('Региональная')
  const [withDiv, setWithDiv] = useState(false)
  const [showDivModal, setShowDivModal] = useState(false)
  const [divPct, setDivPct] = useState(10)
  const [divRounds, setDivRounds] = useState(3)
  const [divInfinite, setDivInfinite] = useState(false)

  // Покупка валюты
  const [currencyBuyModal, setCurrencyBuyModal] = useState<any>(null)
  const [currencyBuyAmt, setCurrencyBuyAmt] = useState('')

  // Состояния для раздела «Мои акции»
  const [myStocks, setMyStocks] = useState<any[]>([])
  const [myStockHolders, setMyStockHolders] = useState<Record<number, any[]>>({})
  const [myStockDividends, setMyStockDividends] = useState<Record<number, number>>({})

  const unread = notifications.filter((n) => !n.is_read).length

  // E-10: спрашиваем сервер о правах при открытии биржи / смене аккаунта.
  // Устаревший ответ прошлой проверки игнорируется, ошибка трактуется как «не админ».
  const checkAdmin = async (pid: string | null) => {
    const checkId = ++adminCheckRef.current
    if (!pid) { setIsAdmin(false); return }
    try {
      const { data, error } = await sb.rpc('is_admin')
      if (checkId !== adminCheckRef.current) return
      if (error && !/function|schema cache/i.test(error.message)) console.error('is_admin:', error.message)
      setIsAdmin(!error && data === true)
    } catch (e) {
      if (checkId !== adminCheckRef.current) return
      console.error('is_admin:', e)
      setIsAdmin(false)
    }
  }

  // ========== Загрузка данных ==========
  const fetchData = async () => {
    const pid = localStorage.getItem('selectedPlayerId')
    void checkAdmin(pid)
    // password_hash закрыт от чтения — выбираем колонки явно (select('*') теперь недоступен)
    const { data: pls } = await sb.from('profiles').select(PROFILE_COLS).order('username')
    if (pls) setAllPlayers(pls)
    if (!pid) return setPlayer(null)

    const [
      { data: p },
      { data: s },
      { data: port },
      { data: tx },
      { data: notifs },
      { data: cur },
      { data: hold },
    ] = await Promise.all([
      sb.from('profiles').select(PROFILE_COLS).eq('id', pid).single(),
      sb.from('stocks').select('*').order('id', { ascending: false }),
      sb.from('user_stocks').select('*, stocks(*)').eq('user_id', pid),
      sb.from('stock_transactions')
        .select('*, stocks(name)')
        .eq('user_id', pid)
        .order('created_at', { ascending: false })
        .limit(20),
      sb.from('notifications')
        .select('*')
        .eq('player_id', pid)
        .order('created_at', { ascending: false })
        .limit(30),
      sb.from('custom_currencies').select('*').eq('is_active', true).order('created_at', { ascending: false }),
      sb.from('currency_holdings').select('*, custom_currencies(*)').eq('user_id', pid),
    ])

    if (p) {
      // Баланс берём из общего кошелька, чтобы биржа и карта не расходились
      const w = await loadWallet()
      setPlayer({ ...p, balance: w.source === 'none' ? p.balance : w.balance })
      setProfileAvatar(p.avatar || '🏛️')
      setProfileStatus(p.status || '')
    }
    if (s) setStocks(s)
    // D-09: реальный момент последней выплаты дивидендов — из dividend_rounds.last_payout
    {
      const { data: rounds } = await sb
        .from('dividend_rounds')
        .select('last_payout')
        .not('last_payout', 'is', null)
      const latest = (rounds || [])
        .map((r: any) => r.last_payout as string | null)
        .filter((x: string | null): x is string => !!x)
        .sort()
        .pop() || null
      if (latest && (!lastDivRef.current || new Date(latest).getTime() > new Date(lastDivRef.current).getTime())) {
        lastDivRef.current = latest
        setLastDivPayout(latest)
      }
    }
    if (port) setPortfolio(port.filter((i: any) => i.stocks !== null))
    if (tx) setTransactions(tx)
    if (notifs) setNotifications(notifs)
    if (cur) setCurrencies(cur)
    if (hold) setMyHoldings(hold)

    // Загружаем информацию о моих акциях, если игрок залогинен
    if (p && s) {
      const myCreated = s.filter((stock: any) => stock.owner_id === p.id)
      setMyStocks(myCreated)

      // Для каждой моей акции загружаем держателей и выплаченные дивиденды
      const holdersMap: Record<number, any[]> = {}
      const divsMap: Record<number, number> = {}

      await Promise.all(
        myCreated.map(async (stock: any) => {
          // Держатели.
          // ВАЖНО: join на profiles НЕ работает — между user_stocks и
          // profiles нет внешнего ключа, запрос падал и список держателей
          // всегда был пустым. Имена достаём отдельным запросом.
          const { data: holders } = await sb
            .from('user_stocks')
            .select('*')
            .eq('stock_id', stock.id)
            .order('quantity', { ascending: false })

          if (holders && holders.length) {
            const ids = [...new Set(holders.map((h: any) => h.user_id).filter(Boolean))]
            const names: Record<string, { username?: string; avatar?: string }> = {}
            if (ids.length) {
              const [{ data: profs }, { data: pls }] = await Promise.all([
                sb.from('profiles').select('id, username, avatar').in('id', ids),
                sb.from('players').select('id, name, avatar').in('id', ids),
              ])
              ;(pls || []).forEach((p: any) => { names[p.id] = { username: p.name, avatar: p.avatar } })
              ;(profs || []).forEach((p: any) => { names[p.id] = { username: p.username, avatar: p.avatar } })
            }
            holdersMap[stock.id] = holders.map((h: any) => ({
              ...h,
              profiles: names[h.user_id] || { username: 'Неизвестный', avatar: '👤' },
            }))
          } else {
            holdersMap[stock.id] = []
          }

          // Выплаченные дивиденды (по всем держателям от моего имени)
          const { data: divs } = await sb
            .from('dividend_payouts')
            .select('amount')
            .eq('issuer_id', p.id)
            .eq('stock_id', stock.id)
          const totalDiv = divs?.reduce((sum, d) => sum + d.amount, 0) || 0
          divsMap[stock.id] = totalDiv
        })
      )

      setMyStockHolders(holdersMap)
      setMyStockDividends(divsMap)
    }
  }

  // ========== Свечи для акции ==========
  const loadStockCandles = async (stockId: number, price: number) => {
    const { data: hist } = await sb
      .from('stock_price_history')
      .select('price, created_at')
      .eq('stock_id', stockId)
      .order('created_at', { ascending: false })
      .limit(60)

    // D-10: только реальные точки stock_price_history. Случайных чисел в графике нет —
    // у всех игроков одинаковые свечи. Если истории ещё мало (< 2 точек), возвращаем
    // пустой массив, и график показывает «История ещё собирается».
    let candles: any[] = []
    if (hist && hist.length >= 2) {
      const sorted = [...hist]
        .map((h) => ({ price: Number(h.price) || 0, created_at: h.created_at as string }))
        .reverse()
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i]
        const b = sorted[i + 1]
        if (!(a.price > 0) || !(b.price > 0)) continue
        candles.push({
          time: b.created_at,
          open: a.price,
          close: b.price,
          high: Math.max(a.price, b.price),
          low: Math.min(a.price, b.price),
        })
      }
    } else if (price > 0) {
      // одна фактическая точка (текущая цена акции) — график покажет её, когда появится пара
      candles = [{ time: new Date().toISOString(), open: price, close: price, high: price, low: price }]
    }
    setStockCandles((prev) => ({ ...prev, [stockId]: candles }))
    return candles
  }

  const tradeBusyRef = useRef(false)

  // D-10: актуальные котировки для обновления мини-графиков по событиям realtime
  const stocksRef = useRef<any[]>([])
  stocksRef.current = stocks
  const loadStockCandlesRef = useRef(loadStockCandles)
  loadStockCandlesRef.current = loadStockCandles

  // D-10: при загрузке списка акций подтягиваем реальную историю для спарклайнов.
  // Зависимость — строка «id:цена:последняя точка», чтобы не перечитывать историю на каждый обычный refetch.
  const lastCandleKey = stocks.map((s) => `${s.id}:${s.price}:${(stockCandles[s.id]?.at(-1)?.time ?? '')}`).join('|')
  useEffect(() => {
    stocksRef.current.forEach((s) => {
      const cached = stockCandles[s.id] || []
      // если кэш уже есть — не дёргаем запрос, пока цена не изменилась
      if (cached.length < 2 || cached[cached.length - 1].close !== s.price) {
        loadStockCandlesRef.current(s.id, s.price)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastCandleKey])

  // A-20: Движение цен акций и валют выполняется серверной функцией run_market_ticks()
  const tickMarketOnServer = async () => {
    const { error } = await sb.rpc('run_market_ticks')
    if (error && !/function|schema cache/i.test(error.message)) {
      console.error('run_market_ticks:', error)
    }
  }

  // ========== Дивиденды ==========
  // ВАЖНО: дивиденды платит ЭМИТЕНТ, а не тот, у кого открыта страница.
  // Раньше клиент начислял держателям полную сумму, а с эмитента списывал
  // «сколько было» — при нехватке разница СОЗДАВАЛАСЬ из воздуха.
  // Теперь всё делает серверная функция run_dividends():
  // она сама берёт блокировку, списывает у эмитента ровно столько,
  // сколько распределит, и пишет бухгалтерию.
  const processDividends = async () => {
    const { data, error } = await sb.rpc('run_dividends')
    if (error) {
      if (/function|schema cache/i.test(error.message)) {
        console.error('⚠ Запустите supabase-money-ops.sql — иначе дивиденды не работают.')
      } else {
        console.error('run_dividends:', error)
      }
      return
    }
    if (data && (data as any).ok) {
      const ts = new Date().toISOString()
      setLastDivPayout(ts)
      fetchData()
    }
  }

  // ========== Инициализация и таймеры ==========
  useEffect(() => {
    const saved = localStorage.getItem('viewMode')
    if (saved === 'mobile') setIsMobile(true)
    fetchData()
    // Раньше подписка была на ВСЮ базу ({ schema: 'public' }), и любое
    // изменение где угодно вызывало полную перезагрузку — десятки
    // запросов в секунду и бесконечные перерисовки. Теперь слушаем
    // только нужные таблицы и объединяем частые события.
    let reloadTimer: ReturnType<typeof setTimeout> | null = null
    let candlesTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => fetchData(), 700)
      // D-10: при изменении цен перерисовываем мини-графики из stock_price_history
      if (candlesTimer) clearTimeout(candlesTimer)
      candlesTimer = setTimeout(() => {
        stocksRef.current.forEach((s) => { loadStockCandlesRef.current(s.id, s.price) })
      }, 1200)
    }
    const ch = sb
      .channel('main-rt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stocks' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_price_history' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_stocks' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'custom_currencies' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'currency_holdings' }, scheduleReload)
      .subscribe()

    // D-09: выплаты и расчёт отсчёта — только на сервере; локальный фейковый счётчик «60 сек» удалён.
    // cntRef лишь перерисовывает DivCountdown по реальному last_payout раз в секунду.
    cntRef.current = setInterval(() => setTickNow((n) => n + 1), 1000)

    divTimerRef.current = setInterval(() => {
      processDividends()
    }, 60000)

    return () => {
      sb.removeChannel(ch)
      if (reloadTimer) clearTimeout(reloadTimer)
      if (candlesTimer) clearTimeout(candlesTimer)
      if (divTimerRef.current) clearInterval(divTimerRef.current)
      if (cntRef.current) clearInterval(cntRef.current)
    }
  }, [])

  // ========== Утилиты ==========
  const toggleViewMode = () => {
    const n = !isMobile
    setIsMobile(n)
    localStorage.setItem('viewMode', n ? 'mobile' : 'pc')
  }

  const activeCurHolding = myHoldings.find((h: any) => h.custom_currencies?.ticker === player?.preferred_currency)
  const activeCurRate = activeCurHolding?.custom_currencies?.current_rate || 0
  const isCustomCur = player?.preferred_currency && player.preferred_currency !== 'USD'

  const toActiveCur = (usd: number) => (isCustomCur && activeCurRate > 0 ? fromUSD(usd, activeCurRate) : usd)
  const displayBal = () => {
    if (!player) return ''
    if (isCustomCur && activeCurHolding) return `${fmtBal(activeCurHolding.amount)} ${player.preferred_currency}`
    return `$${fmtBal(player.balance)}`
  }

  const isOwn = (s: any) => s.owner_id?.toString() === player?.id?.toString()

  const netDiv = portfolio.reduce((sum, i) => {
    if (i.stocks?.dividend_percent > 0) {
      // Раньше здесь было лишнее деление на 10, и игрок видел доходность
      // в 10 раз меньше реальной. Формула совпадает с processDividends.
      const dps = ((Number(i.stocks.price) || 0) * (Number(i.stocks.dividend_percent) || 0)) / 100
      return sum + dps * (Number(i.quantity) || 0)
    }
    return sum
  }, 0)

  const bestAsset = portfolio.reduce((best: any, item) => {
    const val = (item.stocks?.price || 0) * item.quantity
    return !best || val > (best.stocks?.price || 0) * best.quantity ? item : best
  }, null)

  const selectPlayer = (id: number) => {
    localStorage.setItem('selectedPlayerId', id.toString())
    fetchData()
  }

  const markAllRead = async () => {
    await sb.rpc('mark_my_notifications_read', { p_actor_id: player.id })
    fetchData()
  }

  const saveProfile = async () => {
    await sb.from('profiles').update({ avatar: profileAvatar, status: profileStatus }).eq('id', player.id)
    setShowProfile(false)
    fetchData()
  }

  const myHoldingMap: Record<string, number> = {}
  myHoldings.forEach((h: any) => {
    if (h.custom_currencies) myHoldingMap[h.currency_id] = h.amount
  })

  // ========== Покупка акций ==========
  const openBuyModal = (s: any) => {
    if (!player) return
    if (isOwn(s)) return toast.warning('Нельзя купить свою акцию!')
    setBuyModal({ stock: s, qty: 1 })
  }

  const executeBuy = async () => {
    if (!buyModal || !player) return
    if (tradeBusyRef.current) return
    const { stock, qty } = buyModal
    const totalUSD = stock.price * qty

    if (isCustomCur) {
      const h = myHoldings.find((h: any) => h.custom_currencies?.ticker === player.preferred_currency)
      if (!h) return toast.error('Валюта не найдена!')
      const needed = fromUSD(totalUSD, h.custom_currencies.current_rate)
      if (h.amount < needed) return toast.error(`Нужно ${needed} ${player.preferred_currency}, у вас ${h.amount}`)
    } else {
      if (player.balance < totalUSD) return toast.error(`Нужно $${totalUSD}`)
    }

    tradeBusyRef.current = true
    try {
      const { data: res, error } = await sb.rpc('market_buy_stock', {
        p_stock_id: stock.id,
        p_qty: qty,
        p_pay_currency: isCustomCur ? player.preferred_currency : 'USD',
        p_actor_id: player.id,
      })
      if (error) {
        toast.error(/function|schema cache/i.test(error.message) ? 'Запустите supabase-p0-complete.sql' : 'Ошибка покупки: ' + error.message)
        return
      }
      if (!(res as any)?.ok) {
        const r = (res as any)?.reason
        toast.error(
          r === 'own_stock' ? 'Нельзя купить свою акцию!' :
          r === 'no_funds' || r === 'no_currency_funds' ? 'Недостаточно средств для покупки!' :
          'Не удалось купить акции'
        )
        return
      }
      toast.success(`Куплено ${qty}×${stock.name}`)
      setBuyModal(null)
      fetchData()
    } finally {
      tradeBusyRef.current = false
    }
  }

  // ========== Продажа акций ==========
  const openSellModal = (item: any) => setSellModal({ item, qty: 1 })

  const executeSell = async () => {
    if (!sellModal || !player) return
    if (tradeBusyRef.current) return
    const { item, qty } = sellModal
    if (qty > item.quantity) return toast.error(`У вас только ${item.quantity} акций`)

    tradeBusyRef.current = true
    try {
      const { data: res, error } = await sb.rpc('market_sell_stock', {
        p_stock_id: item.stock_id,
        p_qty: qty,
        p_actor_id: player.id,
      })
      if (error) {
        toast.error(/function|schema cache/i.test(error.message) ? 'Запустите supabase-p0-complete.sql' : 'Ошибка продажи: ' + error.message)
        return
      }
      if (!(res as any)?.ok) {
        const r = (res as any)?.reason
        toast.error(
          r === 'not_enough_shares' ? 'Недостаточно акций в портфеле!' :
          // E-18: ликвидность выкупа = сколько эмитент уже продал инвесторам минус выкупленное
          r === 'no_liquidity'      ? `Эмитент пока не выкупает ${qty} шт. (готов выкупить до ${(res as any)?.available_mm ?? 0}) — продайте меньше или дождитесь новых покупок` :
          // E-18: выкуп платит эмитент; если у него нет денег — это его проблема, не ваша
          r === 'issuer_no_funds'   ? 'У эмитента сейчас нет денег на обратный выкуп — попробуйте позже' :
          'Не удалось продать акции'
        )
        return
      }
      toast.success(`Продано ${qty}×${item.stocks?.name || ''} (+$${(res as any)?.payout ?? 0})`)
      setSellModal(null)
      fetchData()
    } finally {
      tradeBusyRef.current = false
    }
  }

  // ========== Создание акции (IPO) ==========
  const handleCreateStock = async (e: any) => {
    e.preventDefault()
    if (tradeBusyRef.current) return
    const price = parseInt(stockPrice)
    if (!stockName || isNaN(price)) return toast.warning('Заполните все поля!')
    // Цена должна быть положительной: при отрицательной цене
    // changeBalance(-price) НАЧИСЛЯЛ деньги вместо списания.
    if (price <= 0) return toast.error('Цена акции должна быть больше нуля!')
    if (price > 10_000_000) return toast.error('Слишком большая цена акции.')
    if (player.balance < price) return toast.error(`Нужно $${price}`)

    tradeBusyRef.current = true
    try {
      const { data: res, error } = await sb.rpc('market_create_stock', {
        p_name: stockName.trim().toUpperCase(),
        p_price: price,
        p_type: stockType,
        p_with_div: withDiv,
        p_div_pct: withDiv ? divPct : 0,
        p_div_rounds: withDiv && !divInfinite ? divRounds : null,
        p_div_infinite: withDiv ? divInfinite : false,
        p_actor_id: player.id,
      })
      if (error) return toast.error(/function|schema cache/i.test(error.message) ? 'Запустите supabase-p0-complete.sql' : 'Ошибка: ' + error.message)
      if (!(res as any)?.ok) {
        return toast.error((res as any)?.reason === 'no_funds' ? `Недостаточно средств (нужно $${price})` : 'Не удалось выпустить акцию')
      }
      toast.success(`Акция ${stockName.toUpperCase()} выпущена на биржу!`)
      setStockName('')
      setStockPrice('')
      setWithDiv(false)
      await fetchData()
      setTab('market')
    } finally {
      tradeBusyRef.current = false
    }
  }

  // ========== Покупка валюты ==========
  const executeCurrencyBuy = async () => {
    if (!currencyBuyModal || !player || !currencyBuyAmt) return
    if (tradeBusyRef.current) return
    const cur = currencyBuyModal
    const amount = parseFloat(currencyBuyAmt)
    if (isNaN(amount) || amount <= 0) return
    const cost = toUSD(amount, cur.current_rate)
    if (player.balance < cost) return toast.error(`Нужно $${cost}!`)

    tradeBusyRef.current = true
    try {
      const { data: res, error } = await sb.rpc('market_buy_currency', {
        p_currency_id: cur.id,
        p_amount: amount,
        p_actor_id: player.id,
      })
      if (error) {
        toast.error(/function|schema cache/i.test(error.message) ? 'Запустите supabase-p0-complete.sql' : 'Ошибка: ' + error.message)
        return
      }
      if (!(res as any)?.ok) {
        const r = (res as any)?.reason
        toast.error(
          r === 'own_currency'        ? 'Нельзя покупать собственную валюту!' :
          r === 'insufficient_supply' ? `У эмитента доступно только ${(res as any)?.available ?? 0} ${cur.ticker}` :
          r === 'no_funds'            ? `Недостаточно USD (нужно $${cost})` :
          'Не удалось купить валюту'
        )
        return
      }
      toast.success(`Куплено ${amount} ${cur.ticker}`)
      setCurrencyBuyModal(null)
      setCurrencyBuyAmt('')
      fetchData()
    } finally {
      tradeBusyRef.current = false
    }
  }

  const setPreferred = async (ticker: string) => {
    await sb.from('profiles').update({ preferred_currency: ticker }).eq('id', player.id)
    fetchData()
  }

  // --- ЭКРАН ВЫБОРА ИГРОКА ---
  if (!player) {
    // Вход на биржу: под своим государством с карты либо
    // отдельный аккаунт с именем и паролем.
    return <MarketLogin onEnter={() => fetchData()} />
  }

  const buyActivePriceInfo = buyModal
    ? isCustomCur && activeCurRate > 0
      ? { amount: fromUSD(buyModal.stock.price * buyModal.qty, activeCurRate), ticker: player.preferred_currency }
      : { amount: buyModal.stock.price * buyModal.qty, ticker: 'USD' }
    : null

  return (
    <main className="min-h-screen bg-[#0b0e11] text-[#eaecef] relative">
      {/* ===== ШАПКА ===== */}
      <header className="border-b border-zinc-800 bg-[#12161c] px-4 md:px-6 py-3 sticky top-0 z-[100]">
        <div className="max-w-[1200px] mx-auto flex justify-between items-center gap-2 flex-wrap">
          {/* Левая часть – лого и навигация (ПК) */}
          <div className={`flex items-center gap-2 flex-wrap ${isMobile ? 'hidden' : ''}`}>
            <h1 className="text-yellow-500 font-black text-xl italic tracking-tighter">
              NEXUS<span className="text-white">TRADE</span>
            </h1>
            <NavBtn active={tab === 'market'} onClick={() => setTab('market')}>
              📈 Рынок
            </NavBtn>
            <NavBtn active={tab === 'portfolio'} onClick={() => setTab('portfolio')}>
              💼 Портфель
            </NavBtn>
            <NavBtn active={tab === 'my-stocks'} onClick={() => setTab('my-stocks')}>
              👑 Мои акции
            </NavBtn>
            <NavBtn active={tab === 'currencies'} onClick={() => setTab('currencies')}>
              💱 Валюты
            </NavBtn>
            <NavBtn active={tab === 'ipo'} onClick={() => setTab('ipo')}>
              🚀 IPO
            </NavBtn>
            <Link
              href="/commodities"
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-amber-400 hover:border-amber-500/50 transition-all"
            >
              🪙 Сырьё
            </Link>
            <Link
              href="/exchange"
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-emerald-400 hover:border-emerald-500/50 transition-all"
            >
              💱 Биржа
            </Link>
            <Link
              href="/trade"
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-amber-700/50 text-amber-500 hover:text-amber-400 hover:border-amber-500 transition-all"
            >
              🔄 Ресурсы
            </Link>
            <Link
              href="/map"
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-yellow-500 hover:border-yellow-500 transition-all"
            >
              🗺️ Карта
            </Link>
          </div>

          {/* Мобильное лого */}
          {isMobile && (
            <h1 className="text-yellow-500 font-black text-lg italic tracking-tighter">
              NEXUS<span className="text-white">TRADE</span>
            </h1>
          )}

          {/* Правая часть – переключатель вида, уведомления, баланс, профиль */}
          <div className="flex items-center gap-2">
            <button
              onClick={toggleViewMode}
              className={`text-[10px] font-black uppercase px-2 py-1.5 rounded-lg border transition-all ${
                isMobile
                  ? 'border-blue-500/60 text-blue-400 bg-blue-500/10'
                  : 'border-zinc-700 text-zinc-500 hover:border-zinc-500'
              }`}
            >
              {isMobile ? '📱 Моб' : '🖥️ ПК'}
            </button>

            {/* Уведомления */}
            <div className="relative">
              <button
                onClick={() => setShowNotifs((o) => !o)}
                className={`relative w-9 h-9 flex items-center justify-center rounded-lg border transition-all ${
                  showNotifs ? 'bg-zinc-800 border-zinc-600' : 'border-zinc-700 hover:border-zinc-500'
                }`}
              >
                🔔
                {unread > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] bg-red-500 rounded-full text-white text-[9px] font-black flex items-center justify-center px-1">
                    {unread}
                  </span>
                )}
              </button>
              {showNotifs && (
                <div className="absolute right-0 top-12 w-80 bg-[#12161c] border border-zinc-800 rounded-2xl shadow-2xl z-[200] overflow-hidden">
                  <div className="flex justify-between items-center p-4 border-b border-zinc-800">
                    <span className="font-black text-sm uppercase text-white">Уведомления</span>
                    <button
                      onClick={markAllRead}
                      className="text-[10px] text-zinc-500 hover:text-yellow-500 font-bold uppercase"
                    >
                      Прочитать все
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto">
                    {notifications.length === 0 && (
                      <p className="text-center text-zinc-600 text-sm p-6">Пусто</p>
                    )}
                    {notifications.map((n) => (
                      <div key={n.id} className={`p-4 border-b border-zinc-900 ${!n.is_read ? 'bg-zinc-900/60' : ''}`}>
                        <div className="flex justify-between items-start gap-2">
                          <div>
                            <p className="text-sm font-bold text-white">{n.title}</p>
                            <p className="text-xs text-zinc-400 mt-0.5">{n.message}</p>
                            <p className="text-[9px] text-zinc-600 mt-1">
                              {new Date(n.created_at).toLocaleString('ru')}
                            </p>
                          </div>
                          {!n.is_read && <div className="w-2 h-2 bg-red-500 rounded-full shrink-0 mt-1" />}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Баланс */}
            <div className="flex items-center gap-2 bg-[#1e2329] p-2 px-3 rounded-xl border border-zinc-700">
              <div className="text-right">
                <p className="text-[8px] text-zinc-500 font-bold uppercase">Баланс</p>
                <p className={`text-sm font-mono font-black ${isCustomCur ? 'text-emerald-400' : 'text-[#02c076]'}`}>
                  {displayBal()}
                </p>
                {isCustomCur && (
                  <p className="text-[9px] font-mono text-zinc-500">${fmtBal(player.balance)} USD</p>
                )}
                {netDiv > 0 && (
                  <p className="text-[9px] font-mono text-purple-400">+${netDiv}/мин</p>
                )}
                <DivCountdown s={divCountdown} known={divKnown} />
              </div>
              <div className="h-8 w-[1px] bg-zinc-700" />

              {/* Выбор активной валюты */}
              <div className="relative group">
                {/* F-09: на тач-устройствах hover не работает — меню открывается кликом */}
                <button onClick={() => setCurMenuOpen(v => !v)} aria-expanded={curMenuOpen}
                  className="flex flex-col items-center px-2 py-1 rounded-lg hover:bg-zinc-800/60 transition-all">
                  <p className="text-[8px] text-zinc-500 font-bold uppercase">Валюта</p>
                  <p className="text-sm font-mono font-black text-emerald-400">{player.preferred_currency || 'USD'}</p>
                </button>
                <div className={`${curMenuOpen ? 'block' : 'hidden'} absolute right-0 top-full mt-1 bg-[#12161c] border border-zinc-800 rounded-2xl shadow-2xl z-[300] min-w-[150px] overflow-hidden`}>
                  <div className="p-2 space-y-1">
                    <p className="text-[9px] font-black text-zinc-600 uppercase px-2 py-1">Валюта оплаты</p>
                    <button
                      onClick={() => { setPreferred('USD'); setCurMenuOpen(false) }}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                        !player.preferred_currency || player.preferred_currency === 'USD'
                          ? 'bg-yellow-500 text-black'
                          : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      💵 USD
                    </button>
                    {myHoldings
                      .filter((h: any) => h.custom_currencies && h.amount > 0)
                      .map((h: any) => (
                        <button
                          key={h.id}
                          onClick={() => { setPreferred(h.custom_currencies.ticker); setCurMenuOpen(false) }}
                          className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                            player.preferred_currency === h.custom_currencies.ticker
                              ? 'bg-emerald-500 text-black'
                              : 'text-zinc-300 hover:bg-zinc-800'
                          }`}
                        >
                          {h.custom_currencies.emoji} {h.custom_currencies.ticker}
                          <span className="text-[9px] opacity-60 ml-auto">{h.amount.toLocaleString()}</span>
                        </button>
                      ))}
                    {myHoldings.filter((h: any) => h.custom_currencies && h.amount > 0).length === 0 && (
                      <p className="text-[9px] text-zinc-600 px-2 pb-1">Нет других валют</p>
                    )}
                  </div>
                </div>
              </div>
              <div className="h-8 w-[1px] bg-zinc-700" />

              {/* Профиль */}
              <button
                onClick={() => setShowProfile(true)}
                className="flex flex-col items-end leading-none hover:opacity-80 transition-opacity"
              >
                <span className="text-[18px] mb-0.5">{player.avatar || '🏛️'}</span>
                <span className="text-[11px] font-black text-white">{player.username}</span>
                {player.status && <span className="text-[9px] text-zinc-500">{player.status}</span>}
              </button>

              {/* Админ / Выход */}
              <div className="flex flex-col gap-1 ml-1">
                {isAdmin && (
                  <a href="/admin" className="text-[9px] text-red-500 font-bold uppercase hover:underline">
                    Админ
                  </a>
                )}
                <button
                  onClick={() => {
                    localStorage.removeItem('selectedPlayerId')
                    adminCheckRef.current++
                    setIsAdmin(false)
                    setPlayer(null)
                  }}
                  className="text-[9px] text-zinc-500 font-bold uppercase hover:text-white"
                >
                  Выход
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Мобильная навигация под шапкой */}
        {isMobile && (
          <div className="flex gap-2 mt-2 overflow-x-auto pb-1 scrollbar-none">
            <NavBtn active={tab === 'market'} onClick={() => setTab('market')} mobile>
              📈 Рынок
            </NavBtn>
            <NavBtn active={tab === 'portfolio'} onClick={() => setTab('portfolio')} mobile>
              💼 Портфель
            </NavBtn>
            <NavBtn active={tab === 'my-stocks'} onClick={() => setTab('my-stocks')} mobile>
              👑 Мои
            </NavBtn>
            <NavBtn active={tab === 'currencies'} onClick={() => setTab('currencies')} mobile>
              💱 Валюты
            </NavBtn>
            <NavBtn active={tab === 'ipo'} onClick={() => setTab('ipo')} mobile>
              🚀 IPO
            </NavBtn>
            <Link
              href="/commodities"
              className="shrink-0 text-[11px] font-black uppercase py-3 px-3 rounded-xl border border-amber-700/40 text-amber-400"
            >
              🪙
            </Link>
            <Link
              href="/exchange"
              className="shrink-0 text-[11px] font-black uppercase py-3 px-3 rounded-xl border border-emerald-700/40 text-emerald-400"
            >
              💱
            </Link>
          </div>
        )}
      </header>

      {/* Live-лента */}
      <div className="bg-[#1e2329] border-b border-zinc-800 px-6 py-2 overflow-hidden">
        <div className="max-w-[1200px] mx-auto flex items-center gap-3">
          <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse shrink-0" />
          <div className="flex gap-6 text-[10px] text-zinc-400 font-bold overflow-x-auto whitespace-nowrap scrollbar-none">
            {transactions.slice(0, 5).map((t, i) => (
              <span key={i}>
                💹 <span className="text-yellow-500">{t.stocks?.name}</span>×{t.quantity} за{' '}
                <span className="text-green-400">${t.total_amount?.toLocaleString()}</span>
              </span>
            ))}
            {transactions.length === 0 && <span>Биржа NEXUS работает в штатном режиме</span>}
            {lastDivPayout && <span className="text-purple-400">✨ Дивиденды в {lastDivPayout}</span>}
          </div>
        </div>
      </div>

      <div className={`max-w-[1200px] mx-auto ${isMobile ? 'p-3' : 'p-6'}`}>
        {/* ===== РЫНОК АКЦИЙ ===== */}
        {tab === 'market' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-xs font-black uppercase text-zinc-500 tracking-widest">📊 Рынок акций</h2>
              {!isMobile && (
                <button
                  onClick={() => setCompactView((v) => !v)}
                  className={`text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border transition-all ${
                    compactView
                      ? 'bg-zinc-800 border-zinc-600 text-white'
                      : 'border-zinc-700 text-zinc-500 hover:border-zinc-500'
                  }`}
                >
                  {compactView ? '⊞ Карточки' : '☰ Компакт'}
                </button>
              )}
            </div>

            {!compactView || isMobile ? (
              <div className={`grid gap-4 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'}`}>
                {stocks.map((s) => {
                  const mine = isOwn(s)
                  const candles = stockCandles[s.id] || []
                  const up = candles.length >= 2 ? candles[candles.length - 1].close >= candles[0].open : true
                  return (
                    <div
                      key={s.id}
                      className={`bg-[#12161c] border rounded-2xl p-5 transition-all ${
                        mine ? 'border-amber-500/30 bg-amber-900/5' : 'border-zinc-800 hover:border-zinc-600'
                      }`}
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div>
                          <span className="text-[9px] font-black text-yellow-500 uppercase">{s.type}</span>
                          <h3 className={`font-black text-white uppercase mt-0.5 ${isMobile ? 'text-xl' : 'text-lg'}`}>
                            {s.name}
                          </h3>
                          {mine && (
                            <span className="inline-flex items-center gap-1 mt-1 text-[9px] bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-full">
                              ⭐ Ваша акция
                            </span>
                          )}
                        </div>
                        <div className="text-right">
                          <p className={`font-mono font-black text-green-400 ${isMobile ? 'text-3xl' : 'text-2xl'}`}>
                            ${s.price}
                          </p>
                          <button
                            onClick={async () => {
                              const c = await loadStockCandles(s.id, s.price)
                              setChartModal({ stock: s, candles: c })
                            }}
                            className="text-[9px] text-zinc-500 hover:text-yellow-500 transition-colors font-bold mt-0.5"
                          >
                            📊 График
                          </button>
                        </div>
                      </div>
                      {candles.length >= 2 && (
                        <div className="mb-2">
                          <Spark data={candles.slice(-20).map((c: any) => c.close)} up={up} />
                        </div>
                      )}
                      {s.dividend_percent > 0 && (
                        <p className="text-[10px] text-purple-400 font-bold mb-3">
                          💰 {s.dividend_percent}%/мин · {s.dividend_infinite ? '∞' : `${s.dividend_rounds} раунд`}
                        </p>
                      )}
                      {!mine && (
                        <button
                          onClick={() => openBuyModal(s)}
                          className={`w-full bg-zinc-800 hover:bg-yellow-500 hover:text-black border border-zinc-700 rounded-xl font-black uppercase transition-all ${
                            isMobile ? 'py-3 text-sm' : 'py-2 text-[10px]'
                          }`}
                        >
                          Купить
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="bg-[#12161c] rounded-2xl border border-zinc-800 overflow-hidden">
                <table className="w-full text-left">
                  <thead className="bg-[#1e2329] text-zinc-500 text-[9px] uppercase font-black border-b border-zinc-800">
                    <tr>
                      <th className="px-4 py-3">Актив</th>
                      <th className="px-4 py-3">Тип</th>
                      <th className="px-4 py-3">Дивиденды</th>
                      <th className="px-4 py-3 text-right">Цена</th>
                      <th className="px-4 py-3 text-right">Действие</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {stocks.map((s) => {
                      const mine = isOwn(s)
                      return (
                        <tr key={s.id} className={`transition-colors ${mine ? 'opacity-50' : 'hover:bg-zinc-800/30'}`}>
                          <td className="px-4 py-3 text-sm font-bold text-white uppercase relative">
                            {s.name}
                            {mine && (
                              <span className="ml-2 text-[9px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded-full">
                                ⭐
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[10px] text-zinc-500">{s.type}</td>
                          <td className="px-4 py-3 text-[10px]">
                            {s.dividend_percent > 0 ? (
                              <span className="text-purple-400">💰 {s.dividend_percent}%</span>
                            ) : (
                              <span className="text-zinc-700">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-green-400">${s.price}</td>
                          <td className="px-4 py-3 text-right flex gap-1 justify-end">
                            <button
                              onClick={async () => {
                                const c = await loadStockCandles(s.id, s.price)
                                setChartModal({ stock: s, candles: c })
                              }}
                              className="bg-zinc-800 hover:bg-zinc-700 px-2 py-1 rounded-lg text-[9px] font-black text-zinc-400 transition-all"
                            >
                              📊
                            </button>
                            {!mine && (
                              <button
                                onClick={() => openBuyModal(s)}
                                className="bg-zinc-800 hover:bg-yellow-500 hover:text-black border border-zinc-700 px-3 py-1 rounded-lg font-black text-[9px] uppercase transition-all"
                              >
                                Купить
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ===== ПОРТФЕЛЬ ===== */}
        {tab === 'portfolio' && (
          <div className="space-y-6">
            {portfolio.length === 0 ? (
              <div className="text-center py-20">
                <div className="text-6xl mb-4">📭</div>
                <h3 className="text-xl font-black text-white mb-2">Портфель пуст</h3>
                <button
                  onClick={() => setTab('market')}
                  className="bg-yellow-500 text-black px-8 py-3 rounded-xl font-black text-sm hover:bg-yellow-400 transition-all"
                >
                  Открыть рынок →
                </button>
              </div>
            ) : (
              <>
                {bestAsset && (
                  <div className="bg-gradient-to-r from-yellow-500/10 to-transparent border border-yellow-500/30 rounded-2xl p-4">
                    <p className="text-[9px] font-black text-yellow-500 uppercase mb-1">🏆 Лучший актив</p>
                    <p className="font-black text-white">
                      {bestAsset.stocks?.name} —{' '}
                      <span className="text-green-400">
                        ${((bestAsset.stocks?.price || 0) * bestAsset.quantity).toLocaleString()}
                      </span>
                    </p>
                  </div>
                )}
                {netDiv > 0 && (
                  <div className="bg-purple-900/20 border border-purple-800/30 rounded-2xl p-4">
                    <p className="text-[9px] font-black text-purple-400 uppercase mb-1">💰 Дивиденды</p>
                    <p className={`font-mono font-black text-purple-300 ${isMobile ? 'text-2xl' : 'text-xl'}`}>
                      +${netDiv.toFixed(2)}/мин
                    </p>
                    <p className="text-xs text-zinc-500 mt-1">
                      Следующая выплата <DivCountdown s={divCountdown} known={divKnown} />
                    </p>
                  </div>
                )}
                <div className={`grid gap-4 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'}`}>
                  {portfolio.map((item, i) => {
                    const pnl =
                      item.stocks?.price && item.buy_price ? (item.stocks.price - item.buy_price) * item.quantity : 0
                    return (
                      <div key={i} className="bg-[#12161c] border border-zinc-800 p-5 rounded-2xl">
                        <div className="flex justify-between items-start mb-3">
                          <h4 className={`font-bold uppercase italic text-white ${isMobile ? 'text-xl' : 'text-lg'}`}>
                            {item.stocks?.name}
                          </h4>
                          <button
                            onClick={async () => {
                              const c = await loadStockCandles(item.stock_id, item.stocks?.price || 0)
                              setChartModal({ stock: item.stocks, candles: c })
                            }}
                            className="text-[9px] text-zinc-500 hover:text-yellow-500 font-bold transition-colors"
                          >
                            📊 График
                          </button>
                        </div>
                        {item.stocks?.dividend_percent > 0 && (
                          <div className="mb-3 text-[10px] font-bold text-purple-400 bg-purple-900/20 border border-purple-800/30 px-3 py-2 rounded-lg">
                            💰 {item.stocks.dividend_percent}%/мин · +$
                            {((item.stocks.price * item.stocks.dividend_percent) / 100) * item.quantity}/тик
                          </div>
                        )}
                        <div className="flex justify-between border-t border-zinc-800 pt-3 mb-3">
                          <div>
                            <p className="text-[9px] text-zinc-500">Кол-во</p>
                            <p className="font-bold text-white">{item.quantity}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-[9px] text-zinc-500">Вход</p>
                            <p className="font-mono font-bold text-zinc-400">${item.buy_price}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-[9px] text-zinc-500">Сейчас</p>
                            <p className="font-mono font-bold text-white">${item.stocks?.price}</p>
                          </div>
                        </div>
                        {/* P&L */}
                        <div
                          className={`text-[10px] font-bold px-3 py-1.5 rounded-lg mb-3 ${
                            pnl >= 0 ? 'bg-green-900/20 text-green-400' : 'bg-red-900/20 text-red-400'
                          }`}
                        >
                          P&L: {pnl >= 0 ? '+' : ''}${Math.round(pnl * 100) / 100}
                        </div>
                        {/* Кнопка продажи */}
                        <button
                          onClick={() => openSellModal(item)}
                          className="w-full py-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-xl font-black text-[11px] uppercase transition-all border border-red-900/30"
                        >
                          Продать
                        </button>
                      </div>
                    )
                  })}
                </div>
                <div className="bg-[#12161c] border border-zinc-800 rounded-2xl overflow-hidden">
                  <div className="bg-[#1e2329] px-5 py-3 border-b border-zinc-800">
                    <h3 className="text-[10px] font-black uppercase text-zinc-500 tracking-widest">История транзакций</h3>
                  </div>
                  {transactions.length === 0 ? (
                    <p className="text-center text-zinc-600 py-6 text-sm">Нет транзакций</p>
                  ) : (
                    <div className="divide-y divide-zinc-900">
                      {transactions.map((t, i) => (
                        <div key={i} className="flex justify-between items-center px-5 py-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                className={`text-[9px] font-black px-1.5 py-0.5 rounded ${
                                  t.transaction_type === 'sell'
                                    ? 'bg-red-500/20 text-red-400'
                                    : 'bg-green-500/20 text-green-400'
                                }`}
                              >
                                {t.transaction_type === 'sell' ? 'SELL' : 'BUY'}
                              </span>
                              <p className={`font-bold text-white ${isMobile ? 'text-base' : 'text-sm'}`}>
                                {t.stocks?.name}
                              </p>
                            </div>
                            <p className="text-[10px] text-zinc-500">{new Date(t.created_at).toLocaleString('ru')}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-xs text-zinc-400">×{t.quantity}</p>
                            <p
                              className={`font-mono font-bold ${
                                t.transaction_type === 'sell' ? 'text-green-400' : 'text-red-400'
                              }`}
                            >
                              {t.transaction_type === 'sell' ? '+' : '-'}${t.total_amount?.toLocaleString()}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* ===== МОИ АКЦИИ ===== */}
        {tab === 'my-stocks' && (
          <div className="space-y-6">
            <h2 className="text-xl font-black text-white mb-4 flex items-center gap-2">
              👑 Мои акции
              {myStocks.length > 0 && (
                <span className="text-xs bg-amber-500/20 text-amber-400 px-2 py-0.5 rounded-full">
                  {myStocks.length}
                </span>
              )}
            </h2>
            {myStocks.length === 0 ? (
              <div className="text-center py-12 bg-[#12161c] rounded-2xl border border-dashed border-zinc-700">
                <p className="text-4xl mb-3">🏭</p>
                <p className="text-zinc-400 mb-2">У вас пока нет созданных акций</p>
                <button
                  onClick={() => setTab('ipo')}
                  className="text-yellow-500 hover:underline font-bold text-sm"
                >
                  Создать компанию →
                </button>
              </div>
            ) : (
              myStocks.map((stock) => {
                const holders = myStockHolders[stock.id] || []
                const totalSupply = holders.reduce((sum, h) => sum + h.quantity, 0)
                const capitalization = stock.price * totalSupply
                const dividendsPaid = myStockDividends[stock.id] || 0
                return (
                  <div key={stock.id} className="bg-[#12161c] border border-zinc-800 rounded-3xl p-6">
                    <div className="flex flex-wrap justify-between items-start gap-4">
                      <div className="flex-1">
                        <div className="flex items-center gap-3 flex-wrap">
                          <h3 className="text-2xl font-black text-white uppercase">{stock.name}</h3>
                          <span className="text-sm bg-yellow-500/20 text-yellow-400 px-2 py-0.5 rounded-full">
                            {stock.type}
                          </span>
                          {stock.dividend_percent > 0 && (
                            <span className="text-sm bg-purple-500/20 text-purple-400 px-2 py-0.5 rounded-full">
                              💰 {stock.dividend_percent}%
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
                          <div className="bg-zinc-900/50 rounded-xl p-3">
                            <p className="text-[9px] text-zinc-500 uppercase font-black">Цена</p>
                            <p className="text-lg font-mono font-black text-green-400">${stock.price}</p>
                          </div>
                          <div className="bg-zinc-900/50 rounded-xl p-3">
                            <p className="text-[9px] text-zinc-500 uppercase font-black">Капитализация</p>
                            <p className="text-lg font-mono font-black text-white">
                              ${Math.round(capitalization).toLocaleString()}
                            </p>
                          </div>
                          <div className="bg-zinc-900/50 rounded-xl p-3">
                            <p className="text-[9px] text-zinc-500 uppercase font-black">Держателей</p>
                            <p className="text-lg font-mono font-black text-amber-400">{holders.length}</p>
                          </div>
                          <div className="bg-zinc-900/50 rounded-xl p-3">
                            <p className="text-[9px] text-zinc-500 uppercase font-black">Дивиденды выплачено</p>
                            <p className="text-lg font-mono font-black text-purple-400">
                              ${dividendsPaid.toLocaleString()}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Список держателей */}
                    <div className="mt-6 border-t border-zinc-800 pt-4">
                      <p className="text-sm font-black text-zinc-400 mb-3">📋 Держатели акций</p>
                      {holders.length === 0 ? (
                        <p className="text-zinc-600 text-sm">Пока никто не купил ваши акции</p>
                      ) : (
                        <div className="space-y-2 max-h-60 overflow-y-auto pr-2">
                          {holders.map((h: any) => (
                            <div
                              key={h.id}
                              className="flex justify-between items-center bg-zinc-900/30 rounded-xl px-4 py-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-lg">{h.profiles?.avatar || '👤'}</span>
                                <span className="font-bold text-white">{h.profiles?.username || 'Неизвестно'}</span>
                              </div>
                              <span className="font-mono text-amber-400 font-black">{h.quantity} шт</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        )}

        {/* ===== ВАЛЮТЫ ===== */}
        {tab === 'currencies' && (
          <div className="space-y-4">
            <div className="flex justify-between items-center flex-wrap gap-2">
              <h2 className="text-xs font-black uppercase text-zinc-500 tracking-widest">💱 Биржа валют</h2>
              <Link
                href="/exchange"
                className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-emerald-700/50 text-emerald-400 hover:bg-emerald-900/20 transition-all"
              >
                Полная биржа →
              </Link>
            </div>

            {/* Мой кошелёк */}
            <div className="bg-gradient-to-br from-[#12161c] to-[#1a1f28] border border-zinc-700 rounded-3xl p-6 shadow-xl">
              <p className="text-[10px] font-black text-zinc-500 uppercase mb-4 tracking-widest">💼 Мой кошелёк</p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {/* USD */}
                <div
                  className={`rounded-2xl p-4 border-2 cursor-pointer transition-all ${
                    !player.preferred_currency || player.preferred_currency === 'USD'
                      ? 'border-yellow-500 bg-yellow-500/10'
                      : 'border-zinc-700 bg-zinc-800/30 hover:border-zinc-600'
                  }`}
                  onClick={() => { setPreferred('USD'); setCurMenuOpen(false) }}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-xl">💵</span>
                    <span className="text-[10px] font-black text-zinc-400">USD</span>
                    {(!player.preferred_currency || player.preferred_currency === 'USD') && (
                      <span className="ml-auto text-[9px] bg-yellow-500 text-black px-1.5 py-0.5 rounded font-black">
                        АКТИВ
                      </span>
                    )}
                  </div>
                  <p className="text-xl font-mono font-black text-yellow-400">${fmtBal(player.balance)}</p>
                  <p className="text-[9px] text-zinc-600 mt-1">Базовая валюта</p>
                </div>

                {myHoldings
                  .filter((h: any) => h.custom_currencies && h.amount > 0)
                  .map((h: any) => {
                    const isActive = player.preferred_currency === h.custom_currencies.ticker
                    return (
                      <div
                        key={h.id}
                        className={`rounded-2xl p-4 border-2 cursor-pointer transition-all ${
                          isActive
                            ? 'border-emerald-500 bg-emerald-500/10'
                            : 'border-zinc-700 bg-zinc-800/30 hover:border-zinc-600'
                        }`}
                        onClick={() => { setPreferred(h.custom_currencies.ticker); setCurMenuOpen(false) }}
                      >
                        <div className="flex items-center gap-2 mb-2">
                          <span className="text-xl">{h.custom_currencies.emoji}</span>
                          <span className="text-[10px] font-black text-zinc-400">{h.custom_currencies.ticker}</span>
                          {isActive && (
                            <span className="ml-auto text-[9px] bg-emerald-500 text-black px-1.5 py-0.5 rounded font-black">
                              АКТИВ
                            </span>
                          )}
                        </div>
                        <p className="text-xl font-mono font-black text-white">{fmtBal(h.amount)}</p>
                        <p className="text-[9px] text-zinc-500 mt-1">
                          ≈${toUSD(h.amount, h.custom_currencies.current_rate).toLocaleString()}
                        </p>
                      </div>
                    )
                  })}
              </div>
              {isCustomCur && (
                <div className="mt-4 bg-emerald-900/20 border border-emerald-800/40 rounded-xl px-4 py-3">
                  <p className="text-[10px] text-emerald-400 font-bold">
                    ⚡ Активна: <span className="text-white">{player.preferred_currency}</span> — покупки списываются в
                    этой валюте
                  </p>
                </div>
              )}
            </div>

            {/* Список доступных валют */}
            <div className="space-y-3">
              <p className="text-[10px] font-black text-zinc-600 uppercase tracking-widest">Доступные валюты</p>
              {currencies.length === 0 ? (
                <div className="text-center py-12 bg-[#12161c] border border-zinc-800 rounded-2xl">
                  <p className="text-3xl mb-2">💎</p>
                  <p className="text-zinc-500">Нет валют. </p>
                  <Link href="/exchange" className="text-yellow-500 hover:underline text-sm font-bold">
                    Создайте!
                  </Link>
                </div>
              ) : (
                <div className={`grid gap-3 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
                  {currencies.map((cur: any) => {
                    const myAmt = myHoldingMap[cur.id] || 0
                    const isActive = player.preferred_currency === cur.ticker
                    const isOwn = cur.owner_id === player.id
                    const costFor100 = toUSD(100, cur.current_rate)

                    return (
                      <div
                        key={cur.id}
                        className={`bg-[#12161c] border rounded-2xl p-5 transition-all ${
                          isActive ? 'border-emerald-500/40 bg-emerald-900/5' : 'border-zinc-800 hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex items-center gap-3">
                            <span className="text-3xl">{cur.emoji}</span>
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-black text-white">{cur.name}</p>
                                <span className="text-[10px] font-black text-zinc-500 bg-zinc-800 px-2 py-0.5 rounded">
                                  {cur.ticker}
                                </span>
                                {isOwn && (
                                  <span className="text-[9px] bg-yellow-500/20 text-yellow-400 px-1.5 py-0.5 rounded font-black">
                                    МОЯ
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-zinc-500 mt-1">
                                1 {cur.ticker} = <span className="text-white font-mono">${cur.current_rate}</span>
                              </p>
                            </div>
                          </div>
                          <p className="text-lg font-mono font-black text-green-400">${cur.current_rate}</p>
                        </div>

                        {myAmt > 0 && (
                          <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl px-3 py-2 mb-3 flex justify-between">
                            <span className="text-xs text-zinc-400">У вас:</span>
                            <div className="text-right">
                              <span className="text-sm font-mono font-black text-emerald-400">
                                {fmtBal(myAmt)} {cur.ticker}
                              </span>
                              <span className="text-[10px] text-zinc-500 ml-2">
                                ≈${toUSD(myAmt, cur.current_rate).toLocaleString()}
                              </span>
                            </div>
                          </div>
                        )}

                        <div className="flex gap-2">
                          {myAmt > 0 && (
                            <button
                              onClick={() => setPreferred(cur.ticker)}
                              className={`flex-1 py-2 rounded-xl text-[10px] font-black transition-all ${
                                isActive
                                  ? 'bg-emerald-500 text-black'
                                  : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
                              }`}
                            >
                              {isActive ? '✓ Активна' : 'Выбрать'}
                            </button>
                          )}
                          {!isOwn && (
                            <button
                              onClick={() => {
                                setCurrencyBuyModal(cur)
                                setCurrencyBuyAmt('')
                              }}
                              className="flex-1 py-2 rounded-xl text-[10px] font-black bg-zinc-800 hover:bg-yellow-500 hover:text-black transition-all border border-zinc-700"
                            >
                              Купить
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ===== IPO ===== */}
        {tab === 'ipo' && (
          <div className="max-w-lg mx-auto bg-[#12161c] p-8 rounded-3xl border border-zinc-800 shadow-2xl">
            <h3 className="text-lg font-black uppercase italic mb-6 text-center text-yellow-500">🚀 Запуск компании</h3>
            <form onSubmit={handleCreateStock} className="space-y-4">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Название</label>
                <input
                  value={stockName}
                  onChange={(e) => setStockName(e.target.value)}
                  placeholder="Напр: ТЕСЛА"
                  className="w-full bg-[#1e2329] p-4 rounded-xl border border-zinc-700 outline-none text-white font-bold focus:border-zinc-500 transition-colors"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Цена открытия ($)</label>
                <input
                  type="number"
                  value={stockPrice}
                  onChange={(e) => setStockPrice(e.target.value)}
                  className="w-full bg-[#1e2329] p-4 rounded-xl border border-zinc-700 outline-none text-white font-mono focus:border-zinc-500 transition-colors"
                />
              </div>
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Тип</label>
                <select
                  value={stockType}
                  onChange={(e) => setStockType(e.target.value)}
                  className="w-full bg-[#1e2329] p-4 rounded-xl border border-zinc-700 text-white font-bold outline-none"
                >
                  <option>Региональная</option>
                  <option>Заводская</option>
                </select>
              </div>
              <div
                onClick={() => (withDiv ? setWithDiv(false) : setShowDivModal(true))}
                className={`flex items-center gap-3 p-4 rounded-xl border cursor-pointer transition-all ${
                  withDiv
                    ? 'bg-purple-900/20 border-purple-500/60'
                    : 'bg-[#1e2329] border-zinc-700 hover:bg-zinc-800'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded border-2 flex items-center justify-center ${
                    withDiv ? 'bg-purple-500 border-purple-500' : 'border-zinc-600'
                  }`}
                >
                  {withDiv && <span className="text-white text-xs">✓</span>}
                </div>
                <div>
                  <p className="text-sm font-bold text-zinc-300 uppercase tracking-tighter">Дивиденды (каждую минуту)</p>
                  {withDiv && (
                    <p className="text-[10px] text-purple-400">
                      {divPct}% · {divInfinite ? '∞ раундов' : `${divRounds} раунд(а)`}
                    </p>
                  )}
                </div>
              </div>
              <div className="pt-4 text-center">
                <p className="text-[9px] text-zinc-500 uppercase font-black mb-4">
                  Стоимость: <span className="text-red-500">${stockPrice || 0}</span>
                </p>
                <button
                  type="submit"
                  className="w-full py-4 bg-yellow-500 text-black font-black rounded-xl uppercase text-xs hover:bg-yellow-400 transition-all border border-yellow-400 active:scale-95"
                >
                  Оплатить и выпустить
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* ===== МОДАЛКА ПОКУПКИ ===== */}
      {buyModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[300]">
          <div
            className={`bg-[#12161c] border border-zinc-800 rounded-3xl shadow-2xl nexus-fade-up-95 duration-150 ${
              isMobile ? 'w-full rounded-b-none fixed bottom-0 p-6' : 'p-8 max-w-sm w-full mx-4'
            }`}
          >
            <h2 className="text-xl font-black text-yellow-500 mb-1 uppercase">{buyModal.stock.name}</h2>
            <p className="text-zinc-500 text-sm mb-6">
              Цена: <span className="text-green-400 font-mono">${buyModal.stock.price}</span>
              {isCustomCur && activeCurRate > 0 && (
                <span className="ml-2 text-emerald-400 text-[11px]">
                  ≈{fromUSD(buyModal.stock.price, activeCurRate)} {player.preferred_currency}
                </span>
              )}
            </p>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">Количество</label>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setBuyModal((m: any) => ({ ...m, qty: Math.max(1, m.qty - 1) }))}
                    className="w-12 h-12 bg-zinc-800 hover:bg-zinc-700 rounded-xl font-black text-xl border border-zinc-700"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    value={buyModal.qty}
                    onChange={(e) =>
                      setBuyModal((m: any) => ({ ...m, qty: Math.max(1, parseInt(e.target.value) || 1) }))
                    }
                    className="flex-1 bg-[#1e2329] border border-zinc-700 p-3 rounded-xl text-center text-white font-mono font-bold text-xl outline-none"
                  />
                  <button
                    onClick={() => setBuyModal((m: any) => ({ ...m, qty: m.qty + 1 }))}
                    className="w-12 h-12 bg-zinc-800 hover:bg-zinc-700 rounded-xl font-black text-xl border border-zinc-700"
                  >
                    +
                  </button>
                </div>
                <div className="flex gap-2 mt-2">
                  {[1, 5, 10, 25].map((n) => (
                    <button
                      key={n}
                      onClick={() => setBuyModal((m: any) => ({ ...m, qty: n }))}
                      className={`flex-1 py-2 rounded-lg text-xs font-bold border transition-all ${
                        buyModal.qty === n
                          ? 'bg-yellow-500 text-black border-yellow-500'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:bg-zinc-800'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="bg-zinc-900/60 rounded-xl p-4 border border-zinc-800">
                <div className="flex justify-between text-sm">
                  <span className="text-zinc-400">USD:</span>
                  <span className="font-mono font-black text-white">
                    ${(buyModal.stock.price * buyModal.qty).toLocaleString()}
                  </span>
                </div>
                {buyActivePriceInfo && buyActivePriceInfo.ticker !== 'USD' && (
                  <div className="flex justify-between text-sm mt-1">
                    <span className="text-emerald-400">{buyActivePriceInfo.ticker}:</span>
                    <span className="font-mono font-black text-emerald-400">
                      {buyActivePriceInfo.amount.toLocaleString()} {buyActivePriceInfo.ticker}
                    </span>
                  </div>
                )}
                {/* Комиссия биржи — сгорает, поэтому показываем отдельно */}
                <div className="flex justify-between text-xs mt-1 pt-1 border-t border-zinc-800">
                  <span className="text-zinc-500">Комиссия биржи (2%):</span>
                  <span className="font-mono text-zinc-500">
                    ${(buyModal.stock.price * buyModal.qty * 0.02).toFixed(2)}
                  </span>
                </div>
                <div className="flex justify-between text-xs mt-0.5">
                  <span className="text-zinc-500">Продавец получит:</span>
                  <span className="font-mono text-zinc-400">
                    ${(buyModal.stock.price * buyModal.qty * 0.98).toFixed(2)}
                  </span>
                </div>
                {buyModal.stock.dividend_percent > 0 && (
                  <div className="flex justify-between text-xs mt-1">
                    <span className="text-purple-400">Дивиденды:</span>
                    <span className="text-purple-400 font-mono">
                      +$
                      {(
                        (buyModal.stock.price * buyModal.stock.dividend_percent) /
                        100 *
                        buyModal.qty
                      ).toFixed(2)}
                      /мин
                    </span>
                  </div>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setBuyModal(null)}
                  className="flex-1 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 py-3 rounded-xl font-bold text-sm"
                >
                  Отмена
                </button>
                <button
                  onClick={executeBuy}
                  className="flex-1 bg-yellow-500 hover:bg-yellow-400 text-black py-3 rounded-xl font-black text-sm"
                >
                  Купить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== МОДАЛКА ПРОДАЖИ ===== */}
      {sellModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[300]">
          <div
            className={`bg-[#12161c] border border-zinc-800 rounded-3xl shadow-2xl nexus-fade-up-95 ${
              isMobile ? 'w-full rounded-b-none fixed bottom-0 p-6' : 'p-8 max-w-sm w-full mx-4'
            }`}
          >
            <h2 className="text-xl font-black text-red-400 mb-1 uppercase">Продать: {sellModal.item.stocks?.name}</h2>
            <p className="text-zinc-500 text-sm mb-6">
              Цена: <span className="font-mono text-white">${sellModal.item.stocks?.price}</span> · Доступно:{' '}
              <span className="text-amber-400 font-bold">{sellModal.item.quantity} акций</span>
            </p>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">Количество</label>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setSellModal((m: any) => ({ ...m, qty: Math.max(1, m.qty - 1) }))}
                    className="w-12 h-12 bg-zinc-800 hover:bg-zinc-700 rounded-xl font-black text-xl border border-zinc-700"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    max={sellModal.item.quantity}
                    value={sellModal.qty}
                    onChange={(e) =>
                      setSellModal((m: any) => ({
                        ...m,
                        qty: Math.min(m.item.quantity, Math.max(1, parseInt(e.target.value) || 1)),
                      }))
                    }
                    className="flex-1 bg-[#1e2329] border border-zinc-700 p-3 rounded-xl text-center text-white font-mono font-bold text-xl outline-none"
                  />
                  <button
                    onClick={() => setSellModal((m: any) => ({ ...m, qty: Math.min(m.item.quantity, m.qty + 1) }))}
                    className="w-12 h-12 bg-zinc-800 hover:bg-zinc-700 rounded-xl font-black text-xl border border-zinc-700"
                  >
                    +
                  </button>
                </div>
                <div className="flex gap-2 mt-2">
                  {[
                    { l: '25%', v: Math.max(1, Math.floor(sellModal.item.quantity * 0.25)) },
                    { l: '50%', v: Math.max(1, Math.floor(sellModal.item.quantity * 0.5)) },
                    { l: '75%', v: Math.max(1, Math.floor(sellModal.item.quantity * 0.75)) },
                    { l: '100%', v: sellModal.item.quantity },
                  ].map(({ l, v }) => (
                    <button
                      key={l}
                      onClick={() => setSellModal((m: any) => ({ ...m, qty: v }))}
                      className={`flex-1 py-2 rounded-lg text-xs font-bold border transition-all ${
                        sellModal.qty === v
                          ? 'bg-red-500 text-white border-red-500'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:bg-zinc-800'
                      }`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
              <div className="bg-zinc-900/60 rounded-xl p-4 border border-zinc-800">
                <div className="flex justify-between text-sm">
                  <span className="text-zinc-400">Получите:</span>
                  <span className="font-mono font-black text-green-400">
                    +${(sellModal.item.stocks?.price * sellModal.qty).toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between text-xs mt-1">
                  <span className="text-zinc-500">P&L:</span>
                  <span
                    className={`font-mono font-bold ${
                      (sellModal.item.stocks?.price - sellModal.item.buy_price) * sellModal.qty >= 0
                        ? 'text-green-400'
                        : 'text-red-400'
                    }`}
                  >
                    {((sellModal.item.stocks?.price - sellModal.item.buy_price) * sellModal.qty >= 0 ? '+' : '')}$
                    {Math.round((sellModal.item.stocks?.price - sellModal.item.buy_price) * sellModal.qty * 100) / 100}
                  </span>
                </div>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setSellModal(null)}
                  className="flex-1 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 py-3 rounded-xl font-bold text-sm"
                >
                  Отмена
                </button>
                <button
                  onClick={executeSell}
                  className="flex-1 bg-red-500 hover:bg-red-400 text-white py-3 rounded-xl font-black text-sm"
                >
                  Продать за ${(sellModal.item.stocks?.price * sellModal.qty).toLocaleString()}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== МОДАЛКА ГРАФИКА ===== */}
      {chartModal && (
        <CandleModal
          candles={chartModal.candles}
          name={chartModal.stock?.name || ''}
          onClose={() => setChartModal(null)}
        />
      )}

      {/* ===== МОДАЛКА ПОКУПКИ ВАЛЮТЫ ===== */}
      {currencyBuyModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[300]">
          <div
            className={`bg-[#12161c] border border-zinc-800 rounded-3xl shadow-2xl nexus-fade-up-95 ${
              isMobile ? 'w-full rounded-b-none fixed bottom-0 p-6' : 'p-8 max-w-sm w-full mx-4'
            }`}
          >
            <div className="flex items-center gap-3 mb-6">
              <span className="text-3xl">{currencyBuyModal.emoji}</span>
              <div>
                <h2 className="text-xl font-black text-white">{currencyBuyModal.name}</h2>
                <p className="text-sm text-zinc-500">
                  1 {currencyBuyModal.ticker} = ${currencyBuyModal.current_rate}
                </p>
              </div>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">
                  Количество ({currencyBuyModal.ticker})
                </label>
                <input
                  type="number"
                  min="1"
                  value={currencyBuyAmt}
                  onChange={(e) => setCurrencyBuyAmt(e.target.value)}
                  placeholder="100"
                  className="w-full bg-[#1e2329] border border-zinc-700 p-3 rounded-xl text-white font-mono font-bold text-xl outline-none focus:border-yellow-500/50"
                />
                <div className="flex gap-2 mt-2">
                  {[100, 500, 1000, 5000].map((n) => (
                    <button
                      key={n}
                      onClick={() => setCurrencyBuyAmt(String(n))}
                      className={`flex-1 py-2 rounded-lg text-xs font-bold border transition-all ${
                        currencyBuyAmt === String(n)
                          ? 'bg-yellow-500 text-black border-yellow-500'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:bg-zinc-800'
                      }`}
                    >
                      {n.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>
              {currencyBuyAmt && (
                <div className="bg-zinc-900/60 rounded-xl p-4 border border-zinc-800">
                  <div className="flex justify-between text-sm">
                    <span className="text-zinc-400">Стоимость:</span>
                    <span className="font-mono font-black text-white">
                      ${toUSD(parseFloat(currencyBuyAmt) || 0, currencyBuyModal.current_rate).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs mt-1">
                    <span className="text-zinc-600">Баланс USD:</span>
                    <span
                      className={`font-mono ${
                        player.balance >= toUSD(parseFloat(currencyBuyAmt) || 0, currencyBuyModal.current_rate)
                          ? 'text-green-400'
                          : 'text-red-400'
                      }`}
                    >
                      ${fmtBal(player.balance)}
                    </span>
                  </div>
                </div>
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setCurrencyBuyModal(null)
                    setCurrencyBuyAmt('')
                  }}
                  className="flex-1 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 py-3 rounded-xl font-bold text-sm"
                >
                  Отмена
                </button>
                <button
                  onClick={executeCurrencyBuy}
                  disabled={!currencyBuyAmt}
                  className="flex-1 bg-yellow-500 hover:bg-yellow-400 text-black py-3 rounded-xl font-black text-sm disabled:opacity-40"
                >
                  Купить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== МОДАЛКА ДИВИДЕНДОВ ===== */}
      {showDivModal && (
        <div className="fixed bottom-0 left-0 right-0 z-[400] flex justify-center pb-6 px-4">
          <div className="bg-[#12161c] border border-purple-500/40 rounded-3xl p-6 max-w-md w-full shadow-2xl nexus-fade-up">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-black text-purple-400 uppercase">💰 Настройка дивидендов</h3>
              <button
                onClick={() => setShowDivModal(false)}
                className="text-zinc-500 hover:text-white text-xl"
              >
                ✕
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">
                  Процент: <span className="text-purple-400">{divPct}%</span>
                </label>
                <input
                  type="range"
                  min="1"
                  max="50"
                  value={divPct}
                  onChange={(e) => setDivPct(Number(e.target.value))}
                  className="w-full accent-purple-500"
                />
                <p className="text-[10px] text-zinc-600 mt-1">
                  Каждую минуту: {divPct}% от цены × кол-во акций
                </p>
              </div>
              <div className="flex items-center justify-between p-3 bg-zinc-900/60 rounded-xl border border-zinc-800">
                <span className="text-sm font-bold text-zinc-300">Постоянные (∞)</span>
                <button
                  onClick={() => setDivInfinite((v) => !v)}
                  className={`w-12 h-6 rounded-full transition-all relative ${
                    divInfinite ? 'bg-purple-500' : 'bg-zinc-700'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${
                      divInfinite ? 'right-0.5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>
              {!divInfinite && (
                <div>
                  <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">
                    Раундов: <span className="text-purple-400">{divRounds}</span>
                  </label>
                  <div className="flex gap-2">
                    {[1, 2, 3, 5, 10].map((n) => (
                      <button
                        key={n}
                        onClick={() => setDivRounds(n)}
                        className={`flex-1 py-2 rounded-lg font-bold text-sm transition-all ${
                          divRounds === n ? 'bg-purple-500 text-white' : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="bg-purple-900/20 border border-purple-800/30 rounded-xl p-3 text-[11px] text-purple-300">
                📋 <b>{divPct}%</b>/мин, {divInfinite ? '∞' : divRounds + ' мин'}.{' '}
                <b className="text-red-400">⚠️ Списывается с вашего баланса!</b>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setShowDivModal(false)}
                  className="flex-1 bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm"
                >
                  Отмена
                </button>
                <button
                  onClick={() => {
                    setWithDiv(true)
                    setShowDivModal(false)
                  }}
                  className="flex-1 bg-purple-500 hover:bg-purple-400 text-white py-3 rounded-xl font-bold text-sm transition-all"
                >
                  Подтвердить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== МОДАЛКА ПРОФИЛЯ ===== */}
      {showProfile && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[300]">
          <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up-95">
            <h2 className="text-xl font-black text-white mb-6 uppercase">Профиль</h2>
            <div className="space-y-5">
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-2 block">Аватар</label>
                <div className="grid grid-cols-10 gap-2">
                  {AVATARS.map((av) => (
                    <button
                      key={av}
                      onClick={() => setProfileAvatar(av)}
                      className={`text-2xl h-10 flex items-center justify-center rounded-lg border-2 transition-all hover:scale-110 ${
                        profileAvatar === av
                          ? 'border-yellow-500 bg-yellow-500/10'
                          : 'border-transparent hover:border-zinc-600'
                      }`}
                    >
                      {av}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Статус</label>
                <input
                  value={profileStatus}
                  onChange={(e) => setProfileStatus(e.target.value)}
                  maxLength={40}
                  placeholder="Ваш статус..."
                  className="w-full bg-[#1e2329] border border-zinc-700 p-3 rounded-xl text-white outline-none focus:border-zinc-500"
                />
              </div>
              {bestAsset && (
                <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl p-4">
                  <p className="text-[9px] text-zinc-500 font-bold uppercase mb-1">🏆 Лучший актив</p>
                  <p className="font-black text-white">
                    {bestAsset.stocks?.name} —{' '}
                    <span className="text-green-400">
                      ${((bestAsset.stocks?.price || 0) * bestAsset.quantity).toLocaleString()}
                    </span>
                  </p>
                </div>
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => setShowProfile(false)}
                  className="flex-1 bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm"
                >
                  Отмена
                </button>
                <button
                  onClick={saveProfile}
                  className="flex-1 bg-yellow-500 text-black py-3 rounded-xl font-black text-sm hover:bg-yellow-400 transition-all"
                >
                  Сохранить
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <FloatingChat />
    </main>
  )
}
