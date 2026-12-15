'use client'

interface Props {
  capturePanel: any
  onCapture: () => void
  onClose: () => void
}

export function CapturePanel({ capturePanel, onCapture, onClose }: Props) {
  if (!capturePanel) return null
  return (
    <div className="fixed inset-0 bg-black/50 z-[200] flex justify-end" onClick={onClose}>
      <div className="w-96 bg-[#12161c] border-l border-zinc-800 h-full p-6 animate-in slide-in-from-right" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-xl font-black text-red-400">⚔️ Захват территории</h2>
          <button onClick={onClose} className="text-zinc-500 hover:text-white text-xl">✕</button>
        </div>
        <div className="flex items-center gap-3 mb-6">
          {capturePanel.player && <div className="w-10 h-10 rounded-full border-2 border-white/20 flex-shrink-0" style={{ backgroundColor: capturePanel.player.color }} />}
          <div>
            <p className="font-black text-white">{capturePanel.player?.name}</p>
            <p className="text-xs text-zinc-500">Сота ({capturePanel.col},{capturePanel.row})</p>
          </div>
        </div>
        <div className="bg-zinc-900 rounded-xl p-4 mb-4 space-y-2 text-sm">
          <p className="text-zinc-300 font-bold">Стоимость захвата:</p>
          <div className="flex items-center gap-2"><span className="text-emerald-400 font-black">💰 800$</span><span className="text-zinc-500">денег</span></div>
          <div className="flex items-center gap-2"><span className="text-orange-400 font-black">🪖 3</span><span className="text-zinc-500">солдат</span></div>
        </div>
        <div className="bg-yellow-900/20 border border-yellow-700/40 rounded-xl p-4 mb-6 text-xs text-yellow-300">
          <p className="font-bold mb-1">⚠️ Внимание:</p>
          <p>• Сначала нужно основать поселение</p>
          <p>• Захват только в радиусе 2 от своих земель</p>
          <p>• Требуется минимум 3 солдата</p>
          <p>• Укрепления блокируют захват</p>
          <p>• Нужны танки для прорыва</p>
          <p>• Захваченные здания переходят вам</p>
        </div>
        <button onClick={onCapture} className="w-full bg-red-600 hover:bg-red-500 text-white py-4 rounded-xl font-black text-sm mb-3 transition-all">
          ⚔️ ЗАХВАТИТЬ!
        </button>
        <button onClick={onClose} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
      </div>
    </div>
  )
}
