'use client';

// アプリの外枠。ヘッダーと月送りだけを持ち、中身は ReserveLedger。

import { useCallback, useEffect, useState } from 'react';
import ReserveLedger, { LedgerSummary, NameMode } from './ReserveLedger';
import PeopleTab from './PeopleTab';
import type { MedKey } from '@/lib/meds';

/**
 * 利用者。食事管理アプリの「ショート_名」から読む（名簿は食事管理アプリが正）。
 * note＝記録表①の備考、meds＝服薬管理、noMeal＝食事なし（特別食など）。
 */
export interface Person {
  name: string; furi: string; note: string;
  meds?: MedKey[];   // 服薬管理（記録表①に〇で出す）
  noMeal?: string;
  birth?: string; kaigo?: string; jigyosho?: string; caremane?: string;   // 生年月日・要介護度・居宅介護支援事業所・担当ケアマネ
}

type Tab = 'ledger' | 'people';

export default function ReserveApp() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [people, setPeople] = useState<Person[]>([]);
  const [setupError, setSetupError] = useState('');
  // 件数と稼働率はチャート側で数えている。上の帯に1行で並べたいので受け取る。
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  // 「更新」を押すたびに増やす。チャート側はこれが変わったら読み直す。
  const [reloadKey, setReloadKey] = useState(0);
  // 画面の切り替え。予約台帳は隠すだけにして、開いている入力パネルや表示位置を残す。
  const [tab, setTab] = useState<Tab>('ledger');

  /**
   * チャートの表示方式。食事毎（滞在する日すべてに氏名）と 予約毎（1件に1回だけ）。
   * どちらも使うので切り替えを残してある。選んだほうはこの端末に覚えておく。
   */
  const [nameMode, setNameMode] = useState<NameMode>('once');
  useEffect(() => {
    try {
      const v = localStorage.getItem('rv-name-mode2');
      if (v === 'once' || v === 'every') setNameMode(v);
    } catch { /* 保存できない環境では既定のまま */ }
  }, []);
  const changeNameMode = (v: NameMode) => {
    setNameMode(v);
    try { localStorage.setItem('rv-name-mode2', v); } catch { /* 保存できなくても表示は変わる */ }
  };

  // 氏名の候補（利用者シート）。滅多に変わらないので起動時だけ読む。
  useEffect(() => {
    fetch('/api/master', { cache: 'no-store' })
      .then(r => r.json())
      .then(j => { if (j.error) setSetupError(j.error); else setPeople(j.people ?? []); })
      .catch(e => setSetupError(String(e)));
  }, []);

  const shiftMonth = useCallback((delta: number) => {
    const d = new Date(year, month - 1 + delta, 1);
    setYear(d.getFullYear());
    setMonth(d.getMonth() + 1);
  }, [year, month]);

  const isThisMonth = year === now.getFullYear() && month === now.getMonth() + 1;

  return (
    // チャートを少しでも広く見せたいので、上の帯は1行に収めて余白も詰める
    <div className="w-full px-2 py-1.5 mx-auto space-y-1.5">
      <div className="rsv-noprint bg-white rounded-xl shadow-sm border border-gray-100 px-3 py-1.5">
        {/* 左から タイトル → 月選び → その月の予約情報 の順に1行で並べる（現場の指定） */}
        <div className="flex items-center gap-x-5 gap-y-1 flex-wrap">
          <div className="flex items-baseline gap-2">
            <span className="text-lg">🛏</span>
            <h1 className="text-base font-bold text-gray-800">ショート予約台帳</h1>
          </div>
          {/* タブ。利用者タブは試験運用中に新しい利用者を足すための仮の入口。 */}
          <span className="inline-flex items-center rounded-lg bg-gray-100 p-0.5 text-sm">
            {([['ledger', '📅 予約台帳'], ['people', '👤 利用者']] as const).map(([v, label]) => (
              <button key={v} onClick={() => setTab(v)}
                className={`px-3 py-1 rounded-md font-semibold ${
                  tab === v ? 'bg-white shadow text-gray-800' : 'text-gray-500 hover:text-gray-700'}`}>
                {label}
              </button>
            ))}
          </span>
          {tab === 'ledger' && (<>
          <div className="flex items-center gap-1">
            <button onClick={() => shiftMonth(-1)} aria-label="前の月"
              className="px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700 font-bold hover:bg-gray-200">◀</button>
            <span className="px-2 font-bold text-gray-800 tabular-nums">{year}年{month}月</span>
            <button onClick={() => shiftMonth(1)} aria-label="次の月"
              className="px-2.5 py-1 rounded-lg bg-gray-100 text-gray-700 font-bold hover:bg-gray-200">▶</button>
            {!isThisMonth && (
              <button onClick={() => { setYear(now.getFullYear()); setMonth(now.getMonth() + 1); }}
                className="ml-1 px-2 py-0.5 text-xs text-sky-600 underline">今月へ</button>
            )}
          </div>
          {summary && (
            <div className="flex items-baseline gap-3 flex-wrap">
              <span className="text-sm text-gray-500 tabular-nums">
                確定 {summary.confirmed}件 ／ 仮予約 {summary.tentative}件
              </span>
              {summary.pct !== null && (
                <span className="text-sm font-bold text-indigo-700 tabular-nums"
                  title={`埋まっていた ${summary.used} 室日 ÷ ${summary.rooms}室 × ${summary.days}日 = ${summary.total} 室日`}>
                  稼働率 {summary.pct}%
                  <span className="ml-1 font-normal text-xs text-gray-400">（{summary.used}/{summary.total} 室日）</span>
                </span>
              )}
              {/* 当月利用者数。同じ人が月に何回使っても1名（印刷の見出しと同じ数え方）。 */}
              <span className="text-sm font-bold text-emerald-700 tabular-nums"
                title="この月に予約が入っている人の数。同じ人が何回使っても1名。確定・仮予約とも数え、キャンセル待ちは数えません。">
                当月利用者数 {summary.users}名
              </span>
            </div>
          )}
          {/* 表示方式。食事毎＝滞在する日すべてに氏名、予約毎＝1件に1回だけまとめて出す。 */}
          <span className="inline-flex items-center rounded-lg bg-gray-100 p-0.5 text-xs"
            title="チャートに氏名をどう出すか。食事毎は日ごとに縦で追うとき、予約毎は人ごとに横で見るときに向きます。">
            <span className="px-1.5 text-gray-500">表示方式</span>
            {([['every', '食事毎'], ['once', '予約毎']] as const).map(([v, label]) => (
              <button key={v} onClick={() => changeNameMode(v)}
                className={`px-2 py-1 rounded-md font-semibold ${
                  nameMode === v ? 'bg-white shadow text-gray-800' : 'text-gray-500 hover:text-gray-700'}`}>
                {label}
              </button>
            ))}
          </span>
          {/* 読み直し。押すと reloadKey が増えて、チャート側が読み直す。 */}
          <button onClick={() => setReloadKey(k => k + 1)}
            className="bg-gray-200 text-gray-700 rounded-lg px-2.5 py-1 text-sm font-semibold hover:bg-gray-300">🔄 更新</button>
          </>)}
        </div>
      </div>

      {setupError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          ⚠ {setupError}
        </div>
      ) : (
        <>
          <div className={tab === 'ledger' ? '' : 'hidden'}>
            <ReserveLedger year={year} month={month} people={people}
              nameMode={nameMode} reloadKey={reloadKey} onSummary={setSummary} />
          </div>
          {tab === 'people' && (
            <PeopleTab people={people} onSaved={p => setPeople(ps => ps.map(x => (x.name === p.name ? p : x)))} />
          )}
        </>
      )}
    </div>
  );
}
