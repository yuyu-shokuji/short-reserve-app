// 利用者名簿は食事管理アプリの「ショート_名」が正（2026-11-29 ショート責任者と決定）。
//
// 予約台帳は自分の「利用者」シートを持たず、食事管理アプリの月ごとのファイルにある ショート_名 を読む。
//   ・氏名の候補・ふりがな … いちばん新しい月の ショート_名（非表示の人は候補に出さない）
//   ・服薬管理・備考（記録表①で使う）… ショート_名 に「服薬管理」「備考」の列を足して持つ
//   ・新しい利用者の登録は食事管理アプリ（ショートの「利用者追加」）で行う
// 予約台帳の「利用者」シートは移行前の控えとして残してあるが、もう読まない。
//
// 服薬管理・備考を直したときは、当月＋以降の登録済みの月すべての ショート_名 に書く。
// ⚠️ 食事管理アプリは、当月の名簿を直すと翌月の ショート_名 を丸ごと当月の写しで上書きする
//    （reflectRosterToNextMonth）。当月にも書いておかないと、翌月側だけ直しても消えてしまう。

import { getSheetsClient, withRetry, colLetter } from './sheets';
import { parseMeds, formatMeds, type MedKey } from './meds';

/** 食事管理アプリの設定スプレッドシート（月レジストリの置き場）。 */
export const MEAL_CONFIG_ID = process.env.MEAL_CONFIG_SPREADSHEET_ID || '1zEgwHuqkBoiMKE5WWqGLZSEa7w9ItCw916ne645NvGY';
const NAMES = 'ショート_名';
const HIDDEN = '非表示';
const NO_MEAL = '食事なし';
const MEDS = '服薬管理';
const NOTE = '備考';

const pad2 = (n: number) => String(n).padStart(2, '0');
const cellStr = (v: any) => String(v ?? '').trim();
/** 同じ人かどうかの比べ方。空白の有無・全角半角の違いは無視する。 */
export const nameKey = (s: string) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');

/** 日本時間の今日（YYYY-MM-DD）。サーバーは UTC で動くことがあるため。 */
export function todayJST(): string {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export interface MonthFile { ym: string; id: string }

/** 月レジストリ（年・月・スプレッドシートID）。古い順。 */
export async function loadRegistry(): Promise<MonthFile[]> {
  const sh = await getSheetsClient();
  const res = await withRetry(() => sh.spreadsheets.values.get({
    spreadsheetId: MEAL_CONFIG_ID, range: "'月レジストリ'", valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  return (res.data.values ?? []).slice(1)
    .filter(r => r[0] && r[1] && r[2])
    .map(r => ({ ym: `${Number(r[0])}-${pad2(Number(r[1]))}`, id: String(r[2]) }))
    .sort((a, b) => a.ym.localeCompare(b.ym));
}

/** 当月＋以降の登録済みの月。 */
export async function monthsFromCurrent(): Promise<MonthFile[]> {
  const ym = todayJST().slice(0, 7);
  return (await loadRegistry()).filter(m => m.ym >= ym);
}

export interface RosterPerson {
  name: string; furi: string; hidden: boolean; noMeal: string;
  meds: MedKey[]; note: string;
}

async function readNames(id: string): Promise<any[][]> {
  const sh = await getSheetsClient();
  const res = await withRetry(() => sh.spreadsheets.values.get({
    spreadsheetId: id, range: `'${NAMES}'`, valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  return (res.data.values ?? []) as any[][];
}

function parseRoster(rows: any[][]): RosterPerson[] {
  const head = (rows[0] ?? []).map((c: any) => cellStr(c));
  const at = (k: string) => head.indexOf(k);
  const get = (r: any[], k: string) => (at(k) >= 0 ? cellStr(r[at(k)]) : '');
  return rows.slice(1)
    .map(r => ({
      // ⚠️ ショート_名 の氏名・ふりがなは見出しが無い年があるので列の位置で読む（食事管理アプリと同じ）
      name: cellStr(r[0]), furi: cellStr(r[1]),
      hidden: get(r, HIDDEN) !== '', noMeal: get(r, NO_MEAL),
      meds: parseMeds(get(r, MEDS)), note: get(r, NOTE),
    }))
    .filter(p => p.name);
}

/** 短い間だけ覚えておく（画面を開くたびに Google へ読みに行くと回数制限にかかるため）。 */
let _cache: { at: number; key: string; data: RosterPerson[] } | null = null;
const TTL = 15000;

/**
 * ある月の ショート_名（ym 省略＝いちばん新しい月）。
 * その月のファイルが無いときは、それより前でいちばん近い月を使う。
 */
export async function getShortRoster(ym?: string): Promise<RosterPerson[]> {
  const reg = await loadRegistry();
  if (!reg.length) throw new Error('食事管理アプリの月レジストリが読めません');
  const target = ym ? ([...reg].reverse().find(m => m.ym <= ym) ?? reg[0]) : reg[reg.length - 1];
  if (_cache && _cache.key === target.id && Date.now() - _cache.at < TTL) return _cache.data;
  const data = parseRoster(await readNames(target.id));
  _cache = { at: Date.now(), key: target.id, data };
  return data;
}

/**
 * 服薬管理・備考を直す。当月＋以降のすべての月の ショート_名 に書く（見出しが無ければ右端に足す）。
 * 氏名・ふりがなは食事管理アプリで直す（ここでは変えない）。
 */
export async function updateRosterMedsNote(name: string, p: { meds?: string[]; note?: string }): Promise<RosterPerson> {
  const months = await monthsFromCurrent();
  const sh = await getSheetsClient();
  const meds = parseMeds(formatMeds(p.meds ?? []));
  const note = String(p.note ?? '').trim();
  let found: RosterPerson | null = null;
  for (const mo of months) {
    const rows = await readNames(mo.id);
    const i = rows.findIndex((r, k) => k > 0 && nameKey(r[0]) === nameKey(name));
    if (i < 1) continue;                    // その月の名簿にいない＝飛ばす
    const head = (rows[0] ?? []).map((c: any) => cellStr(c));
    const width = rows.reduce((m, r) => Math.max(m, r.length), head.length);
    let next = width;
    const colOf = (k: string) => { const c = head.indexOf(k); return c >= 0 ? c : next++; };
    const mc = colOf(MEDS), nc = colOf(NOTE);
    const a1 = (r: number, c: number) => `'${NAMES}'!${colLetter(c)}${r + 1}`;
    await withRetry(() => sh.spreadsheets.values.batchUpdate({
      spreadsheetId: mo.id,
      requestBody: { valueInputOption: 'RAW', data: [
        { range: a1(0, mc), values: [[MEDS]] }, { range: a1(0, nc), values: [[NOTE]] },
        { range: a1(i, mc), values: [[formatMeds(meds)]] }, { range: a1(i, nc), values: [[note]] },
      ] },
    }));
    found = found ?? { ...parseRoster([rows[0], rows[i]])[0], meds, note };
  }
  if (!found) throw new Error(`「${name}」さんが食事管理アプリのショート名簿（当月以降）に見つかりません`);
  _cache = null;
  return found;
}
