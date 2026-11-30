'use client';

// 「利用者」タブ。利用者の 服薬管理・備考（記録表①に出る）を直す。
//
// ⚠️ 利用者の名簿は食事管理アプリの「ショート_名」が正（2026-11-29 ショート責任者と決定）。
//    ここに出るのはその名簿（非表示の人は除く）。新しい利用者の登録・氏名やふりがな・食事形態などは
//    食事管理アプリのショート「✏️ 利用者追加」で行う。ここで直せるのは服薬管理と備考だけで、
//    保存すると食事管理アプリのショート_名（当月＋以降の月）に書かれる（lib/meal-roster.ts）。

import { useMemo, useState } from 'react';
import type { Person } from './ReserveApp';
import { MED_INTERNAL, MED_EYE, formatMeds, type MedKey } from '@/lib/meds';

interface Draft { meds: MedKey[]; note: string }

export default function PeopleTab({ people, onSaved }: {
  people: Person[];
  onSaved: (p: Person) => void;
}) {
  const [editing, setEditing] = useState('');      // 直している人の氏名
  const [f, setF] = useState<Draft>({ meds: [], note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');

  const key = (s: string) => s.replace(/[\s　]+/g, '');
  const startEdit = (p: Person) => {
    setEditing(p.name); setF({ meds: p.meds ?? [], note: p.note ?? '' }); setError(''); setMsg('');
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
      setF({ meds: j.person.meds ?? [], note: j.person.note ?? '' });
      setMsg(`${j.person.name} さんの服薬管理・備考を保存しました。`);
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
        <h2 className="font-bold text-gray-800">✏️ 服薬管理・備考（記録表①に出ます）</h2>
        <p className="text-xs text-gray-600 leading-relaxed bg-sky-50 rounded-lg px-3 py-2">
          利用者の名簿は<b>食事管理アプリのショート</b>と共通です。<b>新しい利用者の登録</b>や、氏名・ふりがな・食事形態の変更は、
          食事管理アプリのショート「✏️ 利用者追加」で行ってください。ここでは服薬管理と備考だけを直せます。
        </p>
        {!cur ? (
          <p className="text-sm text-gray-500">右の一覧で名前を押すと、その人の服薬管理と備考を直せます。</p>
        ) : (
          <>
            <div className="text-sm">
              <span className="font-bold text-gray-800">{cur.name}</span>
              <span className="ml-2 text-xs text-gray-500">{cur.furi}</span>
              {cur.noMeal && <span className="ml-2 text-xs font-bold text-rose-600">食事なし（{cur.noMeal === '1' ? '理由未記入' : cur.noMeal}）</span>}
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
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="氏名・ふりがなで探す"
            className="ml-auto border border-gray-200 rounded-md px-2 py-1 text-sm w-56" />
        </div>
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-gray-50 text-xs text-gray-500">
              <tr>
                <th className="text-left px-3 py-1.5">氏名</th><th className="text-left px-3 py-1.5">ふりがな</th>
                <th className="text-left px-3 py-1.5">服薬管理</th><th className="text-left px-3 py-1.5">備考</th>
              </tr>
            </thead>
            <tbody>
              {list.map(p => (
                <tr key={p.name} onClick={() => startEdit(p)} title="押すと、この人の服薬管理と備考を直せます"
                  className={`border-t border-gray-50 cursor-pointer hover:bg-sky-50 ${editing === p.name ? 'bg-sky-100' : ''}`}>
                  <td className="px-3 py-1.5 font-semibold text-gray-800 whitespace-nowrap">
                    {p.name}
                    {p.noMeal && <span className="ml-1.5 px-1 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">食事なし</span>}
                  </td>
                  <td className="px-3 py-1.5 text-gray-500 whitespace-nowrap">{p.furi}</td>
                  <td className="px-3 py-1.5 text-xs text-gray-700">{formatMeds(p.meds ?? [])}</td>
                  <td className="px-3 py-1.5 text-xs text-gray-600">{p.note}</td>
                </tr>
              ))}
              {!list.length && (
                <tr><td colSpan={4} className="px-3 py-6 text-center text-gray-400">見つかりません</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
