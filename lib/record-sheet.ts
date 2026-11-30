// 予約から「ショートステイ 記録表①／②」を作る。
//
// ⚠️ 記録表はユニットごとに使うので、1枚の表裏が「同じユニットの連続した2日」になるように並べる
//    （2026-10-30 現場の指定。以前は表＝さくら・裏＝すみれ の同じ日だった）。
//    選んだ日から DAYS 日ぶん（2026-11-09 に2日→4日）を、さくら1〜4日目 → すみれ1〜4日目 の順に
//    1ページずつ積む。両面印刷すると、さくら2枚（1・2日目／3・4日目）・すみれ2枚 に分かれる。
//    ⚠️ 月はまたがない（2026-11-09 現場の指定）。月末で打ち切る（例：1/29 → 29・30・31 の3日）。
//       日数が奇数になったときは、ユニットの最後に白紙ページを1枚はさむ。はさまないと、
//       次のユニットの1日目が前のユニットの紙の裏に来てしまう。
//
// 様式は罫線・結合・フォントが細かいので、現場の見本から取り出したひな形
// （lib/record-templates/rec1.json・rec2.json）をそのまま敷き直している。
// 差し替えるのは 日付・居室名・利用者名・来所帰所 だけ。
// ⚠️ 様式が変わったときは scripts/extract-template.py で JSON を作り直すこと。
//    ここで罫線や結合を書き起こそうとしないこと（必ずずれる）。

import ExcelJS from 'exceljs';
import { readSheets, SHEET } from './sheets';
import rec1 from './record-templates/rec1.json';
import rec2 from './record-templates/rec2.json';
import { MED_INTERNAL, MED_EYE, MED_COL, MED_WHEN, parseMeds, type MedKey } from './meds';
import { mealsFor } from './meal-rule';
import { parseSoutai, withAbbr, SOUTAI_ABBR, type SoutaiKind } from './soutai';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const pad2 = (n: number) => String(n).padStart(2, '0');

interface Template {
  rows: number; cols: number;
  rowHeights: Record<string, number>;
  colWidths: Record<string, number>;
  defaultRowHeight?: number;
  merges: number[][];
  styles: any[];
  cells: { r: number; c: number; v?: string | number; s?: number }[];
  page: any;
}

/** ひな形ごとの、差し替える場所。見本の行・列をそのまま持っている。 */
const FORMS = {
  '1': {
    tpl: rec1 as unknown as Template,
    label: '記録表①',
    roomBreak: false,                                  // ①は棟名と番号の間に全角空きがある
    roomRows: [5, 8, 11, 14, 17, 20, 23, 26, 29, 32],
    colRoom: 2, colName: 3, colVisit: 33,              // B / C / AG
    meds: true,                                        // 服薬管理欄（Z〜AF）がある
  },
  '2': {
    tpl: rec2 as unknown as Template,
    label: '記録表②',
    // ⚠️ ②の居室名は「すみれ０１」と詰まっていて、列が狭いので折り返しで表示される。
    //    書体が ＭＳ Ｐゴシック（字幅がばらばら）なので、棟名によって折れる位置が変わり、
    //    さくらだと「さくら０／７」と割れてしまう。棟名のあとで必ず改行させる。
    roomBreak: true,
    roomRows: [5, 9, 13, 17, 21, 25, 29, 33, 37, 41],
    colRoom: 2, colName: 3, colVisit: 0,               // ②に来所帰所の欄は無い
    meds: false,
  },
} as const;

export type FormKey = keyof typeof FORMS;

/**
 * 1行目の見出し（タイトルと日付）を並べ直す。①②共通。
 * ⚠️ ひな形はタイトル B〜J のすぐ右に年が来ていて、タイトルと年が重なって見えた（2026-11-30 現場の指摘）。
 *    年から右を1セルずつずらし、タイトルを B〜K に広げる：L〜M 年 ／ N 月の数字 ／ O「月」／
 *    P 日の数字 ／ Q「日」／ R 曜日。
 * ⚠️ ②のひな形には「日」のセルが無い（表示形式で「22日」と出すと列が狭くて ### になる）ので、
 *    ここで「日」を独立したセルとして置く。
 */
function layoutTitle(ws: ExcelJS.Worksheet, t: Template, off: number, y: number, m: number, d: number, dow: string) {
  for (const mg of t.merges) if (mg[0] === 1) ws.unMergeCells(off + mg[0], mg[1], off + mg[2], mg[3]);
  const title = t.cells.find(x => x.r === 1 && x.c === 2)?.v ?? '';
  const titleStyle = tplStyle(t, 1, 2);
  const dateStyle = tplStyle(t, 1, 11);            // ひな形の「年」のセルの見た目（16pt・中央）
  for (let r = 1; r <= 3; r++) for (let c = 2; c <= 18; c++) {
    const cl = ws.getCell(off + r, c);
    cl.value = null;
    cl.style = { ...((c <= 11 ? titleStyle : dateStyle) as any) };
  }
  const put = (c1: number, c2: number, v: any) => {
    ws.mergeCells(off + 1, c1, off + 3, c2);
    ws.getCell(off + 1, c1).value = v;
  };
  put(2, 11, title);            // B〜K タイトル
  put(12, 13, `${y}年`);        // L〜M
  put(14, 14, m);               // N
  put(15, 15, '月');            // O
  put(16, 16, d);               // P
  put(17, 17, '日');            // Q
  put(18, 18, `（${dow}）`);    // R（括弧は全角にそろえる。見本は全角と半角が混ざっていた）
}

/** ひな形のそのマスの見た目。無ければ空。 */
function tplStyle(t: Template, r: number, c: number) {
  const cl = t.cells.find(x => x.r === r && x.c === c);
  return cl?.s !== undefined ? t.styles[cl.s] : {};
}

interface Stay {
  name: string; start: string; end: string; inTime: string; outTime: string; key: string;
  soutaiIn: SoutaiKind; soutaiOut: SoutaiKind;   // 入所送迎／退所送迎（lib/soutai.ts）
}

/** ユニットの並びと、予約の一覧。1回だけ読んで、日ごとの在室は occupantsOn で拾う。 */
async function loadStays() {
  const data = await readSheets([SHEET.reserve, SHEET.rooms, SHEET.people]);
  const cell = (r: any[], i: number) => String(r?.[i] ?? '').trim();
  const head = (rows: any[][]) => (rows[0] ?? []).map((c: any) => String(c ?? '').trim());

  const roomRows = data[SHEET.rooms] ?? [];
  const rh = head(roomRows);
  const units: string[] = [];
  for (const r of roomRows.slice(1)) {
    const b = cell(r, rh.indexOf('棟'));
    if (!b || cell(r, rh.indexOf('仮置き'))) continue;   // 仮置きは様式に無いので出さない
    if (!units.includes(b)) units.push(b);
  }

  const resRows = data[SHEET.reserve] ?? [];
  const ph = head(resRows);
  const stays: Stay[] = [];
  for (const r of resRows.slice(1)) {
    const name = cell(r, ph.indexOf('氏名'));
    const start = cell(r, ph.indexOf('開始日'));
    const end = cell(r, ph.indexOf('終了日'));
    if (!name || !start || !end) continue;
    stays.push({
      name, start, end,
      soutaiIn: parseSoutai(cell(r, ph.indexOf('入所送迎'))),
      soutaiOut: parseSoutai(cell(r, ph.indexOf('退所送迎'))),
      inTime: cell(r, ph.indexOf('入所時間')),
      outTime: cell(r, ph.indexOf('退所時間')),
      key: `${cell(r, ph.indexOf('棟'))}-${Number(r[ph.indexOf('部屋')])}`,
    });
  }

  // 服薬管理（利用者シート）。氏名の空白の違いは無視して引けるようにしておく。
  const peopleRows = data[SHEET.people] ?? [];
  const uh = head(peopleRows);
  const meds = new Map<string, MedKey[]>();
  // 利用者の備考。記録表①の利用者の下の行（E〜T）に出す。
  const notes = new Map<string, string>();
  for (const r of peopleRows.slice(1)) {
    const k = nameKey(cell(r, uh.indexOf('氏名')));
    const m = parseMeds(cell(r, uh.indexOf('服薬管理')));
    if (m.length) meds.set(k, m);
    const n = cell(r, uh.indexOf('備考'));
    if (n) notes.set(k, n);
  }
  return { units, stays, meds, notes };
}

const nameKey = (s: string) => String(s ?? '').replace(/[\s　]+/g, '');

const MARK = '〇';
// 〇は大きめ・薄いグレー（現場の指定。26pt → 24pt・グレーに変更 2026-10-30）。マスは 幅 約42px × 高さ 30.75pt。
const MARK_FONT = { name: 'ＭＳ Ｐゴシック', size: 24, color: { argb: 'FFBFBFBF' } };
/** 服薬しないマス（利用者がいるときだけ）。〇と同じ大きさ・薄いグレー。 */
const SLASH = '／';

/**
 * その日に〇を付ける服薬だけに絞る（2026-10-30 現場の指定）。
 *   中日 … 全部付ける（食事を出しても出さなくても）
 *   入所日・退所日 … その日に出さない食事のぶんは付けない（lib/meal-rule.ts の判定）。
 *   眠前・点眼眠は、その晩泊まる日（退所日以外）だけ。
 */
function medsOnDay(meds: MedKey[], o: Stay, day: string): MedKey[] {
  if (day !== o.start && day !== o.end) return meds;
  const eat = mealsFor(o, day);
  const night = day < o.end;
  return meds.filter(k => {
    const w = MED_WHEN[k];
    return w === 'night' ? night : eat[w];
  });
}
const black = (style: 'thin' | 'medium') => ({ style, color: { argb: 'FF000000' } }) as const;

/**
 * 記録表①の服薬管理欄に〇を付ける。tr はひな形での部屋の1行目（見出し「朝食前…眠前」の行）。
 *   2行目 … 内服。チェックした所（朝食前〜眠前）に〇
 *   3行目 … 点眼があるときだけ。Z に「点眼」、同じ行の 朝食後／昼食後／夕食後／眠前 の列に〇
 * ⚠️ ひな形の3行目は V（またはW）〜AF が1つにつながったセル。点眼のときだけ Z〜AF を切り離し、
 *    左の残り（〜Y）はつなぎ直す。
 */
function putMeds(ws: ExcelJS.Worksheet, t: Template, off: number, tr: number, meds: MedKey[]) {
  // 利用者がいる部屋だけ呼ぶ。〇でないマスは「／」（2026-11-30 現場の指定。空いていると書き忘れと見分けられない）。
  // 利用者がいない部屋は空白のまま（あとから人が入ったときに書き込めるように）。
  for (const k of MED_INTERNAL) {
    const c = ws.getCell(off + tr + 1, MED_COL[k]);
    c.value = meds.includes(k) ? MARK : SLASH;
    c.font = MARK_FONT;
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  }
}

/**
 * 記録表①の利用者の下の行（部屋の3行目）を組み直す。
 *   E〜Y … 1つにつないで利用者の備考。中央そろえ（2026-11-30 に E〜T から広げた）
 *   Z〜AF … 点眼の設定がある人だけ1マスずつに分けて、Z に「点眼」、朝/昼/夕/眠 → 朝食後/昼食後/夕食後/眠前 の列に
 *            その日の分は〇、それ以外は／。点眼の設定が無い人・空き部屋は1つにつないだ空欄。
 * ⚠️ ひな形は部屋ごとに形がばらばら（E〜S＋V〜AF、E〜T＋W〜AF、E〜S＋T〜AF など）。
 *    いったん全部外してから組み直す。部分的に外すと、残りが罫線のないバラのセルになる
 *    （2026-11-30 22〜23行目の U〜X で線が消えていた）。
 */
function buildThirdRow(ws: ExcelJS.Worksheet, t: Template, off: number, tr: number,
  note: string | null, eye: { has: MedKey[]; today: MedKey[] } | null) {
  const r = off + tr + 2;
  const NOTE_L = 5, NOTE_R = 25, BAND_L = 26, LAST = 32;   // E〜Y ／ Z〜AF
  for (const m of t.merges) {
    if (m[0] === tr + 2 && m[2] === tr + 2 && m[1] >= NOTE_L) ws.unMergeCells(r, m[1], r, m[3]);
  }
  const medium = black('medium');
  const plain = (c: number, extra: Partial<ExcelJS.Borders> = {}) => {
    const cl = ws.getCell(r, c);
    cl.value = null;
    cl.border = { top: medium, bottom: medium, ...extra };
    return cl;
  };

  // 備考（E〜Y）
  for (let c = NOTE_L; c <= NOTE_R; c++) plain(c, { ...(c === NOTE_L ? { left: medium } : {}), ...(c === NOTE_R ? { right: medium } : {}) });
  ws.mergeCells(r, NOTE_L, r, NOTE_R);
  const nc = ws.getCell(r, NOTE_L);
  nc.value = note || null;
  // 長い備考は2行に折り返す（行の高さ 30.75pt に10ptなら2行入る）
  nc.font = { name: 'ＭＳ Ｐゴシック', size: 10 };
  nc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

  if (!eye || !eye.has.length) {
    for (let c = BAND_L; c <= LAST; c++) plain(c, c === LAST ? { right: medium } : {});
    ws.mergeCells(r, BAND_L, r, LAST);
    return;
  }
  // 点眼の設定がある人：Z〜AF は1マスずつ
  for (let c = BAND_L; c <= LAST; c++) {
    const cl = plain(c, { left: black('thin'), right: black(c === LAST ? 'medium' : 'thin') });
    cl.font = { name: 'ＭＳ Ｐゴシック', size: 10 };
    cl.alignment = { horizontal: 'center', vertical: 'middle' };
  }
  ws.getCell(r, BAND_L).value = '点眼';
  for (const k of MED_EYE) {
    const cl = ws.getCell(r, MED_COL[k]);
    cl.value = eye.today.includes(k) ? MARK : SLASH;
    cl.font = MARK_FONT;
  }
  // 昼食前・夕食前の列（AB・AD）には点眼が無い。空けておくと書き忘れに見えるので／（2026-11-30 現場の指定）
  const eyeCols = new Set(MED_EYE.map(k => MED_COL[k]));
  for (let c = BAND_L + 1; c <= LAST; c++) {
    if (eyeCols.has(c)) continue;
    const cl = ws.getCell(r, c);
    cl.value = SLASH;
    cl.font = MARK_FONT;
  }
}

/**
 * その日、どの部屋に誰がいるか。「棟-部屋番号」→ 予約。
 * ⚠️ 同じ部屋で同じ日に入れ替わるとき（Aさん10:00退所→Bさん15:00入所）は、
 *    **朝の時点でいる人（先に入っている人＝退所する人）**を書く（2026-11-30 現場の指定）。
 *    以前は後から入る人が上書きしていた。
 */
function occupantsOn(stays: Stay[], day: string) {
  const by = new Map<string, Stay>();
  for (const s of stays) {
    if (day < s.start || day > s.end) continue;
    const cur = by.get(s.key);
    if (!cur || s.start < cur.start) by.set(s.key, s);
  }
  return by;
}

/** 1回で作る日数（選んだ日から。月末で打ち切る）。偶数にすること（上の説明）。 */
const DAYS = 4;

/** n日後（YYYY-MM-DD）。 */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const x = new Date(y, m - 1, d + n);
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
}

/**
 * 時刻を分だけずらす（"HH:MM" のときだけ。午前／午後や空はそのまま返す）。
 * その日の 0:00〜23:59 からはみ出さないようにする。
 */
function shiftTime(t: string, delta: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
  if (!m) return t;
  const v = Math.min(23 * 60 + 59, Math.max(0, Number(m[1]) * 60 + Number(m[2]) + delta));
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
}

/**
 * 来所・帰所の欄。入所日なら来所、退所日なら帰所。時刻が無ければ枠だけ。
 * 午前／午後しか決まっていないときは「来所午前」のようにそのまま出す。
 *
 * ⚠️ 時刻の書き方（2026-10-30 現場の指定）
 *    ・送迎あり は 来所＝予約の時刻＋15分／帰所＝予約の時刻−15分
 *    ・家族送迎（FA）・デイ送迎（DS）・他デイ送迎（他DS）は予約の時刻そのままで、頭に略号を付ける
 *    ・送迎が未選択（以前「なし」で入れた古い予約）は、これまでどおり送迎ありと同じ扱い（±15分）
 */
function visitLabel(day: string, o?: Stay): string {
  if (!o) return '';
  const parts: string[] = [];
  const one = (label: string, time: string, soutai: SoutaiKind, delta: number) => {
    if (!time) return `${label}　　:`;
    return SOUTAI_ABBR[soutai] ? `${label}${withAbbr(soutai, time)}` : `${label}${shiftTime(time, delta)}`;
  };
  if (day === o.start) parts.push(one('来所', o.inTime, o.soutaiIn, +15));
  if (day === o.end) parts.push(one('帰所', o.outTime, o.soutaiOut, -15));
  return parts.join(' ');
}

export interface RecordSheet { buffer: Buffer; filename: string; day: string; filled: number; }

/** 日付を渡すと、その日から DAYS 日ぶんの記録表（①か②）を、ユニットごとに表裏になる順で組み立てて返す。 */
export async function buildRecordSheet(day: string, form: FormKey): Promise<RecordSheet> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('日付は YYYY-MM-DD で渡してください');
  const f = FORMS[form];
  const t = f.tpl;
  const [y, m, d] = day.split('-').map(Number);
  // 月はまたがない。選んだ日の月のうちだけ（月末で打ち切る）。
  const dayList = Array.from({ length: DAYS }, (_, i) => addDays(day, i)).filter(x => x.slice(0, 7) === day.slice(0, 7));
  const lastDay = dayList[dayList.length - 1];
  const d2 = Number(lastDay.slice(8));
  const { units, stays, meds, notes } = await loadStays();
  // 1ページ＝1ユニット×1日。ユニットの中で日付を並べる（表＝1日目、裏＝2日目、次の紙の表＝3日目…）。
  // 日数が奇数なら、ユニットの最後に白紙（day: null）を足して、次のユニットが新しい紙の表から始まるようにする。
  // 最後のユニットのあとは足さない（裏が空くだけなので）。
  const pages: { unit: string; day: string | null }[] = units.flatMap((unit, ui) => [
    ...dayList.map(pd => ({ unit, day: pd as string | null })),
    ...(dayList.length % 2 && ui < units.length - 1 ? [{ unit, day: null }] : []),
  ]);

  // ⚠️ 印刷は見本のまま（等倍）。「ページに合わせる」を付けると縮んで行が低くなり、
  //    1ページずつきれいに分かれなくなる。
  const pageSetup: any = {
    orientation: t.page.orientation,
    paperSize: t.page.paperSize,
    margins: t.page.margins,
  };
  if (t.page.fitToPage) {
    pageSetup.fitToPage = true;
    if (t.page.fitToWidth != null) pageSetup.fitToWidth = t.page.fitToWidth;
    if (t.page.fitToHeight != null) pageSetup.fitToHeight = t.page.fitToHeight;
  } else if (t.page.scale) {
    pageSetup.scale = t.page.scale;
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'グラン悠遊 ショート予約台帳';
  const ws = wb.addWorksheet(lastDay === day ? `${m}月${d}日` : `${m}月${d}日〜${d2}日`, { pageSetup });

  if (t.defaultRowHeight) ws.properties.defaultRowHeight = t.defaultRowHeight;
  for (const [c, w] of Object.entries(t.colWidths)) ws.getColumn(Number(c)).width = w;

  let filled = 0;
  pages.forEach(({ unit, day: pd }, pi) => {
    const off = pi * t.rows;                       // 1ページずつ下へ積む
    if (pd === null) {
      // 白紙ページ。行の高さだけそろえて改ページ位置を保つ。
      // ⚠️ Excel は何も入っていないページを印刷で飛ばすので、見えない空白を1つだけ置いて白紙を1枚出させる。
      for (const [r, h] of Object.entries(t.rowHeights)) ws.getRow(off + Number(r)).height = h;
      ws.getCell(off + 1, 2).value = ' ';
      if (pi < pages.length - 1) ws.getRow(off + t.rows).addPageBreak();
      return;
    }
    const [py, pm, pdd] = pd.split('-').map(Number);
    const dow = WD[new Date(py, pm - 1, pdd).getDay()];
    const by = occupantsOn(stays, pd);

    for (const [r, h] of Object.entries(t.rowHeights)) ws.getRow(off + Number(r)).height = h;

    for (const cl of t.cells) {
      const cell = ws.getCell(off + cl.r, cl.c);
      if (cl.v !== undefined) cell.value = cl.v as any;
      if (cl.s !== undefined) cell.style = { ...(t.styles[cl.s] as any) };
    }
    for (const [r1, c1, r2, c2] of t.merges) ws.mergeCells(off + r1, c1, off + r2, c2);

    // タイトルと日付
    layoutTitle(ws, t, off, py, pm, pdd, dow);

    // 居室と利用者
    f.roomRows.forEach((tr, i) => {
      const no = i + 1;
      const r = off + tr;
      const tplRoom = String(t.cells.find(x => x.r === tr && x.c === f.colRoom)?.v ?? '');
      // ひな形の「すみれ　　０１」の棟名だけ入れ替える（空きの入り方をそのまま残すため）
      const rc = ws.getCell(r, f.colRoom);
      rc.value = f.roomBreak
        ? `${unit}\n${(tplRoom.match(/[０-９]+$/) ?? [''])[0]}`
        : tplRoom.replace(/^[^\s０-９]+/, unit);
      if (f.roomBreak) rc.alignment = { ...(rc.alignment ?? {}), wrapText: true };
      const o = by.get(`${unit}-${no}`);
      ws.getCell(r, f.colName).value = o ? o.name : null;
      if (o) filled++;
      if (f.meds) {
        // 服薬の〇／（2行目）と、3行目（備考 E〜Y・点眼）。3行目はひな形の見本書き込みも消える。
        // 利用者がいない部屋は服薬欄を空白にしておく（あとから人が入ったときに書き込めるように）。
        const m = (o && meds.get(nameKey(o.name))) || [];
        const today = o ? medsOnDay(m, o, pd) : [];
        if (o) putMeds(ws, t, off, tr, today);
        buildThirdRow(ws, t, off, tr, (o && notes.get(nameKey(o.name))) || null,
          o ? { has: MED_EYE.filter(k => m.includes(k)), today: MED_EYE.filter(k => today.includes(k)) } : null);
      }
      if (f.colVisit) {
        const vc = ws.getCell(r, f.colVisit);
        vc.value = visitLabel(pd, o) || null;
        // ひな形は中央寄せと左寄せが混ざっていたので、すべて中央にそろえる（現場の指定）
        vc.alignment = { ...(vc.alignment ?? {}), horizontal: 'center', vertical: 'middle', wrapText: true };
      }
    });

    // 1ページずつ改ページ。両面印刷で、同じユニットの1日目と2日目、3日目と4日目が表裏になる。
    if (pi < pages.length - 1) ws.getRow(off + t.rows).addPageBreak();
  });

  const buf = await wb.xlsx.writeBuffer();
  // 月はまたがないので、終わりの日だけ付ける（1日だけのときは付けない）
  const tail = lastDay === day ? '' : `〜${pad2(d2)}`;
  return {
    buffer: Buffer.from(buf as ArrayBuffer),
    filename: `${f.label}_${y}-${pad2(m)}-${pad2(d)}${tail}.xlsx`,
    day, filled,
  };
}
