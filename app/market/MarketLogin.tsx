'use client'
// Экран входа на биржу.
//
// РАНЬШЕ: показывался список ВСЕХ профилей из базы, и игрок мог
// войти в чужой аккаунт. Это неправильно.
//
// ТЕПЕРЬ: игрок либо входит под своим государством с карты,
// либо придумывает себе имя и пароль — создаётся личный профиль.
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { ensureAuth } from '@/lib/auth'

interface Props {
  /** Профиль создан/выбран — передаём id наверх */
  onEnter: (id: string) => void
}

// Пароли хешируются НА СЕРВЕРЕ (bcrypt, функции market_register_profile /
// market_login_profile). Клиент хеш не знает и не получает: колонка
// profiles.password_hash закрыта от чтения.
const DB_HINT = 'База не обновлена: запустите supabase-b-complete.sql в Supabase (SQL Editor).'

export function MarketLogin({ onEnter }: Props) {
  const [mode, setMode] = useState<'choose' | 'create' | 'login'>('choose')
  const [mapPlayer, setMapPlayer] = useState<any>(null)
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Если игрок пришёл с карты — предлагаем войти под своим государством
  useEffect(() => {
    const id = localStorage.getItem('mapPlayerId')
    if (!id) return
    supabase.from('players').select('id, name').eq('id', id).maybeSingle()
      .then(({ data }) => { if (data) setMapPlayer(data) })
  }, [])

  /** Войти под государством с карты — создаём ему биржевой профиль */
  const enterAsMapPlayer = async () => {
    if (!mapPlayer) return
    setBusy(true); setError('')
    const uid = await ensureAuth()
    if (!uid) { setError('Не удалось войти в аккаунт (включите Anonymous sign-ins в Supabase)'); setBusy(false); return }

    // Профиль (id = id игрока карты) создаёт и привязывает сервер
    const { data: res, error: err } = await supabase.rpc('market_register_map_profile', {
      p_player_id: mapPlayer.id,
    })
    if (err || !(res as any)?.ok) {
      setError(
        err
          ? (/function|schema cache/i.test(err.message) ? DB_HINT : 'Не удалось создать профиль: ' + err.message)
          : 'Не удалось создать профиль'
      )
      setBusy(false)
      return
    }

    localStorage.setItem('selectedPlayerId', mapPlayer.id)
    onEnter(mapPlayer.id)
    setBusy(false)
  }

  /** Создать отдельный биржевой аккаунт с паролем */
  const createAccount = async () => {
    const n = name.trim()
    if (n.length < 2) { setError('Имя минимум 2 символа'); return }
    if (pw.length < 4) { setError('Пароль минимум 4 символа'); return }

    setBusy(true); setError('')
    const uid = await ensureAuth()
    if (!uid) { setError('Не удалось войти в аккаунт (включите Anonymous sign-ins в Supabase)'); setBusy(false); return }

    const { data: res, error: err } = await supabase.rpc('market_register_profile', {
      p_username: n,
      p_password: pw,
    })
    if (err) {
      setError(/function|schema cache/i.test(err.message) ? DB_HINT : 'Ошибка создания: ' + err.message)
      setBusy(false)
      return
    }
    if (!(res as any)?.ok) {
      const r = (res as any)?.reason
      setError(
        r === 'taken'        ? 'Такое имя уже занято' :
        r === 'bad_username' ? 'Имя: от 2 до 24 символов' :
        r === 'bad_password' ? 'Пароль: от 4 до 72 символов' :
        'Не удалось создать аккаунт'
      )
      setBusy(false)
      return
    }
    const profileId = String((res as any).profile_id)
    localStorage.setItem('selectedPlayerId', profileId)
    onEnter(profileId)
    setBusy(false)
  }

  /** Войти в существующий биржевой аккаунт по имени и паролю */
  const loginAccount = async () => {
    const n = name.trim()
    if (!n || !pw) { setError('Введите имя и пароль'); return }
    setBusy(true); setError('')

    const uid = await ensureAuth()
    if (!uid) { setError('Не удалось войти в аккаунт'); setBusy(false); return }

    const { data: loginRes, error: loginErr } = await supabase.rpc('market_login_profile', {
      p_username: n,
      p_password: pw,
    })
    if (loginErr) {
      setError(
        /function|schema cache/i.test(loginErr.message)
          ? DB_HINT
          : 'Ошибка входа: ' + loginErr.message
      )
      setBusy(false)
      return
    }
    if (!(loginRes as any)?.ok) {
      const r = (loginRes as any)?.reason
      setError(
        r === 'not_found'   ? 'Аккаунт не найден' :
        r === 'no_password' ? 'Для этого аккаунта пароль не установлен.' :
        r === 'locked'      ? `Слишком много попыток. Повторите через ${(loginRes as any)?.retry_in ?? 60} с.` :
        'Неверный пароль'
      )
      setBusy(false)
      return
    }
    const profileId = String((loginRes as any).profile_id)
    localStorage.setItem('selectedPlayerId', profileId)
    onEnter(profileId)
    setBusy(false)
  }

  return (
    <main className="min-h-screen bg-[#0b0e11] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-[#12161c] border border-zinc-800 p-8 rounded-[40px] shadow-2xl">
        <h1 className="text-yellow-500 font-black text-3xl italic mb-1 text-center">
          NEXUS<span className="text-white">TRADE</span>
        </h1>
        <p className="text-zinc-500 text-[11px] uppercase font-bold tracking-widest mb-7 text-center">
          {mode === 'create' ? 'Новый аккаунт' : mode === 'login' ? 'Вход' : 'Биржа'}
        </p>

        {/* Главный экран — выбор способа входа */}
        {mode === 'choose' && (
          <div className="space-y-3">
            {mapPlayer && (
              <button onClick={enterAsMapPlayer} disabled={busy}
                className="w-full bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-black p-4 rounded-2xl font-black transition-all text-left">
                <div className="flex items-center gap-3">
                  <span className="text-2xl">🏛️</span>
                  <div>
                    <p>Войти как {mapPlayer.name}</p>
                    <p className="text-[11px] font-normal opacity-70">Ваше государство с карты</p>
                  </div>
                </div>
              </button>
            )}
            <button onClick={() => { setMode('create'); setError('') }}
              className="w-full bg-[#1e2329] hover:bg-zinc-800 border border-zinc-700 p-4 rounded-2xl font-bold text-white transition-all text-left">
              <div className="flex items-center gap-3">
                <span className="text-2xl">➕</span>
                <div>
                  <p>Создать аккаунт</p>
                  <p className="text-[11px] font-normal text-zinc-500">Имя и пароль</p>
                </div>
              </div>
            </button>
            <button onClick={() => { setMode('login'); setError('') }}
              className="w-full bg-[#1e2329] hover:bg-zinc-800 border border-zinc-700 p-4 rounded-2xl font-bold text-white transition-all text-left">
              <div className="flex items-center gap-3">
                <span className="text-2xl">🔑</span>
                <div>
                  <p>У меня есть аккаунт</p>
                  <p className="text-[11px] font-normal text-zinc-500">Войти по паролю</p>
                </div>
              </div>
            </button>
          </div>
        )}

        {/* Создание / вход */}
        {(mode === 'create' || mode === 'login') && (
          <div className="space-y-4">
            <div>
              <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Имя</label>
              <input value={name} onChange={e => setName(e.target.value)}
                placeholder="Например: Трейдер"
                className="w-full bg-black/30 border border-zinc-700 p-3 rounded-xl text-white outline-none focus:border-yellow-500/50"/>
            </div>
            <div>
              <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Пароль</label>
              <input type="password" value={pw} onChange={e => setPw(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && (mode === 'create' ? createAccount() : loginAccount())}
                placeholder="••••"
                className="w-full bg-black/30 border border-zinc-700 p-3 rounded-xl text-white outline-none focus:border-yellow-500/50"/>
            </div>
            {error && <div className="bg-red-900/30 border border-red-800/50 p-3 rounded-xl text-red-400 text-sm">⚠ {error}</div>}
            <button onClick={mode === 'create' ? createAccount : loginAccount} disabled={busy}
              className="w-full bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-black py-3 rounded-xl font-black transition-all">
              {busy ? '⏳...' : mode === 'create' ? 'Создать аккаунт' : 'Войти'}
            </button>
            <button onClick={() => { setMode('choose'); setError('') }}
              className="w-full text-zinc-500 hover:text-white text-xs font-bold py-1 transition-colors">
              ← Назад
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
