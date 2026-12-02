// 把 append-only 的多帧 .jsonl.zstd 解成纯文本 JSONL
// 用法: node _sim/unpack-session.cjs <src.zstd> <dst.log>
const fs = require('node:fs')
const z = require('node:zlib')

const ZSTD_MAGIC = 0xFD2FB528

function scanFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`invalid frame magic at ${offset}`)
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset); offset += 1

    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes

    let last = false
    while (!last) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const header = buffer.readUInt8(offset) | (buffer.readUInt8(offset + 1) << 8) | (buffer.readUInt8(offset + 2) << 16)
      offset += 3
      last = (header & 1) === 1
      const blockType = (header >>> 1) & 0x03
      const blockSize = header >>> 3
      if (blockType === 1) { if (buffer.length - offset < 1) return { frames, tornStart: start }; offset += 1 }
      else { if (buffer.length - offset < blockSize) return { frames, tornStart: start }; offset += blockSize }
    }
    if (checksum) { if (buffer.length - offset < 4) return { frames, tornStart: start }; offset += 4 }
    frames.push({ start, end: offset })
  }
  return { frames }
}

const [src, dst] = process.argv.slice(2)
const buffer = fs.readFileSync(src)
const { frames, tornStart } = scanFrames(buffer)
const parts = []
let failed = 0
for (const { start, end } of frames) {
  try { parts.push(z.zstdDecompressSync(buffer.subarray(start, end))) }
  catch (error) { failed += 1; console.error(`frame@${start} failed: ${error.message}`) }
}
const out = Buffer.concat(parts)
fs.writeFileSync(dst, out)
const lines = out.toString('utf8').split('\n').filter(line => line.trim() !== '')
console.log(`frames=${frames.length} failed=${failed} tornStart=${tornStart ?? 'none'}`)
console.log(`compressed=${buffer.length} decompressed=${out.length} lines=${lines.length}`)
console.log(`first=${lines[0]?.slice(0, 120)}`)
console.log(`last=${lines[lines.length - 1]?.slice(0, 200)}`)
process.exit(failed === 0 ? 0 : 1)
