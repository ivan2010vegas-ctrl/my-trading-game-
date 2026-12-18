'use client'
// РЫНОК РЕСУРСОВ — торговля между игроками
//
// Здесь игроки продают и покупают ресурсы друг у друга.
// Деньги ПЕРЕМЕЩАЮТСЯ между игроками, а не создаются.
// Комиссия 2% сгорает.
//
// Это связующее звено экономики: предприниматель покупает детали
// у промышленника, военный — сталь для танков.
import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { ensureAuth } from '@/lib/auth'

const RESOURCES = [
  { id: 'bricks',  name: 'Бетон',   emoji: '🧱', hint: 'для постройки' },
  { id: 'steel',   name: 'Сталь',   emoji: '🔩', hint: 'для техники' },
  { id: 'energy',  name: 'Энергия', emoji: '⚡', hint: 'для заводов' },
  { id: 'details', name: 'Детали',  emoji: '⚙️', hint: 'для предприятий и оружия' },
  { id: 'bombs',   name: 'Бомбы',   emoji: '💣', hint: 'для ракет' },
]
const R = Object.fromEntries(RESOURCES.map(r => [r.id, r]))

interface Lot {
  id: string
  seller_id: string
  resource: string
  quantity: number
  price_per_unit: number
  created_at: string
}

export default function TradePage() {
  const [lots, setLots] = useState<Lot[]>([])
  const [myId, setMyId] = useState<string | null>(null)
  const [myRes, setMyRes] = useState<Record<string, number>>({})
  const [myMoney, setMyMoney] = useState(0)
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  // Количество ресурсов, которое покупатель хочет взять из каждого лота.
  const [buyAmounts, setBuyAmounts] = useState<Record<string, string>>({})

  // форма создания лота
  const [selRes, setSelRes] = useState('details')
  const [qty, setQty] = useState('')
  const [price, setPrice] = useState('')

  const load = useCallback(async () => {
const uid = await ensureAuth()

if (!uid) {
  setLoading(false)
  setMsg('⚠ Не удалось авторизоваться. Обновите страницу.')
  return
}

    const [{ data: me }, { data: lotRows }] = await Promise.all([
      supabase.rpc('current_player_id'),
      supabase.from('trade_lots').select('*').eq('status', 'open').order('created_at', { ascending: false }),
    ])

    const pid = me as unknown as string | null
    setMyId(pid)

    if (pid) {
      const { data: p } = await supabase.from('players')
        .select('money, bricks_reserve, steel_reserve, energy_reserve, details_reserve, bombs_reserve')
        .eq('id', pid).maybeSingle()
      if (p) {
        setMyMoney(Number(p.money) || 0)
        setMyRes({
          bricks: Number(p.bricks_reserve) || 0,
          steel: Number(p.steel_reserve) || 0,
          energy: Number(p.energy_reserve) || 0,
          details: Number(p.details_reserve) || 0,
          bombs: Number(p.bombs_reserve) || 0,
        })
      }
    }

    setLots(lotRows || [])
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    const ch = supabase.channel('trade-lots')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trade_lots' }, load)
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [load])

  // Имена продавцов — отдельным запросом (join не работает)
  useEffect(() => {
    const ids = [...new Set(lots.map(l => l.seller_id))]
    if (!ids.length) return
    supabase.from('players').select('id, name').in('id', ids).then(({ data }) => {
      const m: Record<string, string> = {}
      ;(data || []).forEach((p: any) => { m[p.id] = p.name })
      setNames(m)
    })
  }, [lots])

  const createLot = async () => {
    const q = parseFloat(qty), pr = parseFloat(price)
    if (!q || q <= 0) { setMsg('⚠ Введите количество'); return }
    if (!pr || pr <= 0) { setMsg('⚠ Введите цену'); return }
    if ((myRes[selRes] || 0) < q) { setMsg('⚠ Недостаточно ресурса'); return }

    setBusy(true); setMsg('')
    const { error } = await supabase.rpc('create_lot', {
      p_resource: selRes, p_quantity: q, p_price: pr,
    })
    setBusy(false)
    if (error) { setMsg('⚠ ' + error.message); return }
    setQty(''); setPrice('')
    setMsg('✅ Лот выставлен')
    load()
  }


const buyLot = async (lot: Lot, amount?: number) => {
  const available = Number(lot.quantity)
  const unitPrice = Number(lot.price_per_unit)
  const q = amount === undefined ? available : amount

  // Проверка количества и цены.
  if (!Number.isFinite(available) || available <= 0) {
    setMsg('⚠ Некорректное количество в лоте')
    return
  }

  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    setMsg('⚠ Некорректная цена лота')
    return
  }

  if (!Number.isFinite(q) || q <= 0) {
    setMsg('⚠ Введите количество больше нуля')
    return
  }

  // Поддерживаем до трёх знаков после запятой.
  if (Math.abs(q - Math.round(q * 1000) / 1000) > 1e-9) {
    setMsg('⚠ Максимум 3 знака после запятой')
    return
  }

  if (q > available + 1e-9) {
    setMsg(`⚠ В лоте доступно только ${available}`)
    return
  }

  const total = Math.round(q * unitPrice * 100) / 100

  if (myMoney + 1e-9 < total) {
    setMsg(`⚠ Нужно $${total.toFixed(2)}, у вас $${myMoney.toFixed(2)}`)
    return
  }

  setBusy(true)
  setMsg('')

  const { error } = await supabase.rpc('buy_lot', {
    p_lot_id: lot.id,
    p_quantity: q,
  })

  setBusy(false)

  if (error) {
    console.error('[TRADE] buy_lot:', error)
    setMsg('⚠ Ошибка покупки: ' + error.message)
    return
  }

  setBuyAmounts(prev => ({
    ...prev,
    [lot.id]: '',
  }))

  setMsg(
    `✅ Куплено ${q} ${R[lot.resource]?.name || 'ресурса'} за $${total.toFixed(2)}`
  )

  await load()
}


  const cancelLot = async (lot: Lot) => {
    setBusy(true); setMsg('')
    const { error } = await supabase.rpc('cancel_lot', { p_lot_id: lot.id })
    setBusy(false)
    if (error) { setMsg('⚠ ' + error.message); return }
    setMsg('✅ Лот снят, ресурс возвращён')
    load()
  }

  const myLots = lots.filter(l => l.seller_id === myId)
  const otherLots = lots.filter(l => l.seller_id !== myId)

  return (
    <main className="min-h-screen bg-[#0b0e11] text-[#eaecef]">
      <header className="border-b border-zinc-800 bg-[#12161c] px-4 py-3 sticky top-0 z-50">
        <div className="max-w-[1100px] mx-auto flex justify-between items-center flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <Link href="/market" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-white hover:border-zinc-500 transition-all">← Биржа</Link>
            <Link href="/map" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-white hover:border-zinc-500 transition-all">🗺️ Карта</Link>
            <h1 className="text-amber-400 font-black text-xl italic">🔄 РЫНОК РЕСУРСОВ</h1>
          </div>
          <div className="bg-[#1e2329] border border-zinc-700 px-3 py-2 rounded-xl">
            <span className="text-[9px] text-zinc-500 uppercase font-bold mr-2">Баланс</span>
            <span className="text-sm font-mono font-black text-green-400">${Math.round(myMoney).toLocaleString('ru')}</span>
          </div>
        </div>
      </header>

      <div className="max-w-[1100px] mx-auto p-4 md:p-6">
        {msg && (
          <div className={`mb-4 p-3 rounded-xl text-sm font-bold ${msg.startsWith('✅') ? 'bg-green-900/20 text-green-400 border border-green-800/40' : 'bg-red-900/20 text-red-400 border border-red-800/40'}`}>
            {msg}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* ── ЛЕВАЯ: мои ресурсы и создание лота ── */}
          <div className="space-y-5">
            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-5">
              <h2 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-3">Мои ресурсы</h2>
              <div className="space-y-2">
                {RESOURCES.map(r => (
                  <div key={r.id} className="flex justify-between items-center text-sm">
                    <span className="text-zinc-400">{r.emoji} {r.name}</span>
                    <span className="font-mono font-bold text-white">{Math.floor(myRes[r.id] || 0).toLocaleString('ru')}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-5">
              <h2 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-4">Выставить на продажу</h2>

              <label className="text-[10px] text-zinc-500 font-bold uppercase block mb-1">Ресурс</label>
              <select value={selRes} onChange={e => setSelRes(e.target.value)}
                className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl p-2.5 text-white mb-3 outline-none focus:border-amber-500/50">
                {RESOURCES.map(r => (
                  <option key={r.id} value={r.id}>{r.emoji} {r.name} — у вас {Math.floor(myRes[r.id] || 0)}</option>
                ))}
              </select>

              <label className="text-[10px] text-zinc-500 font-bold uppercase block mb-1">Количество</label>
              <input type="number" value={qty} onChange={e => setQty(e.target.value)} min="1" placeholder="0"
                className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl p-2.5 text-white mb-3 outline-none focus:border-amber-500/50" />

              <label className="text-[10px] text-zinc-500 font-bold uppercase block mb-1">Цена за единицу ($)</label>
              <input type="number" value={price} onChange={e => setPrice(e.target.value)} min="0.01" step="0.01" placeholder="0.00"
                className="w-full bg-[#1e2329] border border-zinc-700 rounded-xl p-2.5 text-white mb-1 outline-none focus:border-amber-500/50" />

              {qty && price && parseFloat(qty) > 0 && parseFloat(price) > 0 && (
                <p className="text-[11px] text-zinc-500 mb-3">
                  Итого: <span className="text-amber-400 font-bold">${(parseFloat(qty) * parseFloat(price)).toFixed(2)}</span>
                  <span className="text-zinc-600"> (вы получите ${(parseFloat(qty) * parseFloat(price) * 0.98).toFixed(2)} после комиссии 2%)</span>
                </p>
              )}

              <button onClick={createLot} disabled={busy || !qty || !price}
                className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-black py-3 rounded-xl font-black transition-all">
                {busy ? '⏳...' : '📤 Выставить лот'}
              </button>
              <p className="text-[10px] text-zinc-600 mt-2">
                Ресурс спишется сразу. Снять лот можно в любой момент.
              </p>
            </div>
          </div>

          {/* ── ПРАВАЯ: лоты ── */}
          <div className="lg:col-span-2 space-y-5">
            {/* Мои лоты */}
            {myLots.length > 0 && (
              <div className="bg-[#12161c] border border-amber-800/30 rounded-2xl p-5">
                <h2 className="text-[10px] font-black text-amber-500 uppercase tracking-widest mb-3">Мои лоты ({myLots.length})</h2>
                <div className="space-y-2">
                  {myLots.map(l => (
                    <div key={l.id} className="flex justify-between items-center bg-[#1e2329] rounded-xl p-3">
                      <div>
                        <span className="font-bold text-white">{R[l.resource]?.emoji} {l.quantity} {R[l.resource]?.name}</span>
                        <span className="text-zinc-500 text-xs ml-2">по ${l.price_per_unit}/ед</span>
                      </div>
                      <button onClick={() => cancelLot(l)} disabled={busy}
                        className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-400 hover:text-red-400 hover:border-red-500 transition-all">
                        Снять
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Лоты других игроков */}
            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-5">
              <h2 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-3">
                Лоты других игроков ({otherLots.length})
              </h2>

              {loading ? (
                <div className="space-y-2">
                  {[1,2,3].map(i => <div key={i} className="h-14 bg-[#1e2329] rounded-xl animate-pulse" />)}
                </div>
              ) : otherLots.length === 0 ? (
                <div className="text-center py-12 text-zinc-600">
                  <p className="text-4xl mb-3">📭</p>
                  <p className="text-sm">Пока никто ничего не продаёт</p>
                  <p className="text-[11px] mt-2 max-w-sm mx-auto">
                    Вы можете стать первым — выставьте ресурс, который производите.
                    Другим игрокам он может понадобиться.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {otherLots.map(l => {
const available = Number(l.quantity) || 0
const unitPrice = Number(l.price_per_unit) || 0

const total = available * unitPrice

const inputAmount = buyAmounts[l.id] ?? ''
const requested = Number(inputAmount)

const validAmount =
  inputAmount.trim() !== '' &&
  Number.isFinite(requested) &&
  requested > 0 &&
  requested <= available + 1e-9

const requestedTotal = validAmount
  ? Math.round(requested * unitPrice * 100) / 100
  : 0

const canBuyPartial =
  validAmount &&
  requestedTotal > 0 &&
  myMoney >= requestedTotal

const canBuyAll = myMoney >= total
                    return (
                      <div key={l.id} className="flex justify-between items-center bg-[#1e2329] rounded-xl p-3 flex-wrap gap-2">
                        <div className="flex-1 min-w-[180px]">
                          <div className="flex items-center gap-2">
                            <span className="text-lg">{R[l.resource]?.emoji}</span>
                            <span className="font-bold text-white">{l.quantity.toLocaleString('ru')} {R[l.resource]?.name}</span>
                          </div>
                          <p className="text-[11px] text-zinc-500">
                            Продаёт: <span className="text-zinc-400">{names[l.seller_id] || 'игрок'}</span>
                            <span className="mx-1">•</span>
                            <span className="text-amber-400 font-bold">${l.price_per_unit}/ед</span>
                          </p>
                        </div>

<div className="w-full md:w-64 space-y-2">

  <div className="flex items-center gap-2">
    <input
      type="number"
      min="0.001"
      max={available}
      step="0.001"
      value={inputAmount}
      onChange={e =>
        setBuyAmounts(prev => ({
          ...prev,
          [l.id]: e.target.value,
        }))
      }
      placeholder={`Количество (макс. ${available})`}
      className="w-full min-w-0 bg-black/30 border border-zinc-700 rounded-lg px-3 py-2 text-white font-mono text-sm outline-none focus:border-green-500"
    />

    <button
      type="button"
      onClick={() =>
        setBuyAmounts(prev => ({
          ...prev,
          [l.id]: String(available),
        }))
      }
      className="px-3 py-2 bg-zinc-700 hover:bg-zinc-600 rounded-lg text-xs font-black text-white"
    >
      MAX
    </button>
  </div>

  <p className="text-xs text-zinc-500 text-right">
    {validAmount
      ? `К оплате: $${requestedTotal.toFixed(2)}`
      : `Весь лот: $${total.toFixed(2)}`}
  </p>

  <div className="flex gap-2">
    <button
      onClick={() => buyLot(l, requested)}
      disabled={busy || !canBuyPartial}
      className="flex-1 bg-green-500 hover:bg-green-400 disabled:opacity-30 text-black text-[10px] font-black uppercase px-3 py-2 rounded-lg transition-all"
    >
      Купить часть
    </button>

    <button
      onClick={() => buyLot(l)}
      disabled={busy || !canBuyAll}
      className="flex-1 bg-zinc-700 hover:bg-yellow-500 hover:text-black disabled:opacity-30 text-white text-[10px] font-black uppercase px-3 py-2 rounded-lg transition-all"
    >
      Купить всё
    </button>
  </div>
</div>

                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="bg-[#12161c] border border-zinc-800 rounded-2xl p-5">
              <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-2">Зачем это нужно</h3>
              <ul className="text-[11px] text-zinc-500 space-y-1.5">
                <li>• <span className="text-zinc-400">Детали</span> нужны для малого бизнеса и оружия — их делает только завод</li>
                <li>• <span className="text-zinc-400">Сталь</span> нужна для танков и ракет</li>
                <li>• <span className="text-zinc-400">Бетон</span> нужен для строительства — но его легко произвести самому</li>
                <li>• Комиссия рынка — <span className="text-amber-400">2%</span>, сгорает (уходит из игры)</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
