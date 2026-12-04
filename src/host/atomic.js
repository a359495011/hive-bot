// 原子写：temp → fsync → rename。任何「写一半崩了」都不能留下半截文件。
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

export function writeFileAtomic(file, data, options = {}) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  const fd = openSync(tmp, 'w', options.mode ?? 0o600)
  try {
    writeSync(fd, data)
    try { fsyncSync(fd) } catch { /* 某些文件系统不支持，尽力而为 */ }
  } finally {
    closeSync(fd)
  }
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* 清理失败就算了 */ }
    throw error
  }
}
