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
/**
 * 予約台帳の「利用者」画面で入れる項目と、ショート_名の見出し。
 * ⚠️ 見出しが無い月は、この順で右端に足す（月ごとに列の並びをそろえるため。食事管理アプリの
 *    「翌月に同期」は名簿を列の位置ごと写すので、月で並びがずれると別の列を上書きしてしまう）。
 */
const PROFILE_COLS = {
  meds: MEDS, note: NOTE,
  birth: '生年月日', kaigo: '要介護度', jigyosho: '居宅介護支援事業所', caremane: '担当ケアマネ',
} as const;
type ProfileKey = keyof typeof PROFILE_COLS;
export const KAIGO_LEVELS = ['要支援1', '要支援2', '要介護1', '要介護2', '要介護3', '要介護4', '要介護5'] as const;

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
  birth: string;      // 生年月日 YYYY-MM-DD
  kaigo: string;      // 要介護度（KAIGO_LEVELS）
  jigyosho: string;   // 居宅介護支援事業所
  caremane: string;   // 担当ケアマネ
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
      birth: dateStr(r[at(PROFILE_COLS.birth)]), kaigo: get(r, PROFILE_COLS.kaigo),
      jigyosho: get(r, PROFILE_COLS.jigyosho), caremane: get(r, PROFILE_COLS.caremane),
    }))
    .filter(p => p.name);
}

/**
 * 生年月日を YYYY-MM-DD で返す。シートで日付として入っている（シリアル値）ときも読めるようにする。
 * このアプリは文字（RAW）で書くので、ふだんは文字のまま。
 */
function dateStr(v: any): string {
  if (typeof v === 'number' && v > 0) {
    const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return cellStr(v);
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
 * 利用者画面の項目（服薬管理・備考・生年月日・要介護度・居宅介護支援事業所・担当ケアマネ）を直す。
 * 当月＋以降のすべての月の ショート_名 に書く。見出しの無い列は、その人がいない月でも見出しだけは足す
 * （月ごとに列の並びをそろえておくため）。氏名・ふりがなは食事管理アプリで直す（ここでは変えない）。
 */
export async function updateRosterProfile(name: string, p: {
  meds?: string[]; note?: string; birth?: string; kaigo?: string; jigyosho?: string; caremane?: string;
}): Promise<RosterPerson> {
  const birth = String(p.birth ?? '').trim();
  if (birth && !/^\d{4}-\d{2}-\d{2}$/.test(birth)) throw new Error('生年月日の形が正しくありません');
  const kaigo = String(p.kaigo ?? '').trim();
  if (kaigo && !(KAIGO_LEVELS as readonly string[]).includes(kaigo)) throw new Error(`要介護度「${kaigo}」は選べません`);
  const meds = parseMeds(formatMeds(p.meds ?? []));
  const value: Record<ProfileKey, string> = {
    meds: formatMeds(meds), note: String(p.note ?? '').trim(), birth, kaigo,
    jigyosho: String(p.jigyosho ?? '').trim(), caremane: String(p.caremane ?? '').trim(),
  };
  const months = await monthsFromCurrent();
  const sh = await getSheetsClient();
  let found: RosterPerson | null = null;
  for (const mo of months) {
    const rows = await readNames(mo.id);
    const head = (rows[0] ?? []).map((c: any) => cellStr(c));
    let next = rows.reduce((m, r) => Math.max(m, r.length), head.length);
    const a1 = (r: number, c: number) => `'${NAMES}'!${colLetter(c)}${r + 1}`;
    const data: { range: string; values: any[][] }[] = [];
    const col = {} as Record<ProfileKey, number>;
    for (const k of Object.keys(PROFILE_COLS) as ProfileKey[]) {
      const c = head.indexOf(PROFILE_COLS[k]);
      if (c >= 0) col[k] = c;
      else { col[k] = next++; data.push({ range: a1(0, col[k]), values: [[PROFILE_COLS[k]]] }); }
    }
    const i = rows.findIndex((r, k) => k > 0 && nameKey(r[0]) === nameKey(name));
    if (i >= 1) {
      for (const k of Object.keys(PROFILE_COLS) as ProfileKey[]) data.push({ range: a1(i, col[k]), values: [[value[k]]] });
      found = found ?? { ...parseRoster([rows[0], rows[i]])[0], meds, note: value.note, birth, kaigo, jigyosho: value.jigyosho, caremane: value.caremane };
    }
    if (data.length) {
      await withRetry(() => sh.spreadsheets.values.batchUpdate({
        spreadsheetId: mo.id, requestBody: { valueInputOption: 'RAW', data },
      }));
    }
  }
  if (!found) throw new Error(`「${name}」さんが食事管理アプリのショート名簿（当月以降）に見つかりません`);
  _cache = null;
  return found;
}
