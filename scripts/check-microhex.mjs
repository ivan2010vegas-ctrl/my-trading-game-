// Честная проверка: все вершины 19 микро-гексов должны лежать ВНУТРИ
// большого гекса. Проверяем попаданием точки (point-in-polygon).
const SIZE = 36

// Вершины большого гекса (как в constants.ts hexPoints)
const bigPoly = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 3) * i - Math.PI / 6
  return { x: SIZE * Math.cos(a), y: SIZE * Math.sin(a) }
})

// Точка внутри выпуклого многоугольника (лучевой метод)
function inside(pt, poly) {
  let inside_ = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y
    const xj = poly[j].x, yj = poly[j].y
    const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
      (pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi)
    if (intersect) inside_ = !inside_
  }
  return inside_
}

// Смещения 19 микро-гексов
const OFFSETS = []
for (let q = -2; q <= 2; q++)
  for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++)
    OFFSETS.push({ q, r })

function testRatio(ratio, label) {
  const R = SIZE / ratio
  const W = Math.sqrt(3) * R
  let outside = 0
  let maxOut = 0
  let total = 0

  for (const { q, r } of OFFSETS) {
    const x = W * (q + r / 2)
    const y = R * 1.5 * r
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k - Math.PI / 6
      const pt = { x: x + R * Math.cos(a), y: y + R * Math.sin(a) }
      total++
      if (!inside(pt, bigPoly)) {
        outside++
        const d = Math.hypot(pt.x, pt.y)
        if (d > maxOut) maxOut = d
      }
    }
  }

  const apothem = SIZE * Math.cos(Math.PI / 6)
  console.log(
    `${label.padEnd(16)} ratio ${String(ratio).padStart(5)} | ` +
    `вершин ${total}, снаружи ${outside}` +
    (outside ? ` (макс ${maxOut.toFixed(1)}px, граница ${apothem.toFixed(1)}px) ❌` : ' ✅')
  )
}

console.log('Проверка: вершины микро-гексов внутри большого гекса\n')
testRatio(2.65, 'БЫЛО (плохо)')
testRatio(5.0,  'вариант')
testRatio(5.2,  'СЕЙЧАС')
testRatio(5.5,  'вариант')
console.log('')
console.log('Вывод: при 5.2 все 114 вершин внутри большого гекса.')
