// ショートステイ 月間報告書（居宅のケアマネさんへの報告）を、その月の利用者の人数分つくる。
//
// 様式は現場の「ショートステイ　月間報告書.xlsx」の「原紙」「見本」シートを型にしてある
// （lib/record-templates/monthly.json・monthly-sample.json。作り直し方と手直しの中身は
//   scripts/adjust-monthly-template.mjs の先頭に書いてある）。
// 1枚目は「見本」（書き方の例。そのまま）、2枚目から1人1シート。入れるのは「基本情報」の欄だけ（日常生活動作・利用中の様子・特記事項・記載者は人が書く）。
//   タイトル … 「2027年　1月　月間報告書」
//   居宅介護支援事業者名・担当ケアマネジャー・生年月日・要介護度 … 利用者の情報（ショート_名）
//   利用者名 … 「氏名　様」
//   利用日 … 「実績参照」（2026-11-30 現場の指定。日付は実績表を見てもらう）
// 1つのブックに、その月に予約が入っている人（当月利用者数と同じ数え方＝キャンセル待ちは除く、
// 確定・仮予約とも）の数だけシートを、あいうえお順（ふりがな）に並べる。

import ExcelJS from 'exceljs';
import { readSheets, SHEET } from './sheets';
import { getShortRoster, nameKey } from './meal-roster';
import tpl from './record-templates/monthly.json';
import sampleTpl from './record-templates/monthly-sample.json';

interface Template {
  rows: number; cols: number;
  rowHeights: Record<string, number>; colWidths: Record<string, number>;
  defaultRowHeight?: number;
  merges: number[][]; styles: any[];
  cells: { r: number; c: number; v?: string | number; s?: number }[];
  page: any;
}
const T = tpl as unknown as Template;
const SAMPLE = sampleTpl as unknown as Template;

/** 型を1枚ぶん敷く（行の高さ・セル・結合）。 */
function stamp(ws: ExcelJS.Worksheet, t: Template) {
  if (t.defaultRowHeight) ws.properties.defaultRowHeight = t.defaultRowHeight;
  for (const [c, w] of Object.entries(t.colWidths)) ws.getColumn(Number(c)).width = w;
  for (const [r, h] of Object.entries(t.rowHeights)) ws.getRow(Number(r)).height = h;
  for (const cl of t.cells) {
    const c = ws.getCell(cl.r, cl.c);
    if (cl.v !== undefined) c.value = cl.v as any;
    if (cl.s !== undefined) c.style = { ...(t.styles[cl.s] as any) };
  }
  for (const [r1, c1, r2, c2] of t.merges) ws.mergeCells(r1, c1, r2, c2);
}

/** 差し替えるマス（行, 列）。原紙の位置のまま。 */
const AT = {
  title: [1, 2], jigyosho: [6, 4], caremane: [6, 9],
  name: [7, 4], birth: [7, 9], days: [8, 4], kaigo: [8, 9],
} as const;

const pad2 = (n: number) => String(n).padStart(2, '0');
/**
 * 居宅介護支援事業者名の欄。1行に収まらない長さのときは「居宅介護支援事業所」の前後で改行して、
 * この語が途中で切れないようにする（2026-11-30 現場の指定）。
 * 欄は D〜F の3列（標準の幅）で、11pt の全角だと1行に12字ほど。半角は0.5字と数える。
 */
const JIGYOSHO_WORD = '居宅介護支援事業所';
const JIGYOSHO_LINE = 12;
export function wrapJigyosho(name: string): string {
  const s = String(name ?? '').trim();
  // 半角（英数字・記号・半角カナ）は0.5字
  const width = [...s].reduce((n, ch) => n + (/[\x20-\x7e｡-ﾟ]/.test(ch) ? 0.5 : 1), 0);
  const i = s.indexOf(JIGYOSHO_WORD);
  if (width <= JIGYOSHO_LINE || i < 0) return s;
  return [s.slice(0, i), JIGYOSHO_WORD, s.slice(i + JIGYOSHO_WORD.length)]
    .map(x => x.trim()).filter(Boolean).join('\n');
}

/** シート名に使えない文字を除いて31文字に（Excel の決まり）。同じ名前は番号を付けて分ける。 */
function sheetNameOf(name: string, used: Set<string>): string {
  const base = name.replace(/[\\/?*[\]:]/g, '').slice(0, 28) || '利用者';
  let n = base, i = 2;
  while (used.has(n)) n = `${base}(${i++})`;
  used.add(n);
  return n;
}

export interface MonthlyReport { buffer: Buffer; filename: string; count: number }

export async function buildMonthlyReport(ym: string): Promise<MonthlyReport> {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) throw new Error('月は YYYY-MM で渡してください');
  const y = Number(m[1]), mo = Number(m[2]);
  const first = `${ym}-01`, last = `${ym}-${pad2(new Date(y, mo, 0).getDate())}`;

  // 予約（キャンセル待ちは除く）
  const data = await readSheets([SHEET.reserve, SHEET.rooms]);
  const head = (rows: any[][]) => (rows[0] ?? []).map((c: any) => String(c ?? '').trim());
  const cell = (r: any[], i: number) => String(r?.[i] ?? '').trim();
  const roomRows = data[SHEET.rooms] ?? [];
  const rh = head(roomRows);
  const waiting = new Set(roomRows.slice(1).filter(r => cell(r, rh.indexOf('仮置き'))).map(r => cell(r, rh.indexOf('棟'))));
  const resRows = data[SHEET.reserve] ?? [];
  const ph = head(resRows);
  const byPerson = new Map<string, { name: string; spans: { start: string; end: string }[] }>();
  for (const r of resRows.slice(1)) {
    const name = cell(r, ph.indexOf('氏名')), start = cell(r, ph.indexOf('開始日')), end = cell(r, ph.indexOf('終了日'));
    if (!name || !start || !end || waiting.has(cell(r, ph.indexOf('棟')))) continue;
    if (start > last || end < first) continue;
    const k = nameKey(name);
    if (!byPerson.has(k)) byPerson.set(k, { name, spans: [] });
    byPerson.get(k)!.spans.push({ start, end });
  }

  // 利用者の情報（その月のショート_名）。あいうえお順に並べる
  const roster = await getShortRoster(ym);
  const info = new Map(roster.map(p => [nameKey(p.name), p]));
  const people = [...byPerson.values()].sort((a, b) =>
    (info.get(nameKey(a.name))?.furi || '￿').localeCompare(info.get(nameKey(b.name))?.furi || '￿', 'ja')
    || a.name.localeCompare(b.name, 'ja'));
  if (!people.length) throw new Error(`${y}年${mo}月に予約の入っている利用者がいません`);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'グラン悠遊 ショート予約台帳';
  const used = new Set<string>();
  // ⚠️ 型は行の高さを 30pt→45pt（60ピクセル）に広げてある（scripts/adjust-monthly-template.mjs）。
  //    広げたぶん元の大きさでは1枚に収まらないので、1人1枚になるよう「1ページに合わせて印刷」にする。
  const pageSetup: any = {
    orientation: T.page.orientation, paperSize: T.page.paperSize, margins: T.page.margins,
    fitToPage: true, fitToWidth: 1, fitToHeight: 1,
  };

  // 1枚目は見本（2026-11-30 現場の指定。書き方の例として残す）。中身は原紙の見本のまま。
  const sample = wb.addWorksheet(sheetNameOf('見本', used), { pageSetup });
  stamp(sample, SAMPLE);
  const sb = sample.getCell(AT.birth[0], AT.birth[1]);
  if (typeof sb.value === 'number') sb.numFmt = 'yyyy"年"m"月"d"日"';   // 見本の生年月日は日付の数字のまま入っている

  for (const p of people) {
    const ws = wb.addWorksheet(sheetNameOf(p.name, used), { pageSetup });
    stamp(ws, T);

    const who = info.get(nameKey(p.name));
    const put = ([r, c]: readonly [number, number], v: any) => { ws.getCell(r, c).value = v === '' ? null : v; };
    put(AT.title, `${y}年　${mo}月　月間報告書`);
    put(AT.jigyosho, wrapJigyosho(who?.jigyosho ?? ''));
    put(AT.caremane, who?.caremane ? `${who.caremane}　様` : '');
    put(AT.name, `${p.name}　様`);
    put(AT.days, '実績参照');
    put(AT.kaigo, who?.kaigo ?? '');
    const bm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(who?.birth ?? '');
    if (bm) {
      // ⚠️ exceljs は Date を UTC として書くので、地元時間の Date を渡すと1日前になる
      put(AT.birth, new Date(Date.UTC(Number(bm[1]), Number(bm[2]) - 1, Number(bm[3]))));
      ws.getCell(AT.birth[0], AT.birth[1]).numFmt = 'yyyy"年"m"月"d"日"';
    } else put(AT.birth, '');
  }

  const buf = await wb.xlsx.writeBuffer();
  return { buffer: Buffer.from(buf as ArrayBuffer), filename: `月間報告書_${y}年${mo}月.xlsx`, count: people.length };
}
