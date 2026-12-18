'use client'

interface Props {
  myResources: any
  bonusSources: any
  dispPlayer: any
  /** Сколько предприятий у игрока — они потребляют детали */
  businessCount?: number
  onClose: () => void
  onCollect: () => void
}

export function ResourcesPanel({ myResources, bonusSources, dispPlayer, businessCount = 0, onClose, onCollect }: Props) {
  // Малый бизнес требует 2 детали за тик. Хватает ли — решает СКЛАД + производство
  // (раньше сравнивалось только производство, и предупреждение горело даже при полном складе).
  // Все числа считает map/page.tsx по формулам серверного тика.
  const detailsNeed = myResources.detailsNeed ?? businessCount * 2
  const detailsMade = myResources.detailsPerCycle || 0
  const detailsStock = myResources.details || 0
  const supply = Math.round((myResources.supplyRatio ?? 1) * 100)
  const starving = detailsNeed > 0 && (detailsStock + detailsMade) < detailsNeed
  const canCollect = Math.floor(myResources.tax || 0) > 0
  const DEPOSIT: Record<string, number> = { 'Бетон': 60, 'Сталь': 30, 'Энергия': 45 }
  return (
    <div className="fixed inset-0 bg-black/50 nexus-backdrop z-[200] flex justify-end" onClick={onClose}>
      <div className="w-96 bg-[#12161c] border-l border-zinc-800 h-full overflow-y-auto p-6 nexus-slide-in" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-xl font-black text-yellow-500">📦 МОИ РЕСУРСЫ</h2>
          <button onClick={onClose} className="text-zinc-500 hover:text-white text-xl">✕</button>
        </div>

        <h3 className="text-[10px] text-zinc-500 font-black uppercase mb-3">🌍 ДОБЫЧА</h3>
        {[
          { icon: '🧱', label: 'Бетон',   val: myResources.bricks,  per: myResources.bricksPerCycle,  color: 'text-yellow-400', cnt: bonusSources.brickTerritories },
          { icon: '🔩', label: 'Сталь',   val: myResources.steel,   per: myResources.steelPerCycle,   color: 'text-blue-400',   cnt: bonusSources.steelTerritories },
          { icon: '⚡', label: 'Энергия', val: myResources.energy,  per: myResources.energyPerCycle,  color: 'text-yellow-300', cnt: bonusSources.energyTerritories },
        ].map(r => (
          <div key={r.label} className="bg-[#1e2329] rounded-xl p-4 mb-3">
            <div className="flex justify-between items-center mb-1">
              <span className="text-lg">{r.icon} {r.label}</span>
              <span className={`font-black ${r.color}`}>{Math.floor(r.val)}</span>
            </div>
            <div className="text-sm text-zinc-400">+{Math.floor(r.per)}/мин</div>
            <div className="text-xs text-zinc-600 mt-1">
              {r.cnt > 0 ? `• Месторождения: ${r.cnt} (+${r.cnt * (DEPOSIT[r.label] || 0)}/мин)` : '• Нет месторождений'}
            </div>
          </div>
        ))}

        <h3 className="text-[10px] text-zinc-500 font-black uppercase mb-3 mt-4">🏭 ПРОИЗВОДСТВО</h3>

        {/* Предупреждение: предприятиям не хватает деталей */}
        {starving && (
          <div className="bg-amber-900/20 border border-amber-700/40 rounded-xl p-3 mb-3">
            <p className="text-[11px] text-amber-300 font-bold">
              ⚠️ Предприятиям не хватает деталей
            </p>
            <p className="text-[10px] text-amber-400/80 mt-1">
              Нужно {detailsNeed} ⚙️/мин, на складе {detailsStock.toFixed(1)}, производится {detailsMade.toFixed(1)}.
              Доход предприятий сейчас: {supply}%.
              Постройте завод деталей (+3 ⚙️/мин) или купите детали у другого игрока.
            </p>
          </div>
        )}

        {[
          { icon: '💣',  label: 'Бомбы',  val: myResources.bombs,   per: myResources.bombsPerCycle,   color: 'text-red-400'  },
          { icon: '⚙️', label: 'Детали', val: myResources.details, per: myResources.detailsPerCycle, color: 'text-gray-300' },
          { icon: '💰',  label: 'Налоги', val: myResources.tax,     per: myResources.taxPerCycle,     color: 'text-green-400'},
        ].map(r => (
          <div key={r.label} className="bg-[#1e2329] rounded-xl p-4 mb-3">
            <div className="flex justify-between items-center">
              <span className="text-lg">{r.icon} {r.label}</span>
              <span className={`font-black ${r.color}`}>{typeof r.val === 'number' ? r.val.toFixed(2) : r.val}</span>
            </div>
            <div className="text-sm text-zinc-400">+{r.per.toFixed(2)}/мин</div>
          </div>
        ))}

        <h3 className="text-[10px] text-zinc-500 font-black uppercase mb-3 mt-4">⚔️ АРМИЯ</h3>
        {[
          { icon: '🪖',  label: 'Солдаты',    val: myResources.soldiers, per: myResources.soldiersPerCycle, color: 'text-orange-400' },
          { icon: '🚀',  label: 'Ракеты',     val: myResources.rockets,  per: myResources.rocketsPerCycle,  color: 'text-red-400'   },
          { icon: '🛡️', label: 'Танки(рез.)', val: myResources.tanks,    per: myResources.tanksPerCycle,    color: 'text-cyan-400'  },
        ].map(r => (
          <div key={r.label} className="bg-[#1e2329] rounded-xl p-4 mb-3 border border-zinc-700/50">
            <div className="flex justify-between items-center">
              <span className="text-lg">{r.icon} {r.label}</span>
              <span className={`font-black ${r.color}`}>{r.val.toFixed(2)}</span>
            </div>
            <div className="text-sm text-zinc-400">+{r.per.toFixed(4)}/мин</div>
          </div>
        ))}

        <div className="bg-[#1e2329] rounded-xl p-4 mb-3 border border-pink-900/30">
          <div className="flex justify-between items-center">
            <span className="text-lg">👶 Население</span>
            <span className="font-black text-pink-400">{myResources.population.toFixed(2)}</span>
          </div>
          <div className="text-sm text-zinc-400">+{myResources.popPerCycle.toFixed(4)}/мин</div>
          <div className="text-xs text-zinc-600 mt-1">• +0.05 за каждый гекс со стаб.≥50</div>
        </div>

        {myResources.upkeepPerCycle > 0 && (
          <div className="bg-red-900/10 border border-red-900/30 rounded-xl p-3 mb-3 text-xs text-red-300">
            🪖 Содержание армии: −${myResources.upkeepPerCycle.toFixed(1)}/мин из казны.
            Если денег не хватит, армия начнёт разбегаться.
          </div>
        )}

        <button onClick={onCollect} disabled={!canCollect}
          className="w-full bg-yellow-500 text-black py-4 rounded-xl font-black text-sm hover:bg-yellow-400 transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-yellow-500">
          💰 СОБРАТЬ НАЛОГИ {canCollect ? `(+$${Math.floor(myResources.tax)})` : '(пока нет)'}
        </button>
        <p className="text-[10px] text-zinc-600 text-center mt-2">
          Налоги превращаются в деньги. Сырьё остаётся на складе.
        </p>
      </div>
    </div>
  )
}
