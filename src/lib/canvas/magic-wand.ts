export interface WandResult {
  mask: Uint8Array;
  width: number;
  height: number;
  bounds: { x: number; y: number; w: number; h: number } | null;
}

export function magicWandSelect(
  imageData: ImageData,
  startX: number,
  startY: number,
  tolerance: number = 32,
): WandResult {
  const { data, width, height } = imageData;
  const mask = new Uint8Array(width * height);
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
    return { mask, width, height, bounds: null };
  }
  const startIdx = (startY * width + startX) * 4;
  const targetR = data[startIdx];
  const targetG = data[startIdx + 1];
  const targetB = data[startIdx + 2];
  const targetA = data[startIdx + 3];

  const tol = tolerance * tolerance * 4;
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 1;
  const startPos = startY * width + startX;
  queue[0] = startPos;
  mask[startPos] = 2;
  let minX = width, minY = height, maxX = 0, maxY = 0;
  let count = 0;

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % width;
    const y = Math.floor(pos / width);
    const idx = pos * 4;
    const dr = data[idx] - targetR;
    const dg = data[idx + 1] - targetG;
    const db = data[idx + 2] - targetB;
    const da = data[idx + 3] - targetA;
    const diff = dr * dr + dg * dg + db * db + da * da;
    if (diff > tol) continue;

    mask[pos] = 1;
    count++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    if (x + 1 < width) tail = enqueue(pos + 1, queue, mask, tail);
    if (x > 0) tail = enqueue(pos - 1, queue, mask, tail);
    if (pos + width < width * height) tail = enqueue(pos + width, queue, mask, tail);
    if (pos >= width) tail = enqueue(pos - width, queue, mask, tail);
  }

  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 2) mask[i] = 0;
  }

  const bounds = count > 0
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;

  return { mask, width, height, bounds };
}

function enqueue(pos: number, queue: Int32Array, mask: Uint8Array, tail: number): number {
  if (mask[pos]) return tail;
  mask[pos] = 2;
  queue[tail] = pos;
  return tail + 1;
}
