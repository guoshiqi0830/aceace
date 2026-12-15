// Braille cells contain two columns of four dots. Rasterize at dot resolution,
// including every hand even when several hands share a screen column.
const dots = [[1, 2, 4, 64], [8, 16, 32, 128]]
export function chartRows(series: readonly number[][], width: number, height: number) {
  let min = Infinity, max = -Infinity
  for (const values of series) for (const v of values) {
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  if (min === max) { min--; max++ }
  const cells = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ bits: 0, owner: -1 })))
  const y = (v: number) => Math.round((max - v) / (max - min) * (height * 4 - 1))
  series.forEach((values, index) => {
    let x0 = 0, y0 = y(values[0])
    for (let i = 1; i < values.length; i++) {
      const x1 = Math.round(i / (values.length - 1) * (width * 2 - 1)), y1 = y(values[i])
      const steps = Math.max(1, x1 - x0, Math.abs(y1 - y0))
      for (let t = 0; t <= steps; t++) {
        const px = Math.round(x0 + (x1 - x0) * t / steps), py = Math.round(y0 + (y1 - y0) * t / steps)
        const cell = cells[py >> 2][px >> 1]
        cell.bits |= dots[px % 2][py % 4]
        cell.owner = cell.owner === -1 || cell.owner === index ? index : -2
      }
      x0 = x1
      y0 = y1
    }
  })
  const zero = min <= 0 && max >= 0 ? y(0) >> 2 : -1
  return cells.map((row, index) => {
    const segments: { owner: number; text: string }[] = []
    for (const { owner, bits } of row) {
      if (segments.at(-1)?.owner !== owner) segments.push({ owner, text: "" })
      segments.at(-1)!.text += bits ? String.fromCharCode(0x2800 + bits) : index === zero ? "┄" : " "
    }
    return { label: index === 0 ? max : index === height - 1 ? min : index === zero ? 0 : null, segments }
  })
}
