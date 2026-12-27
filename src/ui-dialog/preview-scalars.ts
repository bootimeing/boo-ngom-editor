import * as iconv from 'iconv-lite';

/** Chinese ANSI byte length. Never silently count replacement question marks. */
export function previewTextLength(value: string | undefined, unicode = false): number | undefined {
  if (value === undefined || value.length > 65536) return undefined;
  if (unicode || /^[\x00-\x7f]*$/.test(value)) return value.length;
  const bytes = iconv.encode(value, 'gbk');
  return iconv.decode(bytes, 'gbk') === value ? bytes.length : undefined;
}

export function previewMod(dividend?: string, divisor?: string): [string, string] | undefined {
  if (!dividend || !divisor || !/^[+-]?\d{1,128}$/.test(dividend) || !/^[+-]?\d{1,128}$/.test(divisor)) return;
  const a = BigInt(dividend), b = BigInt(divisor);
  if (b === 0n) return;
  return [String(a / b), String(a % b)];
}

/** GOM's JSON path grammar is a.b[0].c. Only explicit own keys and scalar
 * results are supported. A missing key differs from a malformed document. */
export function previewJsonValue(raw?: string, path?: string, arrayLength = false, fallback?: string): string | undefined {
  if (!raw || raw.length > 65536 || !path || path.length > 512
    || !/^[^.[\]\s]+(?:\.[^.[\]\s]+|\[\d{1,9}\])*$/.test(path)) return;
  let node: unknown;
  try { node = JSON.parse(raw); } catch { return; }
  for (const part of path.match(/[^.[\]]+|\[\d+\]/g) || []) {
    if (!node || typeof node !== 'object' || Array.isArray(node) !== part.startsWith('[')) return;
    const key = Array.isArray(node) ? String(Number(part.slice(1, -1))) : part;
    if (!Object.prototype.hasOwnProperty.call(node, key)) return fallback;
    node = (node as Record<string, unknown>)[key];
  }
  if (arrayLength) return Array.isArray(node) ? String(node.length) : undefined;
  if (typeof node === 'string' || (typeof node === 'number' && Number.isSafeInteger(node))) return String(node);
  return undefined;
}
