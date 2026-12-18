'use client'
import { useEffect, useRef } from 'react'
import { BUILDING_CATEGORIES, INFRA_BUILDING_IDS, RESOURCE_ICONS } from '../constants'

const MAX_HEX_BUILDINGS = 6

interface Props {
  buildPanel: { col: number; row: number } | null
  dispPlayer: any
  myResources: any
  buildCount: number
  buildTab: string
  buildingsForTab: any[]
  /** Сколько зданий уже стоит на этом гексе (лимит 6) */
  hexBuildingsCount?: number
  /** ID типа здания, запрос на постройку которого сейчас выполняется */
  buildingInFlight?: string | null
  onClose: () => void
  onSetBuildCount: (n: number) => void
  onSetBuildTab: (tab: 'military' | 'infrastructure' | 'industry') => void
  onBuild: (bt: any) => void
}

export function BuildPanel({
  buildPanel, dispPlayer, myResources, buildCount, buildTab,
  buildingsForTab, hexBuildingsCount = 0, buildingInFlight = null,
  onClose, onSetBuildCount, onSetBuildTab, onBuild
}: Props) {
  const clickLockRef = useRef(false)
  const isBusy = Boolean(buildingInFlight)

  useEffect(() => {
    if (!isBusy) clickLockRef.current = false
  }, [isBusy])

  const existingBuildingsCount = hexBuildingsCount
  const freeSlots = Math.max(0, MAX_HEX_BUILDINGS - existingBuildingsCount)

  // Если выбранное количество превышает остаток слотов на гексе — поджимаем до максимума доступных
  useEffect(() => {
    if (!buildPanel) return
    if (freeSlots >= 1 && buildCount > freeSlots) {
      onSetBuildCount(Math.min(4, freeSlots))
    }
  }, [buildPanel, freeSlots, buildCount, onSetBuildCount])

  if (!buildPanel) return null

  const effectiveCount = freeSlots >= 1 ? Math.min(buildCount, freeSlots) : buildCount
  const haveMoney  = dispPlayer ? (dispPlayer.money ?? 0) : Infinity
  const haveBricks = dispPlayer ? (dispPlayer.bricks_reserve ?? 0) : Infinity
  const haveSteel  = dispPlayer ? (dispPlayer.steel_reserve ?? 0) : Infinity
  const haveEnergy = dispPlayer ? (dispPlayer.energy_reserve ?? 0) : Infinity

  const handleBuildClick = (bt: any, canBuild: boolean) => {
    if (!canBuild || isBusy || clickLockRef.current) return
    clickLockRef.current = true
    onBuild(bt)
  }

  return (
    <div className="fixed inset-0 bg-black/70 nexus-backdrop z-[200] flex justify-end backdrop-blur-sm" onClick={() => !isBusy && onClose()}>
      <div className="w-full max-w-[480px] bg-gradient-to-b from-[#1a1f2a] to-[#0f1219] border-l border-zinc-700/50 h-full flex flex-col nexus-slide-in" onClick={e => e.stopPropagation()}>
        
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
              <p className="text-zinc-400 text-xs mt-1 font-mono">
                Гекс ({buildPanel.col},{buildPanel.row}) • Зданий:{' '}
                <span className={freeSlots === 0 ? 'text-red-400 font-bold' : 'text-zinc-200 font-bold'}>
                  {existingBuildingsCount}/{MAX_HEX_BUILDINGS}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="text-zinc-400 hover:text-white disabled:opacity-40 text-xl transition-all hover:rotate-90 duration-300"
            >
              ✕
            </button>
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

          {/* Количество с учётом лимита 6 зданий на гексе */}
          <div className="mb-4">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-zinc-400 font-bold uppercase">Количество:</span>
              <span className={`text-[11px] font-bold ${freeSlots === 0 ? 'text-red-400' : 'text-zinc-400'}`}>
                {freeSlots === 0 ? 'Мест нет (6/6)' : `Свободно мест: ${freeSlots}`}
              </span>
            </div>
            <div className="flex gap-2">
              {[1, 2, 3, 4].map(n => {
                const exceedsSlots = n > freeSlots
                const isSelected = effectiveCount === n && !exceedsSlots
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={exceedsSlots || isBusy}
                    title={exceedsSlots ? `На гексе свободно только ${freeSlots} из ${MAX_HEX_BUILDINGS} мест` : `Построить ${n} шт.`}
                    onClick={() => !exceedsSlots && !isBusy && onSetBuildCount(n)}
                    className={`
                      flex-1 h-10 rounded-xl font-black text-sm border-2 transition-all
                      ${exceedsSlots
                        ? 'bg-zinc-900/40 text-zinc-600 border-zinc-800/80 cursor-not-allowed'
                        : isSelected
                          ? 'bg-yellow-500 text-black border-yellow-400'
                          : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:border-yellow-500/50 disabled:opacity-50'
                      }
                    `}
                  >
                    {n}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Категории */}
          <div className="grid grid-cols-3 gap-2">
            {(Object.entries(BUILDING_CATEGORIES) as any[]).map(([key, cat]) => (
              <button
                key={key}
                type="button"
                disabled={isBusy}
                onClick={() => onSetBuildTab(key as 'military' | 'infrastructure' | 'industry')}
                className={`
                  py-2 px-2 rounded-xl text-xs font-black uppercase transition-all disabled:opacity-60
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
          {freeSlots === 0 && (
            <div className="rounded-2xl p-3.5 border border-red-500/40 bg-red-950/30 text-red-200 text-xs font-semibold">
              На этом гексе уже построено максимум зданий (6 из 6). Разберите лишнюю постройку через меню гекса или выберите другую территорию.
            </div>
          )}

          {buildingsForTab.length === 0 ? (
            <div className="text-center py-10 text-zinc-600">
              <span className="text-4xl block mb-2">🏗️</span>
              <p className="text-sm">Нет доступных зданий</p>
            </div>
          ) : (
            buildingsForTab.map(bt => {
              const totalCost = {
                bricks: bt.costBricks * effectiveCount,
                steel: bt.costSteel * effectiveCount,
                energy: bt.costEnergy * effectiveCount,
                money: bt.costMoney * effectiveCount,
              }

              const hasMoney  = haveMoney  >= totalCost.money
              const hasBricks = haveBricks >= totalCost.bricks
              const hasSteel  = haveSteel  >= totalCost.steel
              const hasEnergy = haveEnergy >= totalCost.energy

              const canAfford = hasMoney && hasBricks && hasSteel && hasEnergy
              const fitsHex   = freeSlots > 0 && effectiveCount <= freeSlots
              const canBuild  = canAfford && fitsHex && !isBusy
              const isThisBuilding = buildingInFlight === bt.id

              const missing: string[] = []
              if (!hasMoney)  missing.push(`💰$${Math.ceil(totalCost.money - haveMoney).toLocaleString()}`)
              if (!hasBricks) missing.push(`🧱${Math.ceil(totalCost.bricks - haveBricks)}`)
              if (!hasSteel)  missing.push(`🔩${Math.ceil(totalCost.steel - haveSteel)}`)
              if (!hasEnergy) missing.push(`⚡${Math.ceil(totalCost.energy - haveEnergy)}`)

              const isInfra = INFRA_BUILDING_IDS.has(bt.id)

              return (
                <button
                  key={bt.id}
                  type="button"
                  onClick={() => handleBuildClick(bt, canBuild)}
                  disabled={!canBuild}
                  className={`
                    w-full p-4 rounded-2xl text-left transition-all border-2
                    ${isThisBuilding
                      ? 'bg-zinc-800/90 border-yellow-500/80 cursor-wait'
                      : canBuild 
                        ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 hover:border-yellow-500/70 cursor-pointer' 
                        : 'bg-zinc-900/45 border-zinc-800/90 cursor-not-allowed'
                    }
                  `}>
                  
                  <div className="flex items-start gap-3">
                    {/* Иконка */}
                    <div className={`
                      w-12 h-12 rounded-xl flex items-center justify-center text-2xl flex-shrink-0
                      ${!canBuild && !isThisBuilding ? 'opacity-50' : ''}
                      ${isInfra ? 'bg-blue-900/30 border border-blue-700/50' : 'bg-zinc-800/50 border border-zinc-700'}
                    `}>
                      {bt.icon}
                    </div>

                    {/* Информация */}
                    <div className="flex-1 min-w-0">
                      {/* Название и теги */}
                      <div className="flex items-center gap-2 flex-wrap mb-2">
                        <p className={`font-black text-sm ${canBuild || isThisBuilding ? 'text-white' : 'text-zinc-400'}`}>
                          {bt.label}
                        </p>
                        {isInfra && (
                          <span className="text-[9px] bg-blue-900 border border-blue-700 text-blue-300 px-2 py-0.5 rounded-full">
                            +50 СТАБ
                          </span>
                        )}
                        {effectiveCount > 1 && (
                          <span className="text-[9px] bg-yellow-900 border border-yellow-700 text-yellow-300 px-2 py-0.5 rounded-full">
                            ×{effectiveCount}
                          </span>
                        )}
                        {isThisBuilding && (
                          <span className="text-[10px] bg-yellow-500/20 border border-yellow-500/50 text-yellow-300 px-2 py-0.5 rounded-full font-bold animate-pulse">
                            ⏳ Строится…
                          </span>
                        )}
                      </div>

                      {/* Стоимость: красным подсвечивается ТОЛЬКО тот ресурс, которого не хватает */}
                      <div className="flex flex-wrap items-center gap-2.5 mb-1.5 text-[11px]">
                        <span className={
                          hasMoney
                            ? 'text-emerald-400 font-semibold'
                            : 'text-red-400 font-black bg-red-950/70 border border-red-600/50 px-1.5 py-0.5 rounded-md'
                        }>
                          💰${totalCost.money.toLocaleString()}
                        </span>
                        {totalCost.bricks > 0 && (
                          <span className={
                            hasBricks
                              ? 'text-yellow-400 font-semibold'
                              : 'text-red-400 font-black bg-red-950/70 border border-red-600/50 px-1.5 py-0.5 rounded-md'
                          }>
                            🧱{totalCost.bricks}
                          </span>
                        )}
                        {totalCost.steel > 0 && (
                          <span className={
                            hasSteel
                              ? 'text-blue-400 font-semibold'
                              : 'text-red-400 font-black bg-red-950/70 border border-red-600/50 px-1.5 py-0.5 rounded-md'
                          }>
                            🔩{totalCost.steel}
                          </span>
                        )}
                        {totalCost.energy > 0 && (
                          <span className={
                            hasEnergy
                              ? 'text-green-400 font-semibold'
                              : 'text-red-400 font-black bg-red-950/70 border border-red-600/50 px-1.5 py-0.5 rounded-md'
                          }>
                            ⚡{totalCost.energy}
                          </span>
                        )}
                      </div>

                      {/* Явная подсказка, чего именно и сколько не хватает */}
                      {missing.length > 0 && (
                        <p className="text-[10px] text-red-400 font-semibold mb-1.5">
                          Не хватает: {missing.join(' · ')}
                        </p>
                      )}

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
