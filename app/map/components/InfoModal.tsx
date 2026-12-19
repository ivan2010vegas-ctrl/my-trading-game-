'use client'
import { BUILDING_TYPES, RESOURCE_ICONS } from '../constants'

interface Props {
  infoModal: any
  myGP?: any
  buildingTypes?: any[]
  getBs: (col: number, row: number) => any[]
  getR: (col: number, row: number) => any
  onUpgrade?: (building: any) => void
  onClose: () => void
}

export function InfoModal({ infoModal, myGP, buildingTypes, getBs, getR, onUpgrade, onClose }: Props) {
  if (!infoModal) return null
  const types = buildingTypes || BUILDING_TYPES
  const isOwnHex = Boolean(myGP && infoModal.terr && infoModal.terr.owner_id === myGP.id)
  const hexBuildings = getBs(infoModal.col, infoModal.row)

  return (
    <div className="fixed inset-0 bg-black/80 nexus-backdrop flex items-center justify-center z-[200]" onClick={onClose}>
      <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up" onClick={e => e.stopPropagation()}>
        <h2 className="text-xl font-black text-white mb-4">ℹ️ Информация</h2>
        {infoModal.terr ? (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              {infoModal.player && <div className="w-6 h-6 rounded-full" style={{ backgroundColor: infoModal.player.color }} />}
              <div>
                <p className="font-bold text-white">{infoModal.terr.name || `Сота (${infoModal.col}, ${infoModal.row})`}</p>
                <p className="text-sm text-zinc-400">{infoModal.player?.name || 'Нейтральная'}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-zinc-900 rounded-xl p-3">
                <p className="text-[9px] text-zinc-500 uppercase">Стабильность</p>
                <p className={`font-black ${(infoModal.terr.stability || 0) >= 50 ? 'text-green-400' : 'text-yellow-400'}`}>
                  {infoModal.terr.stability}%
                </p>
              </div>
              <div className="bg-zinc-900 rounded-xl p-3">
                <p className="text-[9px] text-zinc-500 uppercase">Доход</p>
                <p className="font-black text-yellow-400">${infoModal.terr.current_income || infoModal.terr.base_income}</p>
              </div>
            </div>
            {(infoModal.terr.stability || 0) >= 50 && (
              <div className="bg-green-900/20 border border-green-700/40 rounded-xl p-3">
                <p className="text-sm font-bold text-green-400">🏘️ Город активен — идёт прирост населения</p>
              </div>
            )}
            {hexBuildings.length > 0 && (
              <div>
                <p className="text-[10px] text-zinc-500 font-bold uppercase mb-2">Здания:</p>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {hexBuildings.map((b, i) => {
                    const bt = types.find(t => t.id === b.building_type)
                    const lvl = b.level || 1
                    const canUpg = isOwnHex && onUpgrade && lvl < 3
                    return (
                      <div key={b.id || i} className="flex items-center justify-between gap-2 text-xs bg-zinc-900 px-3 py-2 rounded-xl border border-zinc-800">
                        <span className="text-zinc-200 font-semibold truncate">
                          {bt?.icon} {bt?.label}{' '}
                          <span className="text-[10px] text-yellow-400 font-bold">Ур.{lvl}</span>
                        </span>
                        {canUpg && bt && (
                          <button
                            type="button"
                            onClick={() => onUpgrade(b)}
                            title={`Улучшить за $${Math.ceil(bt.costMoney / 2)}${bt.costBricks ? ` · 🧱${Math.ceil(bt.costBricks / 2)}` : ''}${bt.costSteel ? ` · 🔩${Math.ceil(bt.costSteel / 2)}` : ''}${bt.costEnergy ? ` · ⚡${Math.ceil(bt.costEnergy / 2)}` : ''}`}
                            className="px-2 py-1 rounded-lg bg-yellow-500/20 hover:bg-yellow-500 hover:text-black border border-yellow-500/40 text-yellow-300 text-[10px] font-black transition-all flex-shrink-0"
                          >
                            ⬆️ Ур.{lvl + 1} (${Math.ceil(bt.costMoney / 2)})
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
            {getR(infoModal.col, infoModal.row) && (
              <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-3">
                <p className="text-sm font-bold text-yellow-400">
                  {RESOURCE_ICONS[getR(infoModal.col, infoModal.row)!.resource_type] || '✨'} Месторождение ресурса
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="text-center py-4">
            <p className="text-4xl mb-2">🏜️</p>
            <p className="text-zinc-500">Незаселённая территория</p>
            {getR(infoModal.col, infoModal.row) && (
              <p className="text-yellow-400 text-sm mt-2 font-bold">
                {RESOURCE_ICONS[getR(infoModal.col, infoModal.row)!.resource_type] || '✨'} Захватите — получите бонус!
              </p>
            )}
          </div>
        )}
        <button onClick={onClose} className="w-full mt-6 bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">
          Закрыть
        </button>
      </div>
    </div>
  )
}
