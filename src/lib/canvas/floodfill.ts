export function floodFill(
  imageData: ImageData,
  startX: number,
  startY: number,
  fillColor: [number, number, number, number],
  tolerance: number = 32,
): void {
  const { data, width, height } = imageData;
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) return;
  const startIdx = (startY * width + startX) * 4;
  const targetR = data[startIdx];
  const targetG = data[startIdx + 1];
  const targetB = data[startIdx + 2];
  const targetA = data[startIdx + 3];

  if (
    targetR === fillColor[0] &&
    targetG === fillColor[1] &&
    targetB === fillColor[2] &&
    targetA === fillColor[3]
  ) {
    return;
  }

  const tol = tolerance * tolerance * 4;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 1;
  const startPos = startY * width + startX;
  queue[0] = startPos;
  visited[startPos] = 1;

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % width;
    const idx = pos * 4;
    const dr = data[idx] - targetR;
    const dg = data[idx + 1] - targetG;
    const db = data[idx + 2] - targetB;
    const da = data[idx + 3] - targetA;
    const diff = dr * dr + dg * dg + db * db + da * da;
    if (diff > tol) continue;

    data[idx] = fillColor[0];
    data[idx + 1] = fillColor[1];
    data[idx + 2] = fillColor[2];
    data[idx + 3] = fillColor[3];

    if (x + 1 < width) tail = enqueue(pos + 1, queue, visited, tail);
    if (x > 0) tail = enqueue(pos - 1, queue, visited, tail);
    if (pos + width < width * height) tail = enqueue(pos + width, queue, visited, tail);
    if (pos >= width) tail = enqueue(pos - width, queue, visited, tail);
  }
}

function enqueue(pos: number, queue: Int32Array, visited: Uint8Array, tail: number): number {
  if (visited[pos]) return tail;
  visited[pos] = 1;
  queue[tail] = pos;
  return tail + 1;
}

export function hexToRgba(hex: string, alpha: number = 255): [number, number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return [r, g, b, alpha];
}
