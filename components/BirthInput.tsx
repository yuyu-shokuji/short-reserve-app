'use client';

// 生年月日の入力欄。西暦・和暦を切り替えて、年・月・日を選ぶ（2026-11-30 現場の指定）。
//   ・保存するのは西暦の 'YYYY-MM-DD'（記録表・月間報告書はこれを使う）。和暦は入力と表示のためだけ
//   ・未入力のとき、年は 1950年（昭和25年）から始める。月と日まで選んだところで値になる
//   ・西暦／和暦のどちらで入れるかは、この端末に覚えておく
// 人を切り替えたときは key を変えて作り直すこと（中の選びかけの状態を引き継がないように）。

import { useState } from 'react';

const DEFAULT_YEAR = 1950;
/** 元号と、その元年（西暦）。生年月日に使うものだけ。 */
const ERAS = [
  { name: '大正', start: 1912, last: 1926 },
  { name: '昭和', start: 1926, last: 1989 },
  { name: '平成', start: 1989, last: 2019 },
] as const;
const MODE_KEY = 'rv-birth-mode';

/** 西暦年 → 和暦（その年の大半が属する元号。昭和元年・平成元年のような境目の年は新しいほう）。 */
function toWareki(y: number): { era: string; n: number } {
  const e = [...ERAS].reverse().find(x => y >= x.start) ?? ERAS[0];
  return { era: e.name, n: y - e.start + 1 };
}
const eraLabel = (era: string, n: number) => `${era}${n === 1 ? '元' : n}年`;

export default function BirthInput({ initial, onChange }: { initial: string; onChange: (iso: string) => void }) {
  const m0 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(initial ?? '');
  const [y, setY] = useState<number>(m0 ? Number(m0[1]) : DEFAULT_YEAR);
  const [mo, setMo] = useState<string>(m0 ? String(Number(m0[2])) : '');
  const [d, setD] = useState<string>(m0 ? String(Number(m0[3])) : '');
  const [mode, setMode] = useState<'seireki' | 'wareki'>(() => {
    try { return localStorage.getItem(MODE_KEY) === 'wareki' ? 'wareki' : 'seireki'; } catch { return 'seireki'; }
  });

  const emit = (ny: number, nm: string, nd: string) => {
    if (!nm || !nd) { onChange(''); return; }
    const days = new Date(ny, Number(nm), 0).getDate();
    const dd = Math.min(Number(nd), days);
    onChange(`${ny}-${String(nm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`);
  };
  const setYear = (ny: number) => { setY(ny); emit(ny, mo, d); };
  const switchMode = (m: 'seireki' | 'wareki') => {
    setMode(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* 覚えられなくても動く */ }
  };

  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: thisYear - 1900 + 1 }, (_, i) => 1900 + i);
  const w = toWareki(y);
  const era = ERAS.find(e => e.name === w.era) ?? ERAS[1];
  const days = new Date(y, Number(mo) || 1, 0).getDate();
  const sel = 'border border-gray-200 rounded-md px-1.5 py-1.5 text-sm bg-white';

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1 flex-wrap">
        {mode === 'seireki' ? (
          <select value={y} onChange={e => setYear(Number(e.target.value))} className={sel}>
            {years.map(v => <option key={v} value={v}>{v}年</option>)}
          </select>
        ) : (
          <>
            <select value={w.era} onChange={e => {
              const ne = ERAS.find(x => x.name === e.target.value)!;
              setYear(Math.min(ne.start + w.n - 1, ne.last));
            }} className={sel}>
              {ERAS.map(e => <option key={e.name} value={e.name}>{e.name}</option>)}
            </select>
            <select value={w.n} onChange={e => setYear(era.start + Number(e.target.value) - 1)} className={sel}>
              {Array.from({ length: Math.min(era.last, thisYear) - era.start + 1 }, (_, i) => i + 1)
                .map(n => <option key={n} value={n}>{n === 1 ? '元' : n}年</option>)}
            </select>
          </>
        )}
        <select value={mo} onChange={e => { setMo(e.target.value); emit(y, e.target.value, d); }} className={sel}>
          <option value="">--月</option>
          {Array.from({ length: 12 }, (_, i) => i + 1).map(v => <option key={v} value={v}>{v}月</option>)}
        </select>
        <select value={d} onChange={e => { setD(e.target.value); emit(y, mo, e.target.value); }} className={sel}>
          <option value="">--日</option>
          {Array.from({ length: days }, (_, i) => i + 1).map(v => <option key={v} value={v}>{v}日</option>)}
        </select>
      </div>
      <div className="flex items-center gap-2 text-[11px] text-gray-500">
        <span className="inline-flex rounded-md bg-gray-100 p-0.5">
          {([['seireki', '西暦'], ['wareki', '和暦']] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => switchMode(v)}
              className={`px-2 py-0.5 rounded ${mode === v ? 'bg-white shadow text-gray-800 font-bold' : 'text-gray-500'}`}>{label}</button>
          ))}
        </span>
        {/* もう一方の暦も並べて見せる（書類によって求められる形が違うため） */}
        <span className="tabular-nums">
          {mode === 'seireki' ? eraLabel(w.era, w.n) : `${y}年`}
          {(!mo || !d) && <span className="ml-1 text-amber-600">（月と日を選ぶと保存されます）</span>}
        </span>
      </div>
    </div>
  );
}
