// 予約台帳 → 食事管理アプリ「ショート_記録」への書き出し（2026-11-30 着手・2027年1月から本番）。
//
// 管理者と決めたこと（2026-11-29）：
//   ・部屋と期間は予約台帳だけで決める。ショート_記録の在室と食事は、予約から自動で書き出す
//   ・予約を保存するたびに自動で書き出す。仮予約も食数に入れる
//   ・欠食・持参食・入院などの例外は食事管理アプリで入れる（食事のボタンを押すと「ショート例外」シートに
//     その人・日・食事を あり／なし で残す。書き出すたびに反映し直す＝書き出しで例外が消えない）
//   ・締切（今日から2日後より前）の日は書き出さず、違いがあれば警告だけ返す（厨房の発注に関わるため）
//   ・12月は食事管理アプリのまま。書き出すのは SYNC_FROM の月から
//
// ショート_記録の形（食事管理アプリ lib/dept-excel.ts と同じ）：
//   列 = 棟名 | 部屋 | 種類 | 日ごとに［氏名 | 朝 | 昼 | おやつ | 夕］、部屋の行は4行目から
//   1部屋1日に2人まで持てる（同日交代）。氏名列＝退所する人（p1）、食事セル＝ 1（p1が食べる）/
//   入所する人の氏名（p2が食べる）/ 空（なし）。
//
// ⚠️ 書き出しは「その部屋その日の5セル」をまるごと予約から作り直す。食事管理アプリでそのセルを
//    手で直しても次の書き出しで戻るので、例外は必ず「ショート例外」に入れる（食事管理アプリ側の対応）。

import { getSheetsClient, withRetry, colLetter, readSheets, SHEET, RESERVE_SPREADSHEET_ID } from './sheets';
import { mealsAllFor, type MealsAll } from './meal-rule';

/** 食事管理アプリの設定スプレッドシート（月レジストリの置き場）。 */
const MEAL_CONFIG_ID = process.env.MEAL_CONFIG_SPREADSHEET_ID || '1zEgwHuqkBoiMKE5WWqGLZSEa7w9ItCw916ne645NvGY';
/** 書き出しを始める月（これより前の月には触らない）。 */
const SYNC_FROM = process.env.MEAL_SYNC_FROM || '2027-01';
/**
 * 書き出してよい予約台帳。⚠️ これ以外（古い「本番」＝9月のダミーなど）から食事データを
 * 書き換えないための安全装置。実データは公開版が見ている旧「練習用」シートに入っている。
 */
const LIVE_RESERVE_ID = '1E3uHQd85M-umsHNFycBDbRs59SAiiLt9Oi7FMy4uThA';

const REC = 'ショート_記録';
const NAMES = 'ショート_名';
const EXC = 'ショート例外';
const FIXED = 3;          // 棟名・部屋・種類
const PER_DAY = 5;        // 氏名・朝・昼・おやつ・夕
const DATA_ROW = 3;       // 部屋の行は4行目から
const MEAL_ORDER: (keyof MealsAll)[] = ['asa', 'hiru', 'oyatsu', 'yu'];
const MEAL_JA: Record<string, keyof MealsAll> = { 朝: 'asa', 昼: 'hiru', おやつ: 'oyatsu', 夕: 'yu' };

const pad2 = (n: number) => String(n).padStart(2, '0');
const nameKey = (s: string) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');
const cellStr = (v: any) => String(v ?? '').trim();

/** 日本時間の今日（サーバーは UTC で動くことがあるため）。 */
function todayJST(): string {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.toISOString().slice(0, 10);
}

interface Stay {
  name: string; building: string; room: number; start: string; end: string;
  inTime: string; outTime: string;
}

export interface SyncWarning { day: string; room: string; detail: string }
export interface SyncResult {
  ok: boolean;
  skipped?: string;              // 書き出さなかった理由（設定外の予約台帳など）
  months: { ym: string; changed: number }[];
  warnings: SyncWarning[];       // 締切を過ぎた日で、予約と食事管理アプリが違うところ
  unknownNames: string[];        // ショート_名に無い名前（仮押さえなど。書き出しはする）
}

/** 予約台帳の予約（書き出しの元）。キャンセル待ち（部屋シートの仮置き）は実在しないので除く。 */
async function loadStays(): Promise<Stay[]> {
  const data = await readSheets([SHEET.reserve, SHEET.rooms]);
  const head = (rows: any[][]) => (rows[0] ?? []).map((c: any) => cellStr(c));
  const roomRows = data[SHEET.rooms] ?? [];
  const rh = head(roomRows);
  const waiting = new Set(roomRows.slice(1).filter(r => cellStr(r[rh.indexOf('仮置き')])).map(r => cellStr(r[rh.indexOf('棟')])));
  const rows = data[SHEET.reserve] ?? [];
  const h = head(rows);
  const c = (r: any[], k: string) => cellStr(r[h.indexOf(k)]);
  return rows.slice(1)
    .map(r => ({
      name: c(r, '氏名'), building: c(r, '棟'), room: Number(c(r, '部屋')),
      start: c(r, '開始日'), end: c(r, '終了日'), inTime: c(r, '入所時間'), outTime: c(r, '退所時間'),
    }))
    .filter(s => s.name && s.building && s.room && s.start && s.end && !waiting.has(s.building));
}

/** 月レジストリ（年・月・スプレッドシートID）。 */
async function loadRegistry(): Promise<{ ym: string; id: string }[]> {
  const sh = await getSheetsClient();
  const res = await withRetry(() => sh.spreadsheets.values.get({
    spreadsheetId: MEAL_CONFIG_ID, range: "'月レジストリ'", valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  return (res.data.values ?? []).slice(1)
    .filter(r => r[0] && r[1] && r[2])
    .map(r => ({ ym: `${Number(r[0])}-${pad2(Number(r[1]))}`, id: String(r[2]) }));
}

/** 月のファイルから ショート_記録・ショート_名・ショート例外 を読む（例外シートは無くてもよい）。 */
async function loadMonth(id: string) {
  const sh = await getSheetsClient();
  const meta = await withRetry(() => sh.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties.title' }));
  const titles = (meta.data.sheets ?? []).map((s: any) => s.properties?.title ?? '');
  const ranges = [REC, NAMES, ...(titles.includes(EXC) ? [EXC] : [])].map(n => `'${n}'`);
  const res = await withRetry(() => sh.spreadsheets.values.batchGet({
    spreadsheetId: id, ranges, valueRenderOption: 'UNFORMATTED_VALUE',
  }));
  const vr = res.data.valueRanges ?? [];
  return { rec: (vr[0]?.values ?? []) as any[][], names: (vr[1]?.values ?? []) as any[][], exc: (vr[2]?.values ?? []) as any[][] };
}

/**
 * 1か月ぶんを予約から作り直し、違うセルだけ書く。
 * 締切より前の日は書かずに warnings へ。
 */
async function syncMonth(ym: string, id: string, stays: Stay[], lockBefore: string, res: SyncResult, dryRun: boolean) {
  const [y, m] = ym.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const { rec, names, exc } = await loadMonth(id);

  // ショート_名：名簿にいる人と、「食事なし」（特別食・持参食など）の人
  const nh = (names[0] ?? []).map((c: any) => cellStr(c));
  const noMealCol = nh.indexOf('食事なし');
  const known = new Set<string>();
  const noMeal = new Set<string>();
  for (const r of names.slice(1)) {
    const k = nameKey(r[0]); if (!k) continue;
    known.add(k);
    if (noMealCol >= 0 && cellStr(r[noMealCol])) noMeal.add(k);
  }

  // 例外：日付 | 氏名 | 食事（朝/昼/おやつ/夕）| 内容（あり／なし）| 登録日時
  // 食事管理アプリで食事のボタンを押すと書かれる（meal-app/lib/short-ledger.ts）。予約から決まる食事より優先する。
  const eh = (exc[0] ?? []).map((c: any) => cellStr(c));
  const ei = (k: string) => eh.indexOf(k);
  const override = new Map<string, boolean>();
  for (const r of exc.slice(1)) {
    const day = cellStr(r[ei('日付')]); const nm = nameKey(r[ei('氏名')]); const mk = MEAL_JA[cellStr(r[ei('食事')])];
    if (day && nm && mk) override.set(`${day}|${nm}|${mk}`, cellStr(r[ei('内容')]) !== 'なし');
  }

  const writes: { row: number; col: number; value: any }[] = [];
  const clears: { row: number; col: number }[] = [];
  let changed = 0;

  for (let ri = DATA_ROW; ri < rec.length; ri++) {
    const row = rec[ri] ?? [];
    const building = cellStr(row[0]); const room = Number(row[1]);
    if (!building || !room) continue;
    const roomLabel = `${building}${pad2(room)}`;
    const here = stays.filter(s => s.building === building && s.room === room);

    for (let d = 1; d <= days; d++) {
      const iso = `${ym}-${pad2(d)}`;
      const inRoom = here.filter(s => s.start <= iso && s.end >= iso);
      // p1＝その日に退所する人（同日交代の前の人）。いなければ先に入った人。
      inRoom.sort((a, b) => (a.end === iso ? 0 : 1) - (b.end === iso ? 0 : 1) || a.start.localeCompare(b.start));
      const [p1, p2] = inRoom;
      const eats = (s: Stay | undefined, mk: keyof MealsAll) => {
        if (!s) return false;
        const k = nameKey(s.name);
        const ov = override.get(`${iso}|${k}|${mk}`);
        if (ov !== undefined) return ov;          // 食事管理アプリで変えたもの（欠食・追加）
        if (noMeal.has(k)) return false;           // 特別食など、ずっと食事なしの人
        return mealsAllFor(s, iso)[mk];
      };
      for (const s of inRoom) if (!known.has(nameKey(s.name)) && !res.unknownNames.includes(s.name)) res.unknownNames.push(s.name);

      const want: any[] = [p1 ? p1.name : ''];
      for (const mk of MEAL_ORDER) want.push(eats(p1, mk) ? 1 : eats(p2, mk) ? p2!.name : '');

      const c0 = FIXED + (d - 1) * PER_DAY;
      const diff: number[] = [];
      for (let k = 0; k < PER_DAY; k++) if (cellStr(row[c0 + k]) !== cellStr(want[k])) diff.push(k);
      if (!diff.length) continue;

      if (iso < lockBefore) {
        const show = (v: any[]) => `${cellStr(v[0]) || '空室'}［${v.slice(1).map(x => (cellStr(x) ? '○' : '－')).join('')}］`;
        res.warnings.push({ day: iso, room: roomLabel,
          detail: `食事管理アプリ ${show([0, 1, 2, 3, 4].map(k => row[c0 + k]))} ／ 予約台帳 ${show(want)}（朝昼お夕）` });
        continue;
      }
      changed++;
      for (const k of diff) {
        if (cellStr(want[k])) writes.push({ row: ri, col: c0 + k, value: want[k] });
        else clears.push({ row: ri, col: c0 + k });
      }
    }
  }

  if (!dryRun && (writes.length || clears.length)) {
    const sh = await getSheetsClient();
    const a1 = (r: number, c: number) => `'${REC}'!${colLetter(c)}${r + 1}`;
    // ⚠️ 一括で書く（1セルずつ送ると Sheets API の回数制限にかかる）
    if (writes.length) {
      await withRetry(() => sh.spreadsheets.values.batchUpdate({
        spreadsheetId: id,
        requestBody: { valueInputOption: 'RAW', data: writes.map(w => ({ range: a1(w.row, w.col), values: [[w.value]] })) },
      }));
    }
    if (clears.length) {
      await withRetry(() => sh.spreadsheets.values.batchClear({
        spreadsheetId: id, requestBody: { ranges: clears.map(c => a1(c.row, c.col)) },
      }));
    }
  }
  res.months.push({ ym, changed });
}

/**
 * 書き出す。予約の保存・削除のたびに呼ぶ（全体を作り直すので、どの予約が変わったかは気にしない）。
 * dryRun のときは書かずに、変わる件数と警告だけ返す。
 */
export async function syncMealsToMealApp(opts: { dryRun?: boolean } = {}): Promise<SyncResult> {
  const res: SyncResult = { ok: true, months: [], warnings: [], unknownNames: [] };
  if (RESERVE_SPREADSHEET_ID !== LIVE_RESERVE_ID) {
    return { ...res, skipped: 'この予約台帳は食事管理アプリへ書き出す設定ではありません' };
  }
  const today = todayJST();
  const thisYm = today.slice(0, 7);
  const lockBefore = addDays(today, 2);          // 食事管理アプリと同じ締切（今日から2日後より前は現場で変えられない）
  const [stays, registry] = await Promise.all([loadStays(), loadRegistry()]);
  const targets = registry.filter(r => r.ym >= SYNC_FROM && r.ym >= thisYm).sort((a, b) => a.ym.localeCompare(b.ym));
  for (const t of targets) await syncMonth(t.ym, t.id, stays, lockBefore, res, !!opts.dryRun);
  return res;
}
