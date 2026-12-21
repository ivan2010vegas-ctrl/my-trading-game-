// E-14: РАСПОЗНАВАНИЕ ОБРЫВА СЕТИ В ОТВЕТАХ SUPABASE
//
// Зачем: на мобильном интернете запросы к базе падают на уровне сети
// («Failed to fetch», «Load failed» у Safari на iPhone). Раньше во всех
// местах это уходило в общий разбор ошибки и могло выглядеть как ошибка
// базы/политик. Теперь лобби и карта распознают сетевой сбой явно.

export function isNetworkError(err: any): boolean {
  if (!err) return false
  const msg = String(err.message || err)
  return /failed to fetch|fetch failed|load failed|network ?error|networkrequestfailed|err_internet|err_network|timed? ?out|timeout|offline|econn|abort/i.test(msg)
}
