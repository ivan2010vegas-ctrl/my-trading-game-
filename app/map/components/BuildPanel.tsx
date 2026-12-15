'use client'
import { useState } from 'react'
import { BUILDING_CATEGORIES, INFRA_BUILDING_IDS, RESOURCE_ICONS } from '../constants'

interface Props {
  buildPanel: { col: number; row: number } | null
  dispPlayer: any
  myResources: any
  buildCount: number
  buildTab: string
  buildingsForTab: any[]
  /** Сколько зданий уже стоит на этом гексе (лимит 6) */
  hexBuildingsCount?: number
  onClose: () => void
  onSetBuildCount: (n: number) => void
  onSetBuildTab: (tab: 'military' | 'infrastructure' | 'industry') => void
  onBuild: (bt: any) => void
}

export function BuildPanel({
  buildPanel, dispPlayer, myResources, buildCount, buildTab,
  buildingsForTab, hexBuildingsCount = 0,
  onClose, onSetBuildCount, onSetBuildTab, onBuild
}: Props) {
  const [selectedBuilding, setSelectedBuilding] = useState<any>(null)

  if (!buildPanel) return null

  // Реальное число зданий на гексе (раньше было захардкожено 0)
  const existingBuildingsCount = hexBuildingsCount

  return (
    <div className="fixed inset-0 bg-black/70 nexus-backdrop z-[200] flex justify-end backdrop-blur-sm" onClick={onClose}>
      <div className="w-[480px] bg-gradient-to-b from-[#1a1f2a] to-[#0f1219] border-l border-zinc-700/50 h-full flex flex-col nexus-slide-in" onClick={e => e.stopPropagation()}>
        
        {/* ФИКСИРОВАННАЯ ШАПКА - всегда сверху */}
        <div className="flex-shrink-0 bg-gradient-to-r from-[#1e2430] to-[#14181f] border-b border-zinc-700/50 p-6">
          <div className="flex justify-between items-start mb-4">
            <div>
              <h2 className="text-2xl font-black text-white flex items-center gap-2">
                <span className="text-3xl">🏗️</span> 
                <span className="bg-gradient-to-r from-yellow-400 to-yellow-600 bg-clip-text text-transparent">
                  СТРОИТЕЛЬСТВО
                </span>
              </h2>
              <p className="text-zinc-500 text-xs mt-1 font-mono">
                Гекс ({buildPanel.col},{buildPanel.row}) • Зданий: {existingBuildingsCount}/6
              </p>
            </div>
            <button onClick={onClose} className="text-zinc-400 hover:text-white text-xl transition-all hover:rotate-90 duration-300">✕</button>
          </div>

          {/* Ресурсы */}
          {dispPlayer && (
            <div className="grid grid-cols-4 gap-2 bg-black/30 rounded-2xl p-3 border border-zinc-700/50 mb-4">
              <div className="text-center">
                <div className="text-yellow-400 text-lg font-black">{Math.floor(myResources.bricks)}</div>
                <div className="text-[10px] text-zinc-500 uppercase">🧱</div>
              </div>
              <div className="text-center">
                <div className="text-blue-400 text-lg font-black">{Math.floor(myResources.steel)}</div>
                <div className="text-[10px] text-zinc-500 uppercase">🔩</div>
              </div>
              <div className="text-center">
                <div className="text-green-400 text-lg font-black">{Math.floor(myResources.energy)}</div>
                <div className="text-[10px] text-zinc-500 uppercase">⚡</div>
              </div>
              <div className="text-center">
                <div className="text-emerald-400 text-lg font-black">${dispPlayer.money?.toLocaleString() ?? 0}</div>
                <div className="text-[10px] text-zinc-500 uppercase">💰</div>
              </div>
            </div>
          )}

          {/* Количество */}
          <div className="mb-4">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-zinc-400 font-bold uppercase">Количество:</span>
            </div>
            <div className="flex gap-2">
              {[1, 2, 3, 4].map(n => (
                <button
                  key={n}
                  onClick={() => onSetBuildCount(n)}
                  className={`
                    flex-1 h-10 rounded-xl font-black text-sm border-2 transition-all
                    ${buildCount === n 
                      ? 'bg-yellow-500 text-black border-yellow-400' 
                      : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:border-yellow-500/50'
                    }
                  `}>
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Категории */}
          <div className="grid grid-cols-3 gap-2">
            {(Object.entries(BUILDING_CATEGORIES) as any[]).map(([key, cat]) => (
              <button
                key={key}
                onClick={() => onSetBuildTab(key as 'military' | 'infrastructure' | 'industry')}
                className={`
                  py-2 px-2 rounded-xl text-xs font-black uppercase transition-all
                  ${buildTab === key 
                    ? 'bg-yellow-500 text-black' 
                    : 'bg-zinc-800/80 text-zinc-400 hover:bg-zinc-700'
                  }
                `}>
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* ПРОКРУЧИВАЕМЫЙ СПИСОК - с отступом от шапки */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {buildingsForTab.length === 0 ? (
            <div className="text-center py-10 text-zinc-600">
              <span className="text-4xl block mb-2">🏗️</span>
              <p className="text-sm">Нет доступных зданий</p>
            </div>
          ) : (
            buildingsForTab.map(bt => {
              const totalCost = {
                bricks: bt.costBricks * buildCount,
                steel: bt.costSteel * buildCount,
                energy: bt.costEnergy * buildCount,
                money: bt.costMoney * buildCount
              }
              
              const canAfford = !dispPlayer || (
                (dispPlayer.bricks_reserve ?? 0) >= totalCost.bricks &&
                (dispPlayer.steel_reserve ?? 0) >= totalCost.steel &&
                (dispPlayer.energy_reserve ?? 0) >= totalCost.energy &&
                (dispPlayer.money ?? 0) >= totalCost.money
              )
              
              const isInfra = INFRA_BUILDING_IDS.has(bt.id)

              return (
                <button
                  key={bt.id}
                  onClick={() => canAfford && onBuild(bt)}
                  disabled={!canAfford}
                  className={`
                    w-full p-4 rounded-2xl text-left transition-all border-2
                    ${canAfford 
                      ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 hover:border-yellow-500/70' 
                      : 'bg-zinc-900/30 border-zinc-800 opacity-50 cursor-not-allowed'
                    }
                  `}>
                  
                  <div className="flex items-start gap-3">
                    {/* Иконка */}
                    <div className={`
                      w-12 h-12 rounded-xl flex items-center justify-center text-2xl flex-shrink-0
                      ${isInfra ? 'bg-blue-900/30 border border-blue-700/50' : 'bg-zinc-800/50 border border-zinc-700'}
                    `}>
                      {bt.icon}
                    </div>

                    {/* Информация */}
                    <div className="flex-1 min-w-0">
                      {/* Название и теги */}
                      <div className="flex items-center gap-2 flex-wrap mb-2">
                        <p className="font-black text-sm text-white">{bt.label}</p>
                        {isInfra && (
                          <span className="text-[9px] bg-blue-900 border border-blue-700 text-blue-300 px-2 py-0.5 rounded-full">
                            +50 СТАБ
                          </span>
                        )}
                        {buildCount > 1 && (
                          <span className="text-[9px] bg-yellow-900 border border-yellow-700 text-yellow-300 px-2 py-0.5 rounded-full">
                            ×{buildCount}
                          </span>
                        )}
                      </div>

                      {/* Стоимость */}
                      <div className="flex flex-wrap gap-3 mb-2 text-[11px]">
                        <span className={canAfford ? 'text-emerald-400' : 'text-red-400'}>
                          💰${totalCost.money.toLocaleString()}
                        </span>
                        {totalCost.bricks > 0 && (
                          <span className={canAfford ? 'text-yellow-400' : 'text-red-400'}>
                            🧱{totalCost.bricks}
                          </span>
                        )}
                        {totalCost.steel > 0 && (
                          <span className={canAfford ? 'text-blue-400' : 'text-red-400'}>
                            🔩{totalCost.steel}
                          </span>
                        )}
                        {totalCost.energy > 0 && (
                          <span className={canAfford ? 'text-green-400' : 'text-red-400'}>
                            ⚡{totalCost.energy}
                          </span>
                        )}
                      </div>

                      {/* Производство */}
                      <div className="flex flex-wrap gap-2 text-[10px]">
                        {bt.income_bonus > 0 && (
                          <span className="text-green-400 bg-green-900/20 px-2 py-0.5 rounded-full">
                            +{bt.income_bonus}% доход
                          </span>
                        )}
                        {bt.produces && (
                          <span className="text-blue-400 bg-blue-900/20 px-2 py-0.5 rounded-full">
                            +{bt.produceAmount} {RESOURCE_ICONS[bt.produces] || bt.produces}/мин
                          </span>
                        )}
                        {/* ВАЖНО: малый бизнес требует детали — без них
                            доход падает пропорционально нехватке */}
                        {bt.id === 'small_business' && (
                          <span className="text-amber-400 bg-amber-900/20 px-2 py-0.5 rounded-full">
                            ⚙️ −2 детали/мин
                          </span>
                        )}
                      </div>

                      {bt.id === 'small_business' && (
                        <p className="text-[9px] text-amber-500/80 mt-1">
                          Требует детали с завода. Без них доход падает.
                        </p>
                      )}
                    </div>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
