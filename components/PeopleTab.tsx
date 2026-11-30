'use client';

// 「利用者」タブ。利用者の 生年月日・要介護度・居宅介護支援事業所・担当ケアマネ・服薬管理・備考 を直す。
//
// ⚠️ 利用者の名簿は食事管理アプリの「ショート_名」が正（2026-11-29 ショート責任者と決定）。
//    ここに出るのはその名簿（非表示の人は除く）。新しい利用者の登録・氏名やふりがな・食事形態などは
//    食事管理アプリのショート「✏️ 利用者追加」で行う。ここで直せるのは服薬管理と備考だけで、
//    保存すると食事管理アプリのショート_名（当月＋以降の月）に書かれる（lib/meal-roster.ts）。

import { useMemo, useState } from 'react';
import type { Person } from './ReserveApp';
import BirthInput from './BirthInput';
import { MED_INTERNAL, MED_EYE, formatMeds, type MedKey } from '@/lib/meds';

interface Draft { birth: string; kaigo: string; jigyosho: string; caremane: string; meds: MedKey[]; note: string }
const KAIGO = ['要支援1', '要支援2', '要介護1', '要介護2', '要介護3', '要介護4', '要介護5'];
const draftOf = (p: Partial<Person>): Draft => ({
  birth: p.birth ?? '', kaigo: p.kaigo ?? '', jigyosho: p.jigyosho ?? '', caremane: p.caremane ?? '',
  meds: p.meds ?? [], note: p.note ?? '',
});
/** 生年月日から今日の年齢。 */
/** 'YYYY-MM' を前後に動かす。 */
function shiftYm(ym: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1 + delta, 1) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function ageOf(birth?: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth ?? '');
  if (!m) return null;
  const t = new Date();
  let a = t.getFullYear() - Number(m[1]);
  if (t.getMonth() + 1 < Number(m[2]) || (t.getMonth() + 1 === Number(m[2]) && t.getDate() < Number(m[3]))) a--;
  return a;
}

export default function PeopleTab({ people, onSaved }: {
  people: Person[];
  onSaved: (p: Person) => void;
}) {
  const [editing, setEditing] = useState('');      // 直している人の氏名
  const [f, setF] = useState<Draft>(draftOf({}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  // 月間報告書（ケアマネさんへの報告）を作る月。初めは今月。
  const [repYm, setRepYm] = useState(() => {
    const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const [repBusy, setRepBusy] = useState(false);

  /** 月間報告書の Excel を作って落とす。その月に予約が入っている人の数だけシートができる。 */
  const downloadReport = async () => {
    setRepBusy(true); setError(''); setMsg('');
    try {
      const res = await fetch(`/api/monthly-report?ym=${repYm}`, { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '作成に失敗しました');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const cd = res.headers.get('Content-Disposition') ?? '';
      const fm = /filename\*=UTF-8''([^;]+)/.exec(cd);
      a.download = fm ? decodeURIComponent(fm[1]) : `月間報告書_${repYm}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      setMsg(`月間報告書（${Number(repYm.slice(0, 4))}年${Number(repYm.slice(5))}月・${res.headers.get('X-Count') ?? ''}名分）を作りました。`);
    } catch (e: any) {
      setError(e.message);
    } finally { setRepBusy(false); }
  };

  const key = (s: string) => s.replace(/[\s　]+/g, '');
  const startEdit = (p: Person) => {
    setEditing(p.name); setF(draftOf(p)); setError(''); setMsg('');
  };
  const toggleMed = (k: MedKey) =>
    setF(d => ({ ...d, meds: d.meds.includes(k) ? d.meds.filter(x => x !== k) : [...d.meds, k] }));

  const save = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const res = await fetch('/api/people', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editing, ...f }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? '保存できませんでした');
      onSaved(j.person);
      setF(draftOf(j.person));
      setMsg(`${j.person.name} さんの情報を保存しました。`);
    } catch (e: any) {
      setError(e.message);
    } finally { setBusy(false); }
  };

  const list = useMemo(() => {
    const k = key(q);
    return [...people]
      .filter(p => !k || key(p.name).includes(k) || key(p.furi).includes(k))
      .sort((a, b) => a.furi.localeCompare(b.furi, 'ja'));
  }, [people, q]);
  const cur = people.find(p => p.name === editing);

  const medBox = (k: MedKey, label: string) => (
    <label key={k} className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs cursor-pointer select-none ${
      f.meds.includes(k) ? 'bg-emerald-50 border-emerald-400 text-emerald-900 font-bold' : 'border-gray-200 text-gray-600'}`}>
      <input type="checkbox" checked={f.meds.includes(k)} onChange={() => toggleMed(k)} className="accent-emerald-600" />
      {label}
    </label>
  );

  return (
    <div className="grid gap-3 md:grid-cols-[440px_1fr] items-start">
      {/* 服薬管理・備考の編集 */}
      <div className="bg-white rounded-xl border border-sky-200 shadow-sm p-4 space-y-3">
        <h2 className="font-bold text-gray-800">✏️ 利用者の情報</h2>
        <p className="text-xs text-gray-600 leading-relaxed bg-sky-50 rounded-lg px-3 py-2">
          利用者の名簿は<b>食事管理アプリのショート</b>と共通です。<b>新しい利用者の登録</b>や、氏名・ふりがな・食事形態の変更は、
          食事管理アプリのショート「✏️ 利用者追加」で行ってください。ここでは下の項目を直せます。
        </p>
        {!cur ? (
          <p className="text-sm text-gray-500">右の一覧で名前を押すと、その人の情報を直せます。</p>
        ) : (
          <>
            <div className="text-sm">
              <span className="font-bold text-gray-800">{cur.name}</span>
              <span className="ml-2 text-xs text-gray-500">{cur.furi}</span>
              {cur.noMeal && <span className="ml-2 text-xs font-bold text-rose-600">食事なし（{cur.noMeal === '1' ? '理由未記入' : cur.noMeal}）</span>}
            </div>
            {/* 基本情報（服薬管理の上。2026-11-30 現場の指定） */}
            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              <div className="text-xs text-gray-600 space-y-1 col-span-2">
                <span className="font-semibold block">生年月日{ageOf(f.birth) !== null && <span className="ml-1 font-normal text-gray-500">（{ageOf(f.birth)}歳）</span>}</span>
                {/* 西暦・和暦を選べる。人を切り替えたら作り直す（key） */}
                <BirthInput key={editing} initial={f.birth} onChange={v => setF(d => ({ ...d, birth: v }))} />
              </div>
              <label className="text-xs text-gray-600 space-y-1">
                <span className="font-semibold block">要介護度</span>
                <select value={f.kaigo} onChange={e => setF({ ...f, kaigo: e.target.value })}
                  className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                  <option value="">--</option>
                  {KAIGO.map(k => <option key={k} value={k}>{k}</option>)}
                </select>
              </label>
              <label className="text-xs text-gray-600 space-y-1 col-span-2">
                <span className="font-semibold block">居宅介護支援事業所</span>
                <input value={f.jigyosho} onChange={e => setF({ ...f, jigyosho: e.target.value })}
                  className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm" />
              </label>
              <label className="text-xs text-gray-600 space-y-1 col-span-2">
                <span className="font-semibold block">担当ケアマネージャー</span>
                <input value={f.caremane} onChange={e => setF({ ...f, caremane: e.target.value })}
                  className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm" />
              </label>
            </div>
            <fieldset className="space-y-1.5 rounded-lg border border-gray-200 p-2.5">
              <legend className="px-1 text-xs font-semibold text-gray-600">服薬管理（記録表①に〇で出ます）</legend>
              <div className="flex flex-wrap gap-1.5">{MED_INTERNAL.map(k => medBox(k, k))}</div>
              <div className="flex flex-wrap gap-1.5">{MED_EYE.map(k => medBox(k, k.replace('点眼', '点眼 ')))}</div>
            </fieldset>
            {/* 備考は記録表①の利用者の下の行（E〜Y）に出る。長めに書けるよう複数行にする。 */}
            <label className="block text-xs text-gray-600 space-y-1">
              <span className="font-semibold">備考（記録表①に出ます）</span>
              <textarea value={f.note} rows={4} onChange={e => setF({ ...f, note: e.target.value })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm resize-y leading-relaxed" />
            </label>
            <button onClick={save} disabled={busy}
              className="w-full text-white rounded-lg py-2 font-bold disabled:opacity-40 bg-sky-600 hover:bg-sky-700">
              {busy ? '保存中…' : '保存する'}
            </button>
          </>
        )}
        {msg && <p className="text-sm text-emerald-700 font-semibold">{msg}</p>}
        {error && <p className="text-sm text-red-700 font-semibold">⚠ {error}</p>}
      </div>

      {/* 一覧（食事管理アプリのショート名簿） */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="flex items-center gap-3 px-3 py-2 border-b border-gray-100 flex-wrap">
          <span className="font-bold text-gray-800">利用者一覧</span>
          <span className="text-xs text-gray-500 tabular-nums">{people.length}名（食事管理アプリのショート名簿）</span>
          {/* 月間報告書：選んだ月に予約が入っている人の数だけ、基本情報を入れたシートを作る（2026-11-30 現場の要望） */}
          <span className="inline-flex items-center gap-1 rounded-lg bg-violet-50 border border-violet-200 px-2 py-1"
            title="選んだ月に利用した方の人数分のシートを、あいうえお順に1つのExcelに作ります。基本情報（事業所・ケアマネ・氏名・生年月日・要介護度、利用日は「実績参照」）が入ります。">
            <span className="text-xs font-semibold text-violet-800">📄 月間報告書</span>
            {/* ◀ ▶ で前後の月へ（2026-11-30 現場の指定） */}
            <button type="button" onClick={() => setRepYm(shiftYm(repYm, -1))} aria-label="前の月"
              className="px-1.5 py-0.5 rounded bg-white border border-violet-300 text-violet-700 text-xs font-bold hover:bg-violet-100">◀</button>
            <input type="month" value={repYm} onChange={e => setRepYm(e.target.value)}
              className="border border-violet-300 rounded px-1 py-0.5 text-xs bg-white" />
            <button type="button" onClick={() => setRepYm(shiftYm(repYm, 1))} aria-label="次の月"
              className="px-1.5 py-0.5 rounded bg-white border border-violet-300 text-violet-700 text-xs font-bold hover:bg-violet-100">▶</button>
            <button onClick={downloadReport} disabled={repBusy || !repYm}
              className="bg-violet-600 text-white rounded px-2 py-1 text-xs font-bold hover:bg-violet-700 disabled:opacity-40">
              {repBusy ? '作成中…' : 'Excelを作る'}
            </button>
          </span>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="氏名・ふりがなで探す"
            className="ml-auto border border-gray-200 rounded-md px-2 py-1 text-sm w-56" />
        </div>
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-gray-50 text-xs text-gray-500">
              <tr>
                <th className="text-left px-3 py-1.5">氏名</th><th className="text-left px-3 py-1.5">ふりがな</th>
                <th className="text-left px-3 py-1.5">年齢</th><th className="text-left px-3 py-1.5">要介護度</th>
                <th className="text-left px-3 py-1.5">担当ケアマネ</th>
                <th className="text-left px-3 py-1.5">服薬管理</th><th className="text-left px-3 py-1.5">備考</th>
              </tr>
            </thead>
            <tbody>
              {list.map(p => (
                <tr key={p.name} onClick={() => startEdit(p)} title="押すと、この人の情報を直せます"
                  className={`border-t border-gray-50 cursor-pointer hover:bg-sky-50 ${editing === p.name ? 'bg-sky-100' : ''}`}>
                  <td className="px-3 py-1.5 font-semibold text-gray-800 whitespace-nowrap">
                    {p.name}
                    {p.noMeal && <span className="ml-1.5 px-1 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">食事なし</span>}
                  </td>
                  <td className="px-3 py-1.5 text-gray-500 whitespace-nowrap">{p.furi}</td>
                  <td className="px-3 py-1.5 text-gray-600 tabular-nums whitespace-nowrap">{ageOf(p.birth) ?? ''}</td>
                  <td className="px-3 py-1.5 text-gray-700 whitespace-nowrap">{p.kaigo}</td>
                  <td className="px-3 py-1.5 text-xs text-gray-600" title={p.jigyosho}>{p.caremane}</td>
                  <td className="px-3 py-1.5 text-xs text-gray-700">{formatMeds(p.meds ?? [])}</td>
                  <td className="px-3 py-1.5 text-xs text-gray-600">{p.note}</td>
                </tr>
              ))}
              {!list.length && (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-400">見つかりません</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
