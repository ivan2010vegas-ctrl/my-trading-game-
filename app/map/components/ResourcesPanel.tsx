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
  // Малый бизнес требует 2 детали за тик. Если их не хватает —
  // доход падает, и игрок должен увидеть причину.
  const detailsNeed = businessCount * 2
  const detailsHave = myResources.detailsPerCycle || 0
  const starving = businessCount > 0 && detailsHave < detailsNeed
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
            <div className="text-xs text-zinc-600 mt-1">{r.cnt > 0 ? `• Бонус ${r.cnt * 15}%` : '• Нет бонусов'}</div>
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
              Нужно {detailsNeed} ⚙️/мин, производится {detailsHave.toFixed(1)}.
              Постройте завод деталей или купите их у другого игрока.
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

        <button onClick={onCollect} className="w-full bg-yellow-500 text-black py-4 rounded-xl font-black text-sm hover:bg-yellow-400 transition-all">
          💰 СОБРАТЬ НАЛОГИ {myResources.tax > 0 ? `(+$${Math.floor(myResources.tax)})` : ''}
        </button>
        <p className="text-[10px] text-zinc-600 text-center mt-2">
          Налоги превращаются в деньги. Сырьё остаётся на складе.
        </p>
      </div>
    </div>
  )
}
