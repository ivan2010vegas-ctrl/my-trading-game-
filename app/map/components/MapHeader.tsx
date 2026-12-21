'use client'
import Link from 'next/link'

interface Props {
  soundOn: boolean
  onToggleSound: () => void
  onOpenStats: () => void
  onOpenHistory: () => void
  onOpenResources: () => void
  dispPlayer: any
  myResources: any
  timeLeft: number
  /** F-05: сколько секунд осталось до конца раунда (null — раунд не идёт) */
  roundLeft?: number | null
  players: any[]
  myGP: any
  deleteMode: boolean
  onToggleDelete: () => void
  expandMode: boolean
  onCancelExpand: () => void
  tankMoveMode: boolean
  onCancelTankMove: () => void
  tankFireMode: boolean
  onCancelTankFire: () => void
  rocketMode: boolean
  onCancelRocket: () => void
  // E-10: ссылка «⚙ Админ» показывается только при подтверждённых правах
  // (родитель проверяет is_admin() и передаёт сюда результат). По умолчанию — скрыта.
  isAdmin?: boolean
}

export function MapHeader({
  soundOn, onToggleSound, onOpenStats, onOpenHistory, onOpenResources,
  dispPlayer, myResources, timeLeft, roundLeft = null, players, myGP,
  deleteMode, onToggleDelete, expandMode, onCancelExpand,
  tankMoveMode, onCancelTankMove, tankFireMode, onCancelTankFire,
  rocketMode, onCancelRocket,
  isAdmin = false,
}: Props) {
  return (
    <header className="border-b border-zinc-800 bg-[#12161c] px-4 py-2 sticky top-0 z-50">
      <div className="max-w-[1600px] mx-auto flex flex-wrap justify-between items-center gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <h1 className="text-yellow-500 font-black text-xl italic">🗺️ КАРТА</h1>
          <Link href="/market" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-yellow-500 hover:border-yellow-500 transition-all">← Биржа</Link>
          <Link href="/trade" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-amber-700/50 text-amber-500 hover:text-amber-400 hover:border-amber-500 transition-all">🔄 Рынок ресурсов</Link>
          <Link href="/rules" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-sky-400 hover:border-sky-500 transition-all">📖 Правила</Link>
          {isAdmin && (
            <Link href="/admin" className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-red-400 hover:border-red-400 transition-all">⚙ Админ</Link>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Мой аккаунт — всегда виден на карте */}
          {myGP && (
            <div className="flex items-center gap-2 bg-[#1e2329] border border-zinc-700 px-3 py-1.5 rounded-xl">
              <div className="w-4 h-4 rounded-full border border-white/30 shrink-0"
                style={{ backgroundColor: myGP.color || '#808080' }} />
              <div className="leading-none">
                <p className="text-[11px] font-black text-white">{myGP.name}</p>
                <p className="text-[9px] text-zinc-500">
                  {players.filter(p => p.id === myGP.id).length > 0
                    ? `${[...players].sort((a, b) => Number((b as unknown as { money?: number }).money ?? 0) - Number((a as unknown as { money?: number }).money ?? 0)).findIndex(p => p.id === myGP.id) + 1}-е место`
                    : 'игрок'}
                </p>
              </div>
            </div>
          )}
          <button onClick={onToggleSound} className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-yellow-500 transition-all">
            {soundOn ? '🔊' : '🔇'}
          </button>
          <button onClick={onOpenStats} className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-yellow-500 transition-all">
            📊 Рейтинг
          </button>
          <button onClick={onOpenHistory} className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-yellow-500 transition-all">
            📋 История
          </button>

          {dispPlayer && (
            <button onClick={onOpenResources} className="flex items-center gap-1 bg-[#1e2329] border border-zinc-700 px-3 py-1.5 rounded-xl text-sm font-black hover:border-zinc-500 transition-all">
              <span>🧱<span className="text-yellow-300">{Math.floor(myResources.bricks)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>🔩<span className="text-blue-300">{Math.floor(myResources.steel)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>⚡<span className="text-green-300">{Math.floor(myResources.energy)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>💰<span className="text-emerald-400">${dispPlayer.money?.toLocaleString() ?? 0}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>🪖<span className="text-orange-300">{myResources.soldiers.toFixed(1)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>🚀<span className="text-red-300">{myResources.rockets.toFixed(2)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>🔴<span className="text-red-400">{Math.floor((myResources as unknown as { katyushas?: number }).katyushas ?? 0)}</span></span>
              <span className="text-[9px] text-zinc-600 mx-0.5">|</span>
              <span>👶<span className="text-pink-300">{myResources.population.toFixed(1)}</span></span>
              <span className="ml-2 text-xs font-mono bg-zinc-800 px-2 py-0.5 rounded-full text-yellow-400">
                {timeLeft < 0
                  ? '⏳ —'
                  : `⏳ ${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, '0')}`}
              </span>
              {roundLeft !== null && (
                <span
                  className={`text-xs font-mono px-2 py-0.5 rounded-full ${roundLeft <= 60 ? 'bg-red-900/60 text-red-300 animate-pulse' : 'bg-zinc-800 text-zinc-300'}`}
                  title="Сколько осталось до конца раунда. Побеждает тот, у кого больше казна."
                >
                  {/* если время по клиентским константам вышло, а сервер ещё не закрыл партию —
                      показываем «итоги», а не застывшее 0:00 */}
                  {roundLeft === 0
                    ? '🏁 итоги'
                    : `🏁 ${Math.floor(roundLeft / 60)}:${String(roundLeft % 60).padStart(2, '0')}`}
                </span>
              )}
            </button>
          )}


          <button onClick={onToggleDelete}
            className={`text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border transition-all ${deleteMode ? 'bg-red-600 border-red-500 text-white' : 'border-zinc-700 text-zinc-500 hover:border-red-500 hover:text-red-400'}`}>
            {deleteMode ? '🗑 ВКЛ' : '🗑 Удал.'}
          </button>
          {expandMode && (
            <button onClick={onCancelExpand} className="bg-green-700 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-green-500">✕ Выйти</button>
          )}
          {tankMoveMode && (
            <button onClick={onCancelTankMove} className="bg-yellow-600 text-black text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-yellow-400">🛡️ Отмена</button>
          )}
          {tankFireMode && (
            <button onClick={onCancelTankFire} className="bg-red-600 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-red-500">🔥 Отмена стрельбы</button>
          )}
          {rocketMode && (
            <button onClick={onCancelRocket} className="bg-red-700 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-red-500">🚀 Отмена</button>
          )}
        </div>
      </div>
    </header>
  )
}
