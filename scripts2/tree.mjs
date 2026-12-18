import fs from 'fs'
import path from 'path'

const EXCLUDE = new Set(['node_modules', '.next', '.git', '.vercel', 'dist', 'build', 'target'])

function walk(dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => !EXCLUDE.has(e.name))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  entries.forEach((entry, i) => {
    const isLast = i === entries.length - 1
    const connector = isLast ? '└── ' : '├── '
    console.log(prefix + connector + entry.name)
    if (entry.isDirectory()) {
      const newPrefix = prefix + (isLast ? '    ' : '│   ')
      walk(path.join(dir, entry.name), newPrefix)
    }
  })
}

console.log('.')
walk('.')