// MusicXML の読み込みと、パートの情報・非表示パートの取り除き
import { unzipSync, strFromU8 } from 'fflate';

export interface PartInfo {
  id: string;
  name: string;
  staves: number;
  percussion: boolean;
  vocal: boolean; // 歌のパート
}

/** .mxl（zip）か .musicxml（テキスト）かを中身で見分けて XML の文字列にする */
export function toXml(buf: ArrayBuffer): string {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    const files = unzipSync(u8);
    let root: string | undefined;
    const container = files['META-INF/container.xml'];
    if (container) {
      root = /full-path="([^"]+)"/.exec(strFromU8(container))?.[1];
    }
    if (!root || !files[root]) {
      root = Object.keys(files).find((k) => !k.startsWith('META-INF') && /\.(musicxml|xml)$/i.test(k));
    }
    if (!root) throw new Error('mxl の中に譜面が見つかりません');
    return strFromU8(files[root]);
  }
  return new TextDecoder('utf-8').decode(u8);
}

function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/** <part id="..."> の範囲（開始タグから </part> まで）を探す */
function partRanges(xml: string): Map<string, [number, number]> {
  const m = new Map<string, [number, number]>();
  const re = /<part\s[^>]*id="([^"]+)"[^>]*>/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(xml))) {
    const end = xml.indexOf('</part>', re.lastIndex);
    if (end < 0) break;
    m.set(r[1], [r.index, end + '</part>'.length]);
    re.lastIndex = end;
  }
  return m;
}

export function parseParts(xml: string): PartInfo[] {
  const ranges = partRanges(xml);
  const list: PartInfo[] = [];
  const re = /<score-part\s[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/score-part>/g;
  let r: RegExpExecArray | null;
  let i = 0;
  while ((r = re.exec(xml))) {
    i++;
    const id = r[1];
    const name = decode(/<part-name[^>]*>([\s\S]*?)<\/part-name>/.exec(r[2])?.[1] ?? '') || `パート${i}`;
    const range = ranges.get(id);
    let staves = 1;
    let percussion = false;
    if (range) {
      // 最初の数小節だけ見れば足りる
      const head = xml.slice(range[0], Math.min(range[1], range[0] + 20000));
      staves = Number(/<staves>\s*(\d+)\s*<\/staves>/.exec(head)?.[1] ?? 1);
      percussion = /<sign>\s*percussion\s*<\/sign>/.test(head);
    }
    if (/drum|perc|ドラム/i.test(name)) percussion = true;
    list.push({ id, name, staves, percussion, vocal: !percussion && /^(vocals?|歌|ボーカル)/i.test(name) });
  }
  return list;
}

/** 非表示のパートを取り除いた XML を返す */
export function withoutParts(xml: string, hidden: Set<string>): string {
  if (hidden.size === 0) return xml;
  const cut: [number, number][] = [];
  const re = /<score-part\s[^>]*id="([^"]+)"[^>]*>[\s\S]*?<\/score-part>/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(xml))) if (hidden.has(r[1])) cut.push([r.index, re.lastIndex]);
  for (const [id, range] of partRanges(xml)) if (hidden.has(id)) cut.push(range);
  cut.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of cut) {
    out += xml.slice(pos, s);
    pos = e;
  }
  return out + xml.slice(pos);
}

/** 指定したパートだけを残した XML を返す */
export function onlyParts(xml: string, parts: PartInfo[], keep: Set<string>): string {
  return withoutParts(xml, new Set(parts.filter((p) => !keep.has(p.id)).map((p) => p.id)));
}
