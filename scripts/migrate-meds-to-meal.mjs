// 予約台帳の「利用者」シートにある 服薬管理・備考 を、食事管理アプリの ショート_名（当月＋以降の月）へ写す。
// 2026-11-30 名簿の一本化（名簿は食事管理アプリのショート_名が正）で1回だけ使う。
//   node scripts/migrate-meds-to-meal.mjs          … 何を書くか見るだけ
//   node scripts/migrate-meds-to-meal.mjs --apply  … 書く
// 予約台帳の「利用者」シートは消さない（控えとして残す）。
import { google } from 'googleapis';
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KEY = path.join(__dirname, '..', '..', 'sheets-migration', 'service-account-key.json');
const RESERVE_ID = '1E3uHQd85M-umsHNFycBDbRs59SAiiLt9Oi7FMy4uThA';
const CONFIG_ID = '1zEgwHuqkBoiMKE5WWqGLZSEa7w9ItCw916ne645NvGY';
const APPLY = process.argv.includes('--apply');
const auth = new google.auth.GoogleAuth({ keyFile: KEY, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
const sheets = google.sheets({ version: 'v4', auth });
const get = async (id, r) => (await sheets.spreadsheets.values.get({ spreadsheetId: id, range: `'${r}'`, valueRenderOption: 'UNFORMATTED_VALUE' })).data.values ?? [];
const key = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');
const str = v => String(v ?? '').trim();
const colL = c => { let s = ''; c++; while (c > 0) { c--; s = String.fromCharCode(65 + c % 26) + s; c = Math.floor(c / 26); } return s; };

const src = await get(RESERVE_ID, '利用者');
const sh = src[0].map(str);
const from = src.slice(1).map(r => ({ name: str(r[sh.indexOf('氏名')]), meds: str(r[sh.indexOf('服薬管理')]), note: str(r[sh.indexOf('備考')]) }))
  .filter(p => p.name && (p.meds || p.note));
console.log(`予約台帳の利用者シート：服薬管理か備考がある人 ${from.length}名`);

const ym = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
const months = (await get(CONFIG_ID, '月レジストリ')).slice(1).filter(r => r[0] && r[1] && r[2])
  .map(r => ({ ym: `${Number(r[0])}-${String(Number(r[1])).padStart(2, '0')}`, id: String(r[2]) }))
  .filter(m => m.ym >= ym).sort((a, b) => a.ym.localeCompare(b.ym));

for (const mo of months) {
  const rows = await get(mo.id, 'ショート_名');
  const head = rows[0].map(str);
  let next = rows.reduce((m, r) => Math.max(m, r.length), head.length);
  const mc = head.indexOf('服薬管理') >= 0 ? head.indexOf('服薬管理') : next++;
  const nc = head.indexOf('備考') >= 0 ? head.indexOf('備考') : next++;
  const data = [{ range: `'ショート_名'!${colL(mc)}1`, values: [['服薬管理']] }, { range: `'ショート_名'!${colL(nc)}1`, values: [['備考']] }];
  const missing = []; let n = 0, kept = 0;
  for (const p of from) {
    const i = rows.findIndex((r, k) => k > 0 && key(r[0]) === key(p.name));
    if (i < 1) { missing.push(p.name); continue; }
    // ショート_名にすでに値があれば上書きしない（向こうで直したものを守る）
    if (p.meds) { if (str(rows[i][mc])) kept++; else { data.push({ range: `'ショート_名'!${colL(mc)}${i + 1}`, values: [[p.meds]] }); n++; } }
    if (p.note) { if (str(rows[i][nc])) kept++; else { data.push({ range: `'ショート_名'!${colL(nc)}${i + 1}`, values: [[p.note]] }); n++; } }
  }
  console.log(`${mo.ym}：服薬管理=列${colL(mc)} 備考=列${colL(nc)} ／ 書くセル ${n} ／ 既に値があり残す ${kept} ／ 名簿にいない ${missing.join('・') || 'なし'}`);
  if (APPLY) await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: mo.id, requestBody: { valueInputOption: 'RAW', data } });
}
console.log(APPLY ? '書きました' : '（見るだけ。書くときは --apply）');
