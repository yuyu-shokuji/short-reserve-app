// 月間報告書の型（extract-template.py で原紙・見本から取り出した JSON）に、現場の指定の手直しをかける。
// 何度かけても同じ結果になる（済んだものは飛ばす）。
//
//   python scripts/extract-template.py <xlsx> 1 31 11 lib/record-templates/monthly.json 原紙
//   python scripts/extract-template.py <xlsx> 1 31 11 lib/record-templates/monthly-sample.json 見本
//   node scripts/adjust-monthly-template.mjs lib/record-templates/monthly.json lib/record-templates/monthly-sample.json
//
// 手直しの中身（2026-11-30 現場の指定）
//   ・30pt の行を 45pt（60ピクセル）に
//   ・3行目の「当事業所でも」→「当事業所での」
//   ・下の住所欄のあいだの細い行（22・24・26・28・30行目）を消して詰める
import fs from 'fs';

const DELETE_ROWS = [22, 24, 26, 28, 30];

for (const file of process.argv.slice(2)) {
  const t = JSON.parse(fs.readFileSync(file, 'utf8'));

  for (const [r, h] of Object.entries(t.rowHeights)) if (h === 30) t.rowHeights[r] = 45;

  const b3 = t.cells.find(c => c.r === 3 && c.c === 2);
  if (b3 && typeof b3.v === 'string') b3.v = b3.v.replace('当事業所でも', '当事業所での');

  if (!t.deletedRows) {
    // 消す行より下にある行を、消した数だけ上へずらす
    const shift = r => r - DELETE_ROWS.filter(d => d < r).length;
    if (t.merges.some(m => DELETE_ROWS.some(d => d >= m[0] && d <= m[2]))) throw new Error(`${file}: 消す行に結合セルがあります`);
    t.cells = t.cells.filter(c => !DELETE_ROWS.includes(c.r)).map(c => ({ ...c, r: shift(c.r) }));
    t.merges = t.merges.map(([r1, c1, r2, c2]) => [shift(r1), c1, shift(r2), c2]);
    const heights = {};
    for (const [r, h] of Object.entries(t.rowHeights)) if (!DELETE_ROWS.includes(Number(r))) heights[String(shift(Number(r)))] = h;
    t.rowHeights = heights;
    t.rows -= DELETE_ROWS.length;
    t.deletedRows = DELETE_ROWS;
  }

  fs.writeFileSync(file, JSON.stringify(t));
  console.log(`${file}：${t.rows}行／高さ ${JSON.stringify(t.rowHeights)}`);
}
