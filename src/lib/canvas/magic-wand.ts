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
  const startIdx = (startY * width + startX) * 4;
  const targetR = data[startIdx];
  const targetG = data[startIdx + 1];
  const targetB = data[startIdx + 2];
  const targetA = data[startIdx + 3];

  const tol = tolerance * tolerance * 4;
  const mask = new Uint8Array(width * height);
  const stack: number[] = [startX, startY];
  let minX = width, minY = height, maxX = 0, maxY = 0;
  let count = 0;

  while (stack.length > 0) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const pos = y * width + x;
    if (mask[pos]) continue;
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

    stack.push(x + 1, y);
    stack.push(x - 1, y);
    stack.push(x, y + 1);
    stack.push(x, y - 1);
  }

  const bounds = count > 0
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;

  return { mask, width, height, bounds };
}
