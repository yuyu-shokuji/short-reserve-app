'use client';

// 予約台帳の本体。部屋×日付のマトリクス＋予約の追加/編集。
//
// 現場の手間に合わせて入れてあるもの：
//  ・予約の塊をドラッグ＆ドロップで動かせる（部屋替えと日付ずらしを1操作で）
//  ・入れ替え用の「仮置き」部屋（実在しないので空き部屋数には数えない）
//  ・期間を入れるとその場で空き部屋が分かる（部屋の選択肢に ○/× と、ふさいでいる人の名前）
//  ・同じ部屋の二重予約と、同じ人を同じ日に別の部屋へ入れる「逆ダブルブッキング」を保存前に知らせる
//  ・すでに入っている逆ダブルブッキングは表の中で赤く出す
//  ・期間の変更は ±1日ボタンでも（延長・短縮が多いため）

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Person } from './ReserveApp';
import { mealsFor, MEAL_KEYS, minutesOf, AM, PM, isAmPm, type MealKey } from '@/lib/meal-rule';
import { classifyOverlap } from '@/lib/overlap';
import { SOUTAI_KINDS, SOUTAI_LABEL, SOUTAI_ABBR, withAbbr, type SoutaiKind } from '@/lib/soutai';

interface Reservation {
  id: string;
  name: string;
  building: string;
  room: number;
  start: string;
  end: string;
  status: '仮予約' | '確定';
  inTime: string;          // 入所時間（初日）
  soutaiIn: SoutaiKind;    // 入所時の送迎
  outTime: string;         // 退所時間（最終日）
  soutaiOut: SoutaiKind;   // 退所時の送迎
  note: string;
  createdAt: string;
}

/**
 * 表に出す時刻。送迎あり以外は略号を前に付ける（FA／DS／他DS）。
 * 送迎は入所・退所で別なので、その向きのほうを見る。
 */
const timeLabel = (s: SoutaiKind, t: string) => withAbbr(s, t);
/**
 * 送迎の選択肢。送迎なしはあり得ないので、送迎あり／家族送迎(FA)／デイ送迎(DS)／他デイ送迎(他DS) の4択
 * （2026-10-30 現場の指定）。空（以前「なし」で入れたもの）のときだけ「未選択」が見える。
 */
function SoutaiOptions() {
  return (
    <>
      <option value="" disabled hidden>-- 未選択 --</option>
      {SOUTAI_KINDS.map(k => <option key={k} value={k}>{SOUTAI_LABEL[k]}</option>)}
    </>
  );
}

/**
 * 表のマスに出す時刻。略号（FA／DS／他DS）だけ少し小さくする。
 * ⚠️ 「他DS 09:00」は12pxのままだと幅54pxのマスちょうどになり、端が欠けるため。
 */
function TimeText({ text }: { text: string }) {
  const i = text.indexOf(' ');
  if (i < 0) return <span className="rv-time">{text}</span>;
  return <span className="rv-time"><span className="rv-abbr">{text.slice(0, i)}</span> {text.slice(i + 1)}</span>;
}

/** 一覧表で時刻のうしろに出す送迎の印。 */
function SoutaiBadge({ s }: { s: SoutaiKind }) {
  if (s === '送迎あり') return <span className="px-1 py-0.5 rounded bg-sky-100 text-sky-800">送迎</span>;
  if (SOUTAI_ABBR[s]) return <span className="px-1 py-0.5 rounded bg-slate-200 text-slate-700 font-bold">{SOUTAI_ABBR[s]}</span>;
  return null;
}
interface Room { building: string; room: number; disabled: boolean; staging: boolean; note: string; }
interface Conflict {
  kind: 'room' | 'handover' | 'person';
  other: Reservation;
  days: string[];
  detail?: { outName: string; outTime: string; inName: string; inTime: string; day: string };
}
interface Vacancy {
  building: string; room: number; free: boolean;
  takenBy?: { name: string; start: string; end: string; status: string }[];
}

/** 予約入力パネルの幅(px)。チャートの自動横ずらしもこの幅で計算する。 */
const PANEL_W = 400;
/**
 * この日以降に始まる予約は、入力パネルを左端に出す（2026-09-30 現場の案）。
 * 下旬は右に出すとどのみち隠れるので、左に出したほうがチャートを動かさずに済む。
 * 左に出すと部屋名の列は隠れるが、パネルの中に棟・部屋が出ているので困らない。
 */
const LEFT_PANEL_FROM_DAY = 20;
type PanelSide = 'left' | 'right';
// A3横（余白6mm）の印刷できる範囲。1mm = 96/25.4 px。
const PRINT_W = 1542, PRINT_H = 1077;
// A3縦（余白6mm）。半月ずつの印刷で使う。
const PRINT_W_P = 1077, PRINT_H_P = 1542;

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const pad2 = (n: number) => String(n).padStart(2, '0');
const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;
/** iso日付の n 日後 */
const isoPlus = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const x = new Date(y, m - 1, d + n);
  return isoOf(x.getFullYear(), x.getMonth() + 1, x.getDate());
};
// 食事管理アプリのショート全体一覧に合わせた列幅と食事行
const OV_W = { bld: 26, room: 34, meal: 22 };

/**
 * 「仮置き」の部屋は、画面では「キャンセル待ち」と呼ぶ（2026-10-30 現場の指定）。
 * ⚠️ スプレッドシートの棟名は「仮置き」のまま（予約シートの棟とつながっているので、名前を変えると切れる）。
 *    出すところだけ言い換える。
 */
const STAGING_SHEET_NAME = '仮置き';
const STAGING_LABEL = 'キャンセル待ち';
const bldLabel = (name: string) => (name === STAGING_SHEET_NAME ? STAGING_LABEL : name);
const DAY_MIN = 54;   // 日付列の最小幅(px)。これより狭くはせず横スクロールにする（食事管理アプリと同じ）
const MEAL_ROWS: { key: MealKey; label: string; tint: string }[] = [
  { key: 'asa',  label: '朝', tint: 'bg-amber-50' },
  { key: 'hiru', label: '昼', tint: 'bg-sky-50' },
  { key: 'yu',   label: '夕', tint: 'bg-indigo-50' },
];

const dowOf = (y: number, m: number, d: number) => WD[new Date(y, m - 1, d).getDay()];
/** 'YYYY-MM-DD' の曜日（予約の入力欄の横に出す。2026-11-30 現場の指定）。 */
const dowOfIso = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? dowOf(Number(m[1]), Number(m[2]), Number(m[3])) : '';
};
/** 曜日の札。土日は色を付けて、週末の入退所に気づけるようにする。 */
const DowTag = ({ iso }: { iso: string }) => {
  const w = dowOfIso(iso);
  if (!w) return null;
  const color = w === '日' ? 'text-red-600' : w === '土' ? 'text-blue-600' : 'text-gray-700';
  return <span className={`w-8 text-center text-sm font-bold ${color}`}>（{w}）</span>;
};
const dowColor = (w: string) => (w === '日' ? 'text-red-500' : w === '土' ? 'text-blue-500' : 'text-gray-500');
const dowBg = (w: string) => (w === '日' ? 'bg-red-50' : w === '土' ? 'bg-blue-50' : '');

/**
 * チャートに出す氏名は姓名の間の空白を詰める。
 * 隣のマスとの間隔が狭いので、空白があるとマスの切れ目と見間違える。
 * （データ・一覧・ツールチップは元の表記のまま）
 */
const tightName = (s: string) => String(s ?? '').replace(/[\s　]+/g, '');

/**
 * 列幅に収まる文字サイズ。1部屋3行（朝昼夕）にしたので氏名は1行で出す。
 * 食事管理アプリの全体一覧と同じ考え方＝列幅 ÷ 文字数。
 * 画面が広いほど列が広がり、自動的に文字も大きくなる。
 */
function fontPxFor(s: string, dayW: number): number {
  const n = Math.max(1, tightName(s).length);
  return Math.max(6, Math.min(12, Math.floor(dayW / n)));
}

const todayISO = () => {
  const d = new Date();
  return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

/** ISO日付に n 日足す */
function addDays(iso: string, n: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n);
  return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** 泊数（終了日 − 開始日） */
const nightsOf = (start: string, end: string) =>
  Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000);

const HOUR_OPTS = Array.from({ length: 24 }, (_, i) => pad2(i));
const MIN_OPTS = Array.from({ length: 12 }, (_, i) => pad2(i * 5));   // 00,05,…,55

/**
 * 時刻の入力欄。「時」と「分」のプルダウン2つに分ける。
 * type="time" だと分が1分刻みで出てしまい、現場では選びにくいため。
 * 分は5分刻み。時を選んだときに分が空なら 00 を入れる。
 * 時刻が決まっていないことが多いので、「時」の先頭で 午前／午後 も選べる（2026-10-30 現場の指定）。
 * 午前・午後のときは分の欄は使わない。
 */
function TimeSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const v = String(value ?? '').trim();
  const ampm = isAmPm(v);
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(v);
  const h = m ? pad2(Number(m[1])) : '';
  // シートに5分刻みでない値が入っていても、いちばん近い選択肢を出す
  const mi = m ? pad2(Math.min(55, Math.round(Number(m[2]) / 5) * 5)) : '';
  const sel = 'border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white';
  return (
    <span className="inline-flex items-center gap-1">
      <select value={ampm ? v : h} className={sel}
        onChange={e => {
          const x = e.target.value;
          onChange(!x ? '' : isAmPm(x) ? x : `${x}:${mi || '00'}`);
        }}>
        <option value="">--</option>
        <option value={AM}>{AM}</option>
        {/* 午後は 12 と 13 の間に置く（現場の指定。午後の時刻の並びの頭にあると探しやすい） */}
        {HOUR_OPTS.map(o => (
          <Fragment key={o}>
            {o === '13' && <option value={PM}>{PM}</option>}
            <option value={o}>{o}</option>
          </Fragment>
        ))}
      </select>
      <span className="text-gray-400">:</span>
      <select value={mi} disabled={!h} className={`${sel} ${h ? '' : 'opacity-40'}`}
        onChange={e => onChange(`${h}:${e.target.value}`)}>
        {!h && <option value="">--</option>}
        {MIN_OPTS.map(o => <option key={o} value={o}>{o}</option>)}
      </select>
    </span>
  );
}

/** 重なり1件ぶんの説明。保存前の確認と移動の確認で同じ文言を使う。 */
function ConflictLine({ c }: { c: Conflict }) {
  const span = `${mdOf(c.days[0])}〜${mdOf(c.days[c.days.length - 1])}`;
  if (c.kind === 'handover' && c.detail) {
    const d = c.detail;
    // 両方とも「何時何分」で入っているのに出ているなら、本当に合っていない。
    // どちらかが空や 午前／午後 だけなら、前後が決められないだけ。
    const unknown = minutesOf(d.outTime) === null || minutesOf(d.inTime) === null;
    return (
      <>
        <b className={unknown ? 'text-amber-800' : 'text-red-700'}>
          {unknown ? '入れ替わりの時刻が確かめられません' : '入れ替わりの時刻が合いません'}
        </b>
        ：{mdOf(d.day)} に <b>{d.outName}</b> さんが退所 {d.outTime || '（時刻未入力）'}、
        <b>{d.inName}</b> さんが入所 {d.inTime || '（時刻未入力）'}
        {unknown ? '（何時何分まで入れると判定できます）' : '（前の人が出る前に次の人が入ります）'}
      </>
    );
  }
  if (c.kind === 'room') {
    return <>同じ部屋（{bldLabel(c.other.building)}{pad2(c.other.room)}号）に <b>{c.other.name}</b> さんの{c.other.status}：{span}</>;
  }
  return <><b className="text-red-700">同じ人を別の部屋にも</b>：{c.other.name} さんは {bldLabel(c.other.building)}{pad2(c.other.room)}号 にも{c.other.status}（{span}）</>;
}

const mdOf = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${Number(m[2])}/${Number(m[3])}` : iso;
};

interface FormState {
  id: string;            // '' = 新規
  name: string;
  building: string;
  room: number;
  start: string;
  end: string;
  status: '仮予約' | '確定';
  inTime: string;
  soutaiIn: SoutaiKind;
  outTime: string;
  soutaiOut: SoutaiKind;
  note: string;
}

/** ドラッグ中の塊と、つかんだ日（表の何列目か） */
interface DragState { rv: Reservation; grabIdx: number; }
/** ドロップ先のプレビュー（この部屋のこの期間に入る） */
interface DropPreview { building: string; room: number; start: string; end: string; }
/** 書こうとしたら重なりが見つかったときの確認（移動・削除の取り消しで共用） */
interface AskState { title: string; conflicts: Conflict[]; confirmLabel: string; onConfirm: () => void; }

/** 削除ログの1行 */
interface TrashEntry {
  deletedAt: string; undone: string;
  id: string; name: string; building: string; room: number;
  start: string; end: string; status: '仮予約' | '確定';
  inTime: string; soutaiIn: SoutaiKind; outTime: string; soutaiOut: SoutaiKind; note: string;
}

/**
 * チャートの表示方式（上の帯で切り替える）。
 *   every … 食事毎。滞在している日すべてのマスに氏名を出す
 *   once  … 予約毎。1件の予約に1回だけ、まとめて大きく出す（既定）
 */
export type NameMode = 'every' | 'once';

/** 上の帯に出す集計。件数と稼働率はここで数えているので、親へ渡して1行に並べる。 */
export interface LedgerSummary {
  confirmed: number; tentative: number;
  pct: number | null; used: number; total: number;
  rooms: number; days: number;
  users: number;   // 当月利用者数（同じ人は1名・キャンセル待ちは除く）
}

interface Props {
  year: number; month: number; people: Person[];
  nameMode: NameMode;
  /** 上の帯の「更新」を押すと増える。増えたら読み直す。 */
  reloadKey?: number;
  onSummary?: (s: LedgerSummary | null) => void;
}

export default function ReserveLedger({ year, month, people, nameMode, reloadKey, onSummary }: Props) {
  const [rows, setRows] = useState<Reservation[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [daysInMonth, setDaysInMonth] = useState(new Date(year, month, 0).getDate());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState<FormState | null>(null);
  // パネルを左右どちらに出すか。開いたときに決めて、日付を直している間は動かさない。
  const [panelSide, setPanelSide] = useState<PanelSide>('right');
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [vacancy, setVacancy] = useState<{ vacancies: Vacancy[]; freeCount: number } | null>(null);
  const [vacLoading, setVacLoading] = useState(false);

  // ドラッグ＆ドロップ
  const [drag, setDrag] = useState<DragState | null>(null);
  const [preview, setPreview] = useState<DropPreview | null>(null);
  const [ask, setAsk] = useState<AskState | null>(null);
  // 直前の1回だけ戻せるようにする（掴み間違い・消し間違いの取り消し）
  const [lastMove, setLastMove] = useState<{ id: string; name: string; building: string; room: number; start: string; end: string } | null>(null);
  const [lastDelete, setLastDelete] = useState<Reservation | null>(null);
  // 削除ログ（消した予約の履歴）。開いたときだけ読む。
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[] | null>(null);
  // お知らせの行の「入れ替わりの時刻が合わない」を押したときに、一覧を浮かせて出す
  const [clashOpen, setClashOpen] = useState(false);

  // 右端の入力パネルは Esc でも閉じられる
  useEffect(() => {
    if (!form) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) { setForm(null); setConflicts(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [form, busy]);

  /**
   * 印刷は台帳（A3横）と予約一覧（A4縦）で紙が違うので、ボタンも別にして押したほうだけ刷る。
   * 用紙の指定は CSS の @page で、状態が画面に反映されてから印刷を呼ぶ必要がある（nonce で1拍おく）。
   */
  // half … 一覧表を半月ずつ（1〜15日／16日〜）A3縦2枚で刷る。文字を大きくするため（2026-11-28 現場の要望）。
  // names … その月の利用者の氏名だけを A4縦で（同じ人は1回だけ。2026-11-28 現場の要望）。
  type PrintWhat = 'chart' | 'half' | 'list' | 'names';
  const [printWhat, setPrintWhat] = useState<PrintWhat>('chart');
  const [printNonce, setPrintNonce] = useState(0);
  const doPrint = (what: PrintWhat) => { setPrintWhat(what); setPrintNonce(n => n + 1); };
  useEffect(() => {
    if (!printNonce) return;
    const t = setTimeout(() => window.print(), 80);
    return () => clearTimeout(t);
  }, [printNonce]);

  // 表を置ける幅（列幅を画面いっぱいに広げるため。食事管理アプリの全体一覧と同じ）
  const bodyRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<HTMLTableElement>(null);
  const [availW, setAvailW] = useState(0);
  // 表の高さ（部屋数で決まる。日数を減らしても縮まない）。A3に収める縮小率を出すのに使う。
  const [chartH, setChartH] = useState(0);
  useEffect(() => {
    const measure = () => {
      if (bodyRef.current) setAvailW(bodyRef.current.clientWidth);
      if (chartRef.current) setChartH(chartRef.current.offsetHeight);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });

  const load = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(''); }
    try {
      const res = await fetch(`/api/reserve?year=${year}&month=${month}`, { cache: 'no-store' });
      const j = await res.json();
      if (j.error) throw new Error(j.error);
      setRows(j.reservations ?? []);
      setRooms(j.rooms ?? []);
      setDaysInMonth(j.daysInMonth);
    } catch (e: any) {
      if (silent) setMsg(`⚠ 更新に失敗：${e.message || '読み込み失敗'}`);
      else setError(e.message || '読み込み失敗');
    } finally { if (!silent) setLoading(false); }
  }, [year, month]);

  // 月が変わったとき、および上の帯の「更新」を押したとき（reloadKey が増える）に読み直す
  useEffect(() => {
    setForm(null); setConflicts(null); setMsg(''); setAsk(null); setLastMove(null); setLastDelete(null);
    load();
  }, [load, reloadKey]);

  // 建物ごとの部屋（部屋シートの並びを尊重する）。仮置きは最後にまとまる。
  const buildings = useMemo(() => {
    const out: { name: string; staging: boolean; rooms: Room[] }[] = [];
    for (const r of rooms) {
      let g = out.find(x => x.name === r.building);
      if (!g) { g = { name: r.building, staging: r.staging, rooms: [] }; out.push(g); }
      g.rooms.push(r);
    }
    return out;
  }, [rooms]);

  // 部屋×日付の割り当て。1マスに複数入るのは同じ部屋の二重予約。
  const grid = useMemo(() => {
    const map = new Map<string, Reservation[][]>();
    for (const r of rooms) map.set(`${r.building}-${r.room}`, Array.from({ length: daysInMonth }, () => [] as Reservation[]));
    for (const rv of rows) {
      const cells = map.get(`${rv.building}-${rv.room}`);
      if (!cells) continue;
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = isoOf(year, month, d);
        if (iso >= rv.start && iso <= rv.end) cells[d - 1].push(rv);
      }
    }
    return map;
  }, [rows, rooms, daysInMonth, year, month]);

  /**
   * 部屋×日付×食事のマス目。
   * eaters = その食事を食べる人（入退所の時刻から lib/meal-rule.ts が決める）。
   * 食事の無いマスは空。その時間帯その部屋は空いていて次の人を受け入れられるため、
   * 在室していても名前は出さない（枠もそのぶん欠ける）。
   * time   = そのマスに出す入退所時刻。名前が入らないマスにだけ置く。
   */
  interface MealCell {
    eaters: Reservation[];
    time?: string; timeOf?: Reservation;
    /** 入所の時刻か退所の時刻か。マスの中で寄せる向きを変えて、どの塊のものか分かるようにする。 */
    timeKind?: 'in' | 'out';
    /** 空きマスが無くて、名前と同じマスに時刻を並べる場合（夕食まで食べて退所するときなど） */
    timeWithName?: boolean;
    /**
     * 氏名を出すマス。塊ごとに1つだけ決めて、そこにまとめて大きく出す。
     * offCells は塊の中心とこのマスの中心のずれ（マス数）。偶数日数の塊で半マスずれるぶんを補正する。
     */
    label?: { rv: Reservation; runLen: number; offCells: number };
  }
  const mealGrid = useMemo(() => {
    const map = new Map<string, MealCell[][]>();
    for (const r of rooms) {
      const key = `${r.building}-${r.room}`;
      const cells = grid.get(key) ?? [];
      const days: MealCell[][] = Array.from({ length: daysInMonth }, (_, i) => {
        const iso = isoOf(year, month, i + 1);
        const list = cells[i] ?? [];
        const out: MealCell[] = MEAL_KEYS.map(mk => ({ eaters: list.filter(rv => mealsFor(rv, iso)[mk]) }));

        // 入所時刻は最初の食事の1つ上の行、退所時刻は最後の食事の1つ下の行に置く。
        // ちょうど食事が無くて空いている行なので、名前とぶつからない。
        // 空きマスがあればそこへ。無ければ（例：夕食まで食べて退所する日）
        // 端の食事マスに名前と並べて出す。出し損ねると時刻がどこにも出なくなるため。
        const putTime = (rv: Reservation, text: string, prefer: number, fallback: number, kind: 'in' | 'out') => {
          if (prefer >= 0 && prefer < MEAL_KEYS.length && !out[prefer].eaters.length && !out[prefer].time) {
            out[prefer].time = text; out[prefer].timeOf = rv; out[prefer].timeKind = kind; return;
          }
          if (fallback >= 0 && fallback < MEAL_KEYS.length && !out[fallback].time) {
            out[fallback].time = text; out[fallback].timeOf = rv; out[fallback].timeKind = kind;
            out[fallback].timeWithName = true;
          }
        };
        for (const rv of list) {
          const m = mealsFor(rv, iso);
          const eaten = MEAL_KEYS.map((k, mi) => (m[k] ? mi : -1)).filter(x => x >= 0);
          if (iso === rv.start && rv.inTime) {
            const first = eaten.length ? eaten[0] : MEAL_KEYS.length - 1;
            putTime(rv, timeLabel(rv.soutaiIn, rv.inTime), first - 1, first, 'in');
          }
          if (iso === rv.end && rv.outTime) {
            const last = eaten.length ? eaten[eaten.length - 1] : 0;
            putTime(rv, timeLabel(rv.soutaiOut, rv.outTime), last + 1, last, 'out');
          }
        }
        return out;
      });

      map.set(key, days);
    }
    return map;
  }, [grid, rooms, daysInMonth, year, month]);

  /**
   * 予約毎の表示で氏名を出すマス。lo〜hi（日の番号、0始まり）の範囲だけを見て決める。
   * ⚠️ 半月ずつの印刷では、月の途中で切れた塊にもそれぞれの紙で名前を出したいので、
   *    範囲ごとに置き直す（1か月ぶんの位置のままだと、名前がもう片方の紙に行ってしまう）。
   */
  type Label = NonNullable<MealCell['label']>;
  const labelsOf = (days: MealCell[][], lo: number, hi: number): (Label | undefined)[][] => {
    const out: (Label | undefined)[][] = days.map(d => d.map(() => undefined));
    // 予約毎の表示では氏名は1回だけ。行ごとに連続している範囲を拾い、
    // 昼 → 夕 → 朝 の順でいちばん長い行を選んで、その真ん中のマスに出す。
    // 名前の繰り返しが消えるぶん、文字を大きくできる。
    const runs = new Map<string, { rv: Reservation; row: number; s: number; e: number }[]>();
    for (let mi = 0; mi < MEAL_KEYS.length; mi++) {
      let i = lo;
      while (i <= hi) {
        const rv = days[i][mi].eaters[0];
        if (!rv) { i++; continue; }
        let j = i;
        while (j + 1 <= hi && days[j + 1][mi].eaters[0]?.id === rv.id) j++;
        if (!runs.has(rv.id)) runs.set(rv.id, []);
        runs.get(rv.id)!.push({ rv, row: mi, s: i, e: j });
        i = j + 1;
      }
    }
    type Run = { rv: Reservation; row: number; s: number; e: number };
    /** 上下に隣り合って重なっていれば、同じひとかたまり。斜めだけの接触はつながりと見ない。 */
    const touches = (a: Run, b: Run) => Math.abs(a.row - b.row) === 1 && a.s <= b.e && b.s <= a.e;
    for (const seen of runs.values()) {
      // 同じ予約でも、食事の無い時間帯で分断されて離れ小島になることがある。
      // 例）1泊2日で16:00入所・09:00退所＝初日の夕と二日目の朝だけ。斜めに離れて枠が2つに割れ、
      //     別の予約に見えてしまう。そこで予約毎の表示は、離れたかたまりごとに1回出す。
      const groups: Run[][] = [];
      const taken = new Array(seen.length).fill(false);
      for (let i = 0; i < seen.length; i++) {
        if (taken[i]) continue;
        const g = [seen[i]];
        taken[i] = true;
        for (let k = 0; k < g.length; k++) {
          for (let j = 0; j < seen.length; j++) {
            if (!taken[j] && touches(g[k], seen[j])) { taken[j] = true; g.push(seen[j]); }
          }
        }
        groups.push(g);
      }

      for (const g of groups) {
        let best: Run | undefined;
        for (const pref of [1, 2, 0]) {                       // 昼・夕・朝
          const cand = g.filter(x => x.row === pref).sort((a, b) => (b.e - b.s) - (a.e - a.s))[0];
          if (cand) { best = cand; break; }
        }
        if (!best) continue;
        const mid = Math.floor((best.s + best.e) / 2);
        out[mid][best.row] = {
          rv: best.rv, runLen: best.e - best.s + 1,
          offCells: (best.s + best.e) / 2 - mid,
        };
      }
    }
    return out;
  };

  /** 氏名を出すマス。画面（1か月）と、半月印刷の前半（1〜15日）・後半（16日〜）。 */
  const labelGrids = useMemo(() => {
    const mk = (lo: number, hi: number) =>
      new Map([...mealGrid].map(([k, days]) => [k, labelsOf(days, lo, hi)] as const));
    return { full: mk(0, daysInMonth - 1), h1: mk(0, Math.min(14, daysInMonth - 1)), h2: mk(15, daysInMonth - 1) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mealGrid, daysInMonth]);

  /** そのマスで食事をする人。塊の枠はこれを基準に描くので、食事の無いマスは枠から外れる。 */
  const occAt = useCallback((roomKey: string, dayIdx: number, mealIdx: number): Reservation | undefined =>
    mealGrid.get(roomKey)?.[dayIdx]?.[mealIdx]?.eaters[0], [mealGrid]);

  /**
   * 時刻が合わない同日交代。
   * 例）さくら01 を 11:00 に退所する人がいる日に、10:00 入所の人を入れると重なる。
   * 食事は 朝＝前の人／昼夕＝次の人 と分かれてしまうので食事のマスだけでは気づけない。
   * 部屋＋日付で持ち、その日の3行すべてを赤くする。
   */
  const timeClash = useMemo(() => {
    const byRoom = new Map<string, Reservation[]>();
    for (const rv of rows) {
      const k = `${rv.building}-${rv.room}`;
      if (!byRoom.has(k)) byRoom.set(k, []);
      byRoom.get(k)!.push(rv);
    }
    const bad = new Map<string, { day: string; outName: string; outTime: string; inName: string; inTime: string; unknown: boolean }>();
    for (const [k, list] of byRoom) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const res = classifyOverlap(list[i], list[j]);
          if (res.kind !== 'handover-clash' && res.kind !== 'handover-unknown') continue;
          const h = res.handover!;
          bad.set(`${k}|${h.day}`, {
            day: h.day,
            outName: (h.out as Reservation).name, outTime: h.outTime,
            inName: (h.in as Reservation).name, inTime: h.inTime,
            unknown: res.kind === 'handover-unknown',
          });
        }
      }
    }
    return bad;
  }, [rows]);

  // 逆ダブルブッキング：同じ人が同じ日に2部屋以上に入っているマス
  const doubleBooked = useMemo(() => {
    const perDay = new Map<string, Set<string>>();
    for (const rv of rows) {
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = isoOf(year, month, d);
        if (iso < rv.start || iso > rv.end) continue;
        const k = `${rv.name}|${iso}`;
        if (!perDay.has(k)) perDay.set(k, new Set());
        perDay.get(k)!.add(`${rv.building}-${rv.room}`);
      }
    }
    const bad = new Set<string>();
    for (const [k, set] of perDay) if (set.size > 1) bad.add(k);
    return bad;
  }, [rows, daysInMonth, year, month]);

  /** 実在する部屋（仮置きと「使用しない」を除く）。稼働率と空き数の分母。 */
  const realRooms = useMemo(() => rooms.filter(r => !r.disabled && !r.staging), [rooms]);

  // その日に空いている部屋数（仮置きは実在しないので数えない）
  const vacantPerDay = useMemo(() => Array.from({ length: daysInMonth }, (_, i) =>
    realRooms.reduce((n, r) => n + ((grid.get(`${r.building}-${r.room}`)?.[i]?.length ?? 0) ? 0 : 1), 0)),
    [grid, realRooms, daysInMonth]);

  /** 棟ごとの利用者数（その日その棟にいる人の数）。1部屋に2人重なっていれば2人と数える。 */
  const countsPerBuilding = useMemo(() => {
    const out = new Map<string, number[]>();
    for (const b of buildings) {
      if (b.staging) continue;
      out.set(b.name, Array.from({ length: daysInMonth }, (_, i) => {
        const names = new Set<string>();
        for (const rm of b.rooms) {
          if (rm.disabled) continue;
          for (const rv of grid.get(`${b.name}-${rm.room}`)?.[i] ?? []) names.add(rv.name);
        }
        return names.size;
      }));
    }
    return out;
  }, [buildings, grid, daysInMonth]);

  /**
   * 稼働率＝（埋まっていた部屋×日）÷（部屋数×日数）。
   * 例：30日の月で10日だけ全室満室、残り20日が全室空きなら 10/30 = 33%。
   */
  const occupancy = useMemo(() => {
    const total = realRooms.length * daysInMonth;
    if (!total) return null;
    const used = vacantPerDay.reduce((n, v) => n + (realRooms.length - v), 0);
    return { used, total, pct: Math.round((used / total) * 100) };
  }, [realRooms, daysInMonth, vacantPerDay]);

  /**
   * 当月利用者数（2026-11-09 現場の指定）。その月にかかる予約の氏名の数。
   * 同じ人が月に何回使っても1名（例：11/2〜5 と 11/20〜25 の人も1名）。氏名の空白の違いは無視する。
   * 確定・仮予約は両方数え、キャンセル待ち（シート上の仮置き）はまだ利用していないので数えない。
   */
  const userCount = useMemo(() => {
    const waiting = new Set(rooms.filter(r => r.staging).map(r => r.building));
    return new Set(rows.filter(r => !waiting.has(r.building)).map(r => r.name.replace(/[\s　]+/g, ''))).size;
  }, [rows, rooms]);

  // ── 期間を入れたら空き部屋を調べる（問い合わせ中にすぐ答えるため） ──
  useEffect(() => {
    if (!form?.start || !form?.end || form.end < form.start) { setVacancy(null); return; }
    let alive = true;
    setVacLoading(true);
    const t = setTimeout(async () => {
      try {
        const q = new URLSearchParams({ start: form.start, end: form.end });
        if (form.id) q.set('excludeId', form.id);
        const j = await (await fetch(`/api/vacancy?${q}`, { cache: 'no-store' })).json();
        if (alive) setVacancy(j.error ? null : j);
      } catch { if (alive) setVacancy(null); }
      finally { if (alive) setVacLoading(false); }
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [form?.start, form?.end, form?.id]);

  const vacOf = (building: string, room: number) =>
    vacancy?.vacancies.find(v => v.building === building && v.room === room);

  /** 始まりの日（前の月から続く予約は1日扱い）で、パネルを出す側を決める。 */
  const sideFor = (start: string): PanelSide => {
    const first = isoOf(year, month, 1);
    const d = start < first ? 1 : Number(start.slice(8));
    return d >= LEFT_PANEL_FROM_DAY ? 'left' : 'right';
  };

  const openNew = (building: string, room: number, iso: string) => {
    setPanelSide(sideFor(iso));
    setForm({
      id: '', name: '', building, room, start: iso, end: iso,
      // 時刻の既定値。決まっていないことが多いので 入所＝午前・退所＝午後（2026-10-30 現場の指定）。
      // 送迎は4択（lib/soutai.ts）。いちばん多い「送迎あり」を既定にする。
      status: '仮予約', inTime: AM, soutaiIn: '送迎あり', outTime: PM, soutaiOut: '送迎あり', note: '',
    });
    setConflicts(null); setMsg('');
  };
  const openEdit = (rv: Reservation) => {
    setPanelSide(sideFor(rv.start));
    setForm({
      id: rv.id, name: rv.name, building: rv.building, room: rv.room,
      start: rv.start, end: rv.end, status: rv.status,
      inTime: rv.inTime, soutaiIn: rv.soutaiIn, outTime: rv.outTime, soutaiOut: rv.soutaiOut, note: rv.note,
    });
    setConflicts(null); setMsg('');
  };

  const patch = (p: Partial<FormState>) => setForm(f => (f ? { ...f, ...p } : f));

  /**
   * 食事管理アプリへの書き出し結果を、お知らせの行に足す文。
   * 予約は保存できていても、締切（今日から2日後より前）の日は書き出さないので、それをはっきり知らせる。
   */
  const mealNote = (meal: any, name?: string): string => {
    if (!meal || meal.skipped) return '';
    if (meal.error) return `　⚠ 食事管理アプリへの反映に失敗しました（${meal.error}）。「🍽 食事管理へ反映」でやり直してください`;
    const parts: string[] = [];
    if (meal.warnings?.length) {
      const days = [...new Set((meal.warnings as { day: string }[]).map(w => mdOf(w.day)))].join('・');
      parts.push(`⚠ 締切を過ぎた日（${days}）は食事管理アプリに反映していません。食事管理アプリで直してください`);
    }
    if (name && meal.unknownNames?.includes(name)) parts.push('※食事管理アプリのショート名簿に無い名前です');
    if (!parts.length && meal.months?.some((m: any) => m.changed > 0)) parts.push('（食事管理アプリへ反映ずみ）');
    return parts.length ? '　' + parts.join('　') : '';
  };

  /** 手動の書き出し（自動で失敗したときのやり直し・初回用）。 */
  const syncMealsNow = async () => {
    setBusy(true); setMsg('');
    try {
      const j = await (await fetch('/api/meal-sync', { method: 'POST' })).json();
      if (j.error) throw new Error(j.error);
      if (j.skipped) { setMsg(`ℹ ${j.skipped}`); return; }
      const n = (j.months ?? []).reduce((a: number, m: any) => a + m.changed, 0);
      setMsg(`🍽 食事管理アプリへ反映しました（${(j.months ?? []).map((m: any) => m.ym).join('・') || '対象の月なし'}：${n}部屋日を更新）${mealNote({ ...j, months: [] })}`);
    } catch (e: any) { setMsg(`⚠ 食事管理アプリへの反映に失敗：${e.message}`); } finally { setBusy(false); }
  };

  const doSave = async (force = false) => {
    if (!form) return;
    // 送迎なしはあり得ない。以前「なし」で入れた予約は、直すときに選んでもらう。
    if (!form.soutaiIn || !form.soutaiOut) {
      setError(`${!form.soutaiIn ? '入所' : '退所'}の送迎を選んでください`);
      return;
    }
    setError('');
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/reserve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, id: form.id || undefined, force }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? '保存エラー');
      if (j.conflict) { setConflicts(j.conflicts); return; }
      const label = `${form.name} さん（${bldLabel(form.building)}${pad2(form.room)}号 ${form.start}〜${form.end}・${form.status}）`;
      const savedName = form.name.trim();
      setConflicts(null); setForm(null);
      await load(true);
      setMsg(`✓ ${label} を保存しました${mealNote(j.meal, savedName)}`);
    } catch (e: any) { setMsg(`⚠ ${e.message}`); } finally { setBusy(false); }
  };

  const doDelete = async () => {
    if (!form?.id) return;
    if (!window.confirm(`${form.name} さん（${bldLabel(form.building)}${pad2(form.room)}号 ${form.start}〜${form.end}）の予約を削除します。よろしいですか？\n（消したあと「↩ 削除を取り消す」で戻せます）`)) return;
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/reserve', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: form.id }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? '削除エラー');
      setForm(null); setConflicts(null);
      setLastDelete(j.removed ?? null);   // 取り消せるように消した中身を覚えておく
      await load(true);
      setMsg(`✓ ${j.removed?.name ?? ''} さんの予約を削除しました（取り消せます）${mealNote(j.meal)}`);
    } catch (e: any) { setMsg(`⚠ ${e.message}`); } finally { setBusy(false); }
  };

  const loadTrash = useCallback(async () => {
    try {
      const j = await (await fetch('/api/trash', { cache: 'no-store' })).json();
      setTrash(j.entries ?? []);
    } catch { setTrash([]); }
  }, []);

  /**
   * 消した予約を戻す。消したときと同じIDで作り直すので、消す前と同じ1行に戻る。
   * 引数なし＝直前の削除、entry あり＝削除ログから選んだもの。
   */
  const restoreDeleted = async (force = false, entry?: TrashEntry) => {
    const rv: Reservation | TrashEntry | null = entry ?? lastDelete;
    if (!rv) return;
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/reserve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...rv, restore: true, force }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? '取り消しエラー');
      if (j.conflict) {
        setAsk({
          title: `${rv.name} さん（${bldLabel(rv.building)}${pad2(rv.room)}号 ${mdOf(rv.start)}〜${mdOf(rv.end)}）を戻すと重なります（まだ戻していません）`,
          conflicts: j.conflicts, confirmLabel: '重なったまま戻す',
          onConfirm: () => restoreDeleted(true, entry),
        });
        return;
      }
      setAsk(null);
      if (!entry) setLastDelete(null);
      await load(true);
      if (trashOpen) await loadTrash();
      setMsg(`↩ ${rv.name} さん（${bldLabel(rv.building)}${pad2(rv.room)}号 ${mdOf(rv.start)}〜${mdOf(rv.end)}）の削除を取り消しました${mealNote(j.meal)}`);
    } catch (e: any) { setMsg(`⚠ ${e.message}`); } finally { setBusy(false); }
  };

  // ── 塊の移動（ドラッグ＆ドロップと「戻す」から呼ぶ） ─────────────────

  /**
   * 予約1件を別の部屋・別の期間へ移す。氏名や送迎などはそのまま持っていく。
   * force でないときは重なりを確認して、返事をもらってから書く。
   */
  const moveReservation = async (
    rv: Reservation, building: string, room: number, start: string, end: string,
    opts?: { force?: boolean; undo?: boolean },
  ) => {
    setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/reserve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: rv.id, name: rv.name, building, room, start, end, status: rv.status,
          inTime: rv.inTime, soutaiIn: rv.soutaiIn, outTime: rv.outTime, soutaiOut: rv.soutaiOut, note: rv.note,
          force: !!opts?.force,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? '移動エラー');
      if (j.conflict) {
        setAsk({
          title: `${rv.name} さんを ${bldLabel(building)}${pad2(room)}号 ${mdOf(start)}〜${mdOf(end)} へ移すと重なります（まだ動かしていません）`,
          conflicts: j.conflicts, confirmLabel: '重なったまま移す',
          onConfirm: () => moveReservation(rv, building, room, start, end, { force: true }),
        });
        return;
      }
      setAsk(null);
      // 戻した直後にまた「戻す」が出ると混乱するので、undo のときは覚えない
      setLastMove(opts?.undo ? null
        : { id: rv.id, name: rv.name, building: rv.building, room: rv.room, start: rv.start, end: rv.end });
      await load(true);
      setMsg((opts?.undo
        ? `↩ ${rv.name} さんを ${bldLabel(building)}${pad2(room)}号 ${mdOf(start)}〜${mdOf(end)} に戻しました`
        : `✓ ${rv.name} さんを ${bldLabel(building)}${pad2(room)}号 ${mdOf(start)}〜${mdOf(end)} へ移しました`) + mealNote(j.meal));
    } catch (e: any) { setMsg(`⚠ ${e.message}`); } finally { setBusy(false); }
  };

  const doUndoMove = async () => {
    if (!lastMove) return;
    const cur = rows.find(r => r.id === lastMove.id);
    if (!cur) { setMsg('⚠ 戻せませんでした：その予約が見つかりません'); setLastMove(null); return; }
    await moveReservation(cur, lastMove.building, lastMove.room, lastMove.start, lastMove.end, { undo: true });
  };

  // ── ドラッグ＆ドロップ ───────────────────────────────────────────────

  const clearDrag = () => { setDrag(null); setPreview(null); };

  const onDragStart = (e: React.DragEvent, rv: Reservation, idx: number) => {
    if (busy) { e.preventDefault(); return; }
    setDrag({ rv, grabIdx: idx });
    setAsk(null);
    e.dataTransfer.effectAllowed = 'move';
    // Firefox はデータを入れないとドラッグが始まらない
    e.dataTransfer.setData('text/plain', rv.id);
  };

  /** つかんだ日から何日ずれたか → 塊ごと同じ日数だけ動かす */
  const shifted = (d: DragState, idx: number) => {
    const delta = idx - d.grabIdx;
    return { start: addDays(d.rv.start, delta), end: addDays(d.rv.end, delta), delta };
  };

  const onDragOver = (e: React.DragEvent, building: string, room: number, idx: number) => {
    if (!drag) return;
    e.preventDefault();                       // これが無いとドロップできない
    e.dataTransfer.dropEffect = 'move';
    const { start, end } = shifted(drag, idx);
    if (preview && preview.building === building && preview.room === room && preview.start === start) return;
    setPreview({ building, room, start, end });
  };

  const onDrop = (e: React.DragEvent, building: string, room: number, idx: number) => {
    e.preventDefault();
    if (!drag) return;
    const { rv } = drag;
    const { start, end, delta } = shifted(drag, idx);
    clearDrag();
    if (building === rv.building && room === rv.room && delta === 0) return;   // 動いていない
    moveReservation(rv, building, room, start, end);
  };

  const nameKnown = !form?.name.trim() || people.some(p => p.name === form.name.trim());
  // 出す日付（1始まりの日）。マス目そのものは月ぜんぶ持っているので、ここは「どこを見せるか」だけ。
  const dates = Array.from({ length: daysInMonth }, (_, i) => i + 1);
  const today = todayISO();
  const formNights = form ? nightsOf(form.start, form.end) : 0;
  const freeList = vacancy?.vacancies.filter(v => v.free) ?? [];

  // 日付列の幅＝画面の空き幅を日数で割って広げる（狭い画面では DAY_MIN で横スクロール）
  const fixedW = OV_W.bld + OV_W.room + OV_W.meal;
  const dayW = Math.max(DAY_MIN, Math.floor(((availW || 0) - fixedW) / (dates.length || 1)) || 0);

  /**
   * 右端パネルを開いたとき（別の予約に切り替えたとき・日付を変えたときも）、
   * その予約がパネルに隠れない位置までチャートを横にずらす（2026-09-30 現場の要望）。
   * ・すでに見えていれば動かさない（必要なぶんだけ動かす）
   * ・予約が長くて入りきらないときは、始まりの日が見えるほうを優先する
   * ・上下には動かさない（「チャートを上下に動かさない」の決まりどおり）
   */
  const panelKey = form ? `${form.id ?? ''}|${form.start}|${form.end}` : '';
  useEffect(() => {
    if (!form) return;
    const box = bodyRef.current;
    if (!box) return;
    const first = isoOf(year, month, 1), last = isoOf(year, month, daysInMonth);
    if (form.end < first || form.start > last) return;          // この月にかかっていない
    const sDay = form.start < first ? 1 : Number(form.start.slice(8));
    const eDay = form.end > last ? daysInMonth : Number(form.end.slice(8));

    // 表の中での位置（左の固定列の右から日付が並ぶ）
    const spanL = fixedW + (sDay - 1) * dayW;
    const spanR = fixedW + eDay * dayW;
    // 箱の中で、日付が見えている範囲 [left, right]。
    //   右パネル … 固定列の右から、パネルの左まで
    //   左パネル … パネルの右（固定列より右）から、箱の右端まで
    const rect = box.getBoundingClientRect();
    const GAP = 12;                                              // パネルの縁にぴったり付けない
    const left = panelSide === 'left' ? Math.max(fixedW, PANEL_W - rect.left + GAP) : fixedW;
    const right = panelSide === 'left'
      ? box.clientWidth
      : Math.min(rect.right, window.innerWidth - PANEL_W) - rect.left - GAP;
    if (right - left < dayW) return;                             // 画面が狭すぎてずらしても意味がない

    let target = box.scrollLeft;
    if (spanR - spanL <= right - left) {
      // 見える範囲に丸ごと入る長さ → 入りきるように必要なぶんだけ動かす
      if (spanR - target > right) target = spanR - right;
      if (spanL - target < left) target = spanL - left;
    } else {
      // 長くて入りきらない → 始まりの日が見えていればそのまま。隠れているときだけ左端へ寄せる
      const startL = spanL - target;
      if (startL < left || startL + dayW > right) target = spanL - left;
    }
    target = Math.max(0, Math.round(target));
    if (Math.abs(target - box.scrollLeft) <= 1) return;
    const from = box.scrollLeft;
    box.scrollTo({ left: target, behavior: 'smooth' });
    // ⚠️ なめらかな動きは、画面が描かれていない状態（裏に回ったタブなど）だと始まらないことがある。
    //    少し待って「まったく動いていない」ときだけ、その位置へ直接移す。
    //    動き始めていれば任せる（途中で割り込むとカクッと止まるし、手で動かした分も打ち消してしまう）。
    const t = window.setTimeout(() => {
      if (Math.abs(box.scrollLeft - from) <= 2) box.scrollLeft = target;
    }, 600);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKey, panelSide, dayW, year, month, daysInMonth]);

  /**
   * 下の一覧はあいうえお順（利用者シートのふりがな）。
   * ふりがなが無い人は末尾にまわし、そのなかは氏名の読み順。
   * 同じ人が複数回いる場合は期間の早い順。
   */
  const furiOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of people) m.set(p.name, p.furi);
    return m;
  }, [people]);

  const listRows = useMemo(() => [...rows].sort((a, b) => {
    const fa = furiOf.get(a.name) ?? '', fb = furiOf.get(b.name) ?? '';
    if (!fa && fb) return 1;
    if (fa && !fb) return -1;
    return fa.localeCompare(fb, 'ja')
      || a.name.localeCompare(b.name, 'ja')
      || a.start.localeCompare(b.start);
  }), [rows, furiOf]);

  /**
   * 利用者名印刷の中身。予約リストと同じあいうえお順で、同じ人は1回だけ（氏名の空白の違いは無視）。
   * 当月利用者数と同じ数え方にそろえる（キャンセル待ちの行にいる人は、まだ利用していないので入れない）。
   */
  const nameList = useMemo(() => {
    const waiting = new Set(rooms.filter(r => r.staging).map(r => r.building));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of listRows) {
      if (waiting.has(r.building)) continue;
      const k = r.name.replace(/[\s　]+/g, '');
      if (seen.has(k)) continue;
      seen.add(k); out.push(r.name);
    }
    return out;
  }, [listRows, rooms]);

  // 紙は A3横1枚。部屋数ぶんの高さははみ出しがちなので、その分だけ全体を縮める。
  // 横は縮めたあとにちょうど紙幅になるよう、先に広げた幅を入れておく。
  /**
   * 入浴・洗濯管理表（1週間ぶんの xlsx）。
   * 日曜はじまりなので、その月にかかる日曜を並べて選ばせる。
   */
  const sundays = useMemo(() => {
    const out: { start: string; label: string }[] = [];
    const d = new Date(year, month - 1, 1);
    d.setDate(d.getDate() - d.getDay());                 // 1日を含む週の日曜まで戻す
    const last = new Date(year, month - 1, daysInMonth);
    while (d <= last) {
      const e = new Date(d); e.setDate(e.getDate() + 6);
      out.push({
        start: isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()),
        label: `${d.getMonth() + 1}/${d.getDate()}〜${e.getMonth() + 1}/${e.getDate()}`,
      });
      d.setDate(d.getDate() + 7);
    }
    return out;
  }, [year, month, daysInMonth]);

  const [bathWeek, setBathWeek] = useState('');
  useEffect(() => {
    // 今日を含む週があればそれ、無ければその月の最初の週
    const t = todayISO();
    const hit = sundays.find(s => t >= s.start && t <= isoPlus(s.start, 6));
    setBathWeek(hit?.start ?? sundays[0]?.start ?? '');
  }, [sundays]);

  const downloadBathSheet = async () => {
    if (!bathWeek) return;
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/bath-sheet?week=${bathWeek}`, { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '作成に失敗しました');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `入浴管理表_${bathWeek}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMsg(`入浴管理表（${bathWeek} の週）を作りました。${res.headers.get('X-Row-Count') ?? ''}件`);
    } catch (e: any) {
      setError(e.message || '入浴管理表の作成に失敗しました');
    } finally { setBusy(false); }
  };

  /** 記録表①②（1日ぶん）。日付を選んで Excel で落とす。 */
  const [recDay, setRecDay] = useState('');
  useEffect(() => {
    const t = todayISO();
    const first = isoOf(year, month, 1), last = isoOf(year, month, daysInMonth);
    setRecDay(t >= first && t <= last ? t : first);
  }, [year, month, daysInMonth]);

  const downloadRecordSheet = async (form: '1' | '2') => {
    if (!recDay) return;
    setBusy(true); setError('');
    try {
      const res = await fetch(`/api/record-sheet?day=${recDay}&form=${form}`, { cache: 'no-store' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '作成に失敗しました');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      // ファイル名は中身に合わせて「選んだ日〜4日目」（サーバーが付けた名前を使う）
      const cd = res.headers.get('Content-Disposition') ?? '';
      const fm = /filename\*=UTF-8''([^;]+)/.exec(cd);
      a.download = fm ? decodeURIComponent(fm[1]) : `記録表${form === '1' ? '①' : '②'}_${recDay}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const [ry, rm, rd] = recDay.split('-').map(Number);
      // 月はまたがない（月末で打ち切る）。サーバー側（lib/record-sheet.ts）と同じ数え方。
      const endD = Math.min(rd + 3, new Date(ry, rm, 0).getDate());
      const n = endD - rd + 1;
      setMsg(`記録表${form === '1' ? '①' : '②'}（${rm}/${rd}${n > 1 ? `〜${rm}/${endD}` : ''} の${n}日ぶん）を作りました。`
        + 'ユニットごとに2日ずつ表裏になる順です（両面印刷）'
        + (n % 2 ? '。日数が奇数なので、ユニットの最後の紙の裏は白紙です。' : '。'));
    } catch (e: any) {
      setError(e.message || '記録表の作成に失敗しました');
    } finally { setBusy(false); }
  };

  // 件数と稼働率を上の帯へ渡す（読み込み中は出さない）
  useEffect(() => {
    if (!onSummary) return;
    onSummary(loading ? null : {
      confirmed: rows.filter(r => r.status === '確定').length,
      tentative: rows.filter(r => r.status === '仮予約').length,
      pct: occupancy?.pct ?? null,
      used: occupancy?.used ?? 0,
      total: occupancy?.total ?? 0,
      rooms: realRooms.length,
      days: daysInMonth,
      users: userCount,
    });
  }, [onSummary, loading, rows, occupancy, realRooms.length, daysInMonth, userCount]);

  const printChart = printWhat === 'chart';
  const printBody = PRINT_H - 44;   // 見出し1行ぶんを空けておく
  const printZoom = chartH > printBody ? Math.max(0.5, Math.floor((printBody / chartH) * 100) / 100) : 1;
  const printTableW = Math.round((PRINT_W - 2) / printZoom);

  /**
   * 半月ずつの印刷（A3縦）。
   * ⚠️ A3横のまま半分にしても文字は大きくならない。縮める割合は表の高さ（部屋×朝昼夕の行数）で決まり、
   *    日数を減らしても高さは変わらないため。A3縦なら高さに余裕があり、約1.5倍で刷れる。
   *    幅は16日ぶんで、日付1列が画面とほぼ同じ幅になる。
   */
  const printHalf = printWhat === 'half';
  const halfZoom = chartH ? Math.min(1.5, Math.floor(((PRINT_H_P - 44) / chartH) * 100) / 100) : 1;
  const halfTableW = Math.round((PRINT_W_P - 2) / halfZoom);
  const halfDW = Math.floor((halfTableW - fixedW) / 16);
  const halves = [
    { key: 'h1', label: '前半', days: dates.filter(d => d <= 15), labels: labelGrids.h1 },
    { key: 'h2', label: '後半', days: dates.filter(d => d >= 16), labels: labelGrids.h2 },
  ];

  /**
   * 部屋×日付の表。画面は1か月ぶん、半月ずつの印刷は 1〜15日・16日〜 を別々に描く。
   * days … 出す日（1始まり）／dw … 日付1列の幅／labels … 予約毎の表示で名前を出すマス／main … 画面の表か
   */
  const chartTable = (opt: {
    days: number[]; dw: number;
    labels: Map<string, (Label | undefined)[][]>; main?: boolean;
  }) => (
          <table ref={opt.main ? chartRef : undefined} className="rv-table text-[11px]" style={{ width: fixedW + opt.dw * opt.days.length }}>
            <colgroup>
              <col style={{ width: OV_W.bld }} />
              <col style={{ width: OV_W.room }} />
              <col style={{ width: OV_W.meal }} />
              {opt.days.map(d => <col key={d} style={{ width: opt.dw }} />)}
            </colgroup>
            <thead>
              <tr>
                {/* すみれの上の日付行と同じく「日付」（2026-10-30 現場の指定。以前は「部屋」「食」） */}
                <th colSpan={3} style={{ left: 0 }} className="rv-fix bg-gray-50 px-1 py-1 text-gray-500 font-semibold sticky top-0">日付</th>
                {opt.days.map(d => {
                  const w = dowOf(year, month, d);
                  const isToday = isoOf(year, month, d) === today;
                  return (
                    <th key={d} className={`rv-dayhead ${w === '日' || w === '土' ? 'rv-we ' : ''}px-0.5 py-1 font-semibold sticky top-0 z-10 print:static ${dowColor(w)} ${isToday ? 'bg-emerald-100' : dowBg(w) || 'bg-gray-50'}`}>
                      <div>{d}</div><div className="text-[9px] font-normal">{w}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {(() => {
                /**
                 * 並び順（2026-09-22 現場の結論）
                 *   日付 → さくら計 → さくら → キャンセル待ち01 → 日付 → すみれ計 → すみれ → キャンセル待ち02
                 *   （キャンセル待ち＝シート上の「仮置き」）
                 * ・日付行を棟の間にも入れる（下のほうで日付を見失わないように）
                 * ・仮置きを棟の間にも置く（入れ替えのとき遠くまで運ばなくてよいように）
                 * ・棟の合計は日付行のすぐ下。一番下に置くと日付と見間違えるため。
                 */
                const realB = buildings.filter(b => !b.staging);
                const stagingB = buildings.find(b => b.staging);
                const stagingRooms = stagingB?.rooms ?? [];

                const bldTh = (name: string, staging: boolean, span: number) => (
                  <th rowSpan={span} style={{ left: 0 }}
                    className={`rv-fix px-1 py-1 text-[10px] font-bold ${
                      staging ? 'bg-slate-200 text-slate-700'
                        : name === 'さくら' ? 'bg-rose-50 text-rose-700' : 'bg-purple-50 text-purple-700'}`}>{name}</th>
                );

                /**
                 * 棟の間にも入れる日付行。見出しと同じ並びだが、こちらは動かない普通の行。
                 * 見出し（さくらの上）と同じく、日付の下に曜日も出す（2026-10-30 現場の指定）。
                 */
                const dateRow = (key: string) => (
                  <tr key={key} className="rv-daterow">
                    <th colSpan={3} style={{ left: 0 }}
                      className="rv-fix bg-gray-100 px-1 py-1 text-[10px] text-gray-500 font-semibold">日付</th>
                    {opt.days.map(d => {
                      const w = dowOf(year, month, d);
                      const isToday = isoOf(year, month, d) === today;
                      return (
                        <th key={d} className={`rv-dayhead ${w === '日' || w === '土' ? 'rv-we ' : ''}px-0.5 py-0.5 text-[10px] font-semibold ${
                          dowColor(w)} ${isToday ? 'bg-emerald-100' : dowBg(w) || 'bg-gray-100'}`}>
                          <div>{d}</div><div className="text-[9px] font-normal">{w}</div>
                        </th>
                      );
                    })}
                  </tr>
                );

                /** 棟ごとの利用者数。日付行のすぐ下に置く。 */
                const sumRow = (b: { name: string; rooms: Room[] }) => (
                  <tr key={`sum-${b.name}`} className="rv-sum">
                    <th colSpan={3} style={{ left: 0 }}
                      className={`rv-fix px-1 py-1 text-[10px] font-bold ${
                        b.name === 'さくら' ? 'bg-rose-100 text-rose-800' : 'bg-purple-100 text-purple-800'}`}>
                      {b.name} 計
                    </th>
                    {opt.days.map(d => {
                      const c = (countsPerBuilding.get(b.name) ?? [])[d - 1] ?? 0;
                      const w = dowOf(year, month, d);
                      const full = c >= b.rooms.filter(r => !r.disabled).length;
                      return (
                        <td key={d} title={`${mdOf(isoOf(year, month, d))} ${b.name} ${c}名`}
                          className={`px-0.5 py-1 text-[11px] font-bold ${dowBg(w) || 'bg-gray-50'} ${
                            !c ? 'text-gray-300' : full ? 'text-red-600' : 'text-emerald-700'}`}>
                          {c || ''}
                        </td>
                      );
                    })}
                  </tr>
                );

                /** 1部屋ぶん（朝昼夕の3行）。棟のどこに置いても同じように描けるように切り出してある。 */
                const roomRows = (
                  b: { name: string; staging: boolean },
                  rm: Room,
                  o: { bldSpan?: number; endsGroup?: boolean },
                ) => {
                    const roomKey = `${b.name}-${rm.room}`;
                    const cells = mealGrid.get(roomKey) ?? [];
                    return (
                      <Fragment key={roomKey}>
                        {MEAL_ROWS.map((mr, mi) => (
                          <tr key={mr.key}
                            className={`rv-mealrow ${mi === MEAL_ROWS.length - 1 ? 'rv-roomend' : ''} ${
                              mi === MEAL_ROWS.length - 1 && o.endsGroup ? 'rv-bldend' : ''}`}>
                            {/* キャンセル待ちは「キャンセル待ち 01」を棟と部屋の2列ぶんで出す
                                （26px幅の棟の列だけでは7文字が縦に収まらず、行が伸びてしまうため） */}
                            {o.bldSpan && mi === 0 && b.staging && (
                              <th rowSpan={o.bldSpan} colSpan={2} style={{ left: 0 }}
                                className="rv-fix rv-roomend px-0.5 py-1 text-[10px] leading-tight font-bold bg-slate-200 text-slate-700">
                                キャンセル<br />待ち {pad2(rm.room)}
                              </th>
                            )}
                            {o.bldSpan && mi === 0 && !b.staging && bldTh(b.name, b.staging, o.bldSpan)}
                            {mi === 0 && !(o.bldSpan && b.staging) && (
                              <th rowSpan={MEAL_ROWS.length} style={{ left: OV_W.bld }}
                                className={`rv-fix px-1 py-1 font-bold rv-roomend ${
                                  rm.disabled ? 'bg-gray-100 text-gray-300'
                                    : rm.staging ? 'bg-slate-100 text-slate-600' : 'bg-white text-gray-600'}`}>{pad2(rm.room)}</th>
                            )}
                            <td style={{ left: OV_W.bld + OV_W.room }}
                              className="rv-fix px-0.5 py-0 text-[10px] text-gray-500 bg-gray-50">{mr.label}</td>

                            {opt.days.map(d => {
                              const i = d - 1;                       // マス目は月ぜんぶぶんあるので、日から引く
                              const iso = isoOf(year, month, d);
                              const w = dowOf(year, month, d);
                              const cell = cells[i]?.[mi] ?? { eaters: [] as Reservation[] };
                              const lab = opt.labels.get(roomKey)?.[i]?.[mi];   // 予約毎の表示で名前を出すマス
                              const eater = cell.eaters[0];
                              // 名前が出るのは食事のあるマスだけ。食事の無いマスは空＝次の人を入れられる。
                              const shown = eater;
                              // 入退所時刻。ふだんは食事の無い空きマスに出すが、
                              // 空きが無いとき（夕食まで食べて退所する日など）は名前と並べて出す。
                              const timeHere = (!eater || cell.timeWithName) ? (cell.time ?? '') : '';
                              const timeRv = !eater ? cell.timeOf : undefined;
                              // 時刻だけのマスは塊のほうへ寄せる（名前と同居するマスは中央のまま）
                              const timeAlign = timeHere && !eater
                                ? (cell.timeKind === 'in' ? 'rv-tin ' : 'rv-tout ') : '';

                              const dupMeal = cell.eaters.length > 1;  // 同じ部屋の同じ食事に2人＝二重予約
                              const dupPerson = !!eater && doubleBooked.has(`${eater.name}|${iso}`);
                              const clash = timeClash.get(`${b.name}-${rm.room}|${iso}`);  // 時刻の合わない交代
                              const isSource = !!shown && !!drag && drag.rv.id === shown.id;
                              const inPreview = !!preview && preview.building === b.name && preview.room === rm.room
                                && iso >= preview.start && iso <= preview.end;

                              // 塊の枠：食事のあるマスだけを囲う。隣が同じ人かどうかで辺を決めるので、
                              // 入所日の朝や、早く退所する日の昼夕は自然に枠から欠ける。
                              let blk = '';
                              if (shown) {
                                const same = (di: number, mj: number) => occAt(roomKey, di, mj)?.id === shown.id;
                                const top = mi === 0 || !same(i, mi - 1);
                                const bot = mi === MEAL_ROWS.length - 1 || !same(i, mi + 1);
                                const left = i === opt.days[0] - 1 ? shown.start === iso : !same(i - 1, mi);
                                const right = i === opt.days[opt.days.length - 1] - 1 ? shown.end === iso : !same(i + 1, mi);
                                blk = `${top ? 'rv-t ' : ''}${bot ? 'rv-b ' : ''}${left ? 'rv-l ' : ''}${right ? 'rv-r ' : ''}`;
                              }

                              // rv-occ / rv-kari / rv-empty は白黒印刷用の目印。
                              // 画面の淡い色は刷るとほぼ白なので、印刷側でグレーと斜線に置き換える。
                              const base = eater
                                ? (eater.status === '確定'
                                    ? `rv-occ ${mr.tint} text-gray-900` : 'rv-kari bg-amber-50 text-amber-900')
                                : 'rv-empty ' + (b.staging ? 'bg-slate-50 ' : '') + (dowBg(w) || '') + ' text-gray-300'
                                  + (w === '日' || w === '土' ? ' rv-we' : '');
                              const warn = dupMeal ? 'outline outline-2 outline-red-500 '
                                : clash ? (clash.unknown
                                    ? 'outline outline-2 outline-amber-500 bg-amber-100 '
                                    : 'outline outline-2 outline-red-500 bg-red-100 ')
                                : dupPerson ? 'outline outline-2 outline-red-400 bg-red-100 ' : '';
                              const dnd = inPreview ? 'outline outline-2 outline-sky-600 bg-sky-200 ' : '';

                              const oneTitle = (x: Reservation) =>
                                `${x.name}（${x.status}）${bldLabel(b.name)}${pad2(rm.room)}号 ${x.start}〜${x.end}`
                                + (x.inTime ? ` / 入所 ${x.inTime}` : '') + (x.outTime ? ` / 退所 ${x.outTime}` : '')
                                + (x.soutaiIn ? ` / 入所${x.soutaiIn}` : '') + (x.soutaiOut ? ` / 退所${x.soutaiOut}` : '')
                                + (x.note ? ` / ${x.note}` : '');
                              const title = shown
                                ? oneTitle(shown)
                                  + (dupMeal ? `　※この${mr.label}に${cell.eaters.length}人が重なっています` : '')
                                  + (dupPerson ? '　※同じ人が同じ日に別の部屋にも入っています' : '')
                                : timeRv
                                  ? `${oneTitle(timeRv)}　※この${mr.label}は食事なし（部屋は空き）`
                                  : `${mdOf(iso)} ${mr.label} 空き`;
                              const title2 = clash
                                ? `${title}\n⚠ ${mdOf(clash.day)}：${clash.outName} さんの退所${clash.outTime || '（時刻未入力）'} より前に `
                                  + `${clash.inName} さんが入所${clash.inTime || '（時刻未入力）'} になっています`
                                : title;

                              return (
                                <td key={d} title={title2}
                                  draggable={!!shown && !busy}
                                  onDragStart={shown ? e => onDragStart(e, shown, i) : undefined}
                                  onDragEnd={clearDrag}
                                  onDragOver={e => onDragOver(e, b.name, rm.room, i)}
                                  onDrop={e => onDrop(e, b.name, rm.room, i)}
                                  onClick={() => shown ? openEdit(shown) : timeRv ? openEdit(timeRv) : openNew(b.name, rm.room, iso)}
                                  className={`px-0 py-0 cursor-pointer hover:outline hover:outline-2 hover:outline-sky-400 ${
                                    lab && nameMode === 'once' ? 'rv-haslabel ' : ''}${
                                    shown ? 'rv-grab ' : ''}${isSource ? 'opacity-40 ' : ''}${timeAlign}${dnd}${warn}${blk}${base}`}>
                                  {(() => {
                                    // このマスに名前を出すか（食事毎は常に／予約毎は代表マスだけ）
                                    const nameRv = shown && (nameMode === 'every' ? shown : lab?.rv) || null;
                                    const nm = nameRv ? tightName(nameRv.name) : '';

                                    if (!nm) {
                                      if (timeHere) return <TimeText text={timeHere} />;
                                      return shown ? '' : '・';
                                    }
                                    if (timeHere) {
                                      // 名前と時刻を1マスに並べる。時刻のぶん名前を小さくして収める。
                                      const fs = Math.max(7, Math.min(11, Math.floor((opt.dw - 30) / Math.max(1, nm.length))));
                                      return (
                                        <span className="rv-both">
                                          <span className="rv-name" style={{ fontSize: fs }}>{nm}</span>
                                          <TimeText text={timeHere} />
                                        </span>
                                      );
                                    }
                                    if (nameMode === 'once' && lab) {
                                      // 塊の幅いっぱいを使って中央に出す（はみ出しは塊の幅で止まる）
                                      const w = Math.max(opt.dw, lab.runLen * opt.dw - 4);
                                      const fs = Math.max(9, Math.min(14, Math.floor(w / Math.max(1, nm.length))));
                                      const dx = lab.offCells * opt.dw;
                                      return <span className="rv-name rv-blockname"
                                        style={{ width: w, fontSize: fs, transform: `translate(calc(-50% + ${dx}px), -50%)` }}>{nm}</span>;
                                    }
                                    return <span className="rv-name" style={{ fontSize: fontPxFor(nm, opt.dw) }}>{nm}</span>;
                                  })()}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </Fragment>
                    );
                };

                return (
                  <>
                    {realB.map((b, bi) => (
                      <Fragment key={b.name}>
                        {/* 前の棟の下に仮置きを1つ置き、そのあとに次の棟の日付行を出す */}
                        {bi > 0 && stagingB && stagingRooms[bi - 1] &&
                          roomRows(stagingB, stagingRooms[bi - 1], { bldSpan: MEAL_ROWS.length, endsGroup: true })}
                        {bi > 0 && dateRow(`date-${b.name}`)}
                        {sumRow(b)}
                        {b.rooms.map((rm, ri) => roomRows(b, rm, {
                          bldSpan: ri === 0 ? b.rooms.length * MEAL_ROWS.length : undefined,
                          endsGroup: ri === b.rooms.length - 1,
                        }))}
                      </Fragment>
                    ))}
                    {/* 棟の間に置ききれなかった仮置きは一番下にまとめる */}
                    {stagingB && stagingRooms.slice(Math.max(0, realB.length - 1)).map(rm =>
                      roomRows(stagingB, rm, { bldSpan: MEAL_ROWS.length, endsGroup: true }))}
                  </>
                );
              })()}
            </tbody>
          </table>
  );

  return (
    // 上の帯とチャートの間を詰める（表を少しでも広く見せる）
    <div className="rv-print space-y-1.5">
      <style>{`
        @media print {
          /* 台帳（A3横1枚）と一覧（A4縦）は別々に刷る。押したボタンで用紙ごと切り替える。 */
          @page { size: ${printChart ? 'A3 landscape' : printHalf ? 'A3 portrait' : 'A4 portrait'}; margin: ${printWhat === 'list' || printWhat === 'names' ? '10mm' : '6mm'}; }
          body * { visibility: hidden !important; }
          .rv-print, .rv-print * { visibility: visible !important; }
          .rv-print { position: absolute; left: 0; top: 0; width: 100%; }
          .rv-noprint, .rsv-noprint { display: none !important; }
          .rv-scroll { overflow: visible !important; max-height: none !important; }
          .rv-fix { position: static !important; }
          /* 画面用の行間は紙では無駄になるので詰める */
          .rv-print > * + * { margin-top: 2px !important; }
          /* 押していないほうは紙に出さない */
          ${({
            chart: '.rv-list, .rv-halves, .rv-names',
            half: '.rv-list, .rv-chart, .rv-printhead, .rv-names',
            list: '.rv-chart, .rv-halves, .rv-names',
            names: '.rv-list, .rv-chart, .rv-halves, .rv-printhead',
          } as const)[printWhat]} { display: none !important; }

          /* 利用者名一覧（A4縦）。予約リストと同じく14pt。 */
          .rv-names { display: block !important; }
          .rv-names table { font-size: 14pt; width: 100%; border-collapse: collapse; }
          .rv-names td { padding: 3px 6px; border-bottom: 1px solid #bbb; color: #000; }
          .rv-names tr { break-inside: avoid; page-break-inside: avoid; }

          /* 半月ずつ（A3縦）。1枚に半月、前半のあと改ページ。 */
          .rv-halves { display: block !important; }
          .rv-half { break-after: page; page-break-after: always; }
          .rv-half:last-child { break-after: auto; page-break-after: auto; }
          .rv-half .rv-halftable { zoom: ${halfZoom}; }
          .rv-half .rv-table { width: ${halfTableW}px !important; }

          /* 表だけを1枚に収める。ズームなので行が紙の途中で切れない。 */
          .rv-chart { zoom: ${printZoom}; }
          .rv-chart .rv-table { width: ${printTableW}px !important; }
          .rv-chart, .rv-list { border: 0 !important; box-shadow: none !important; border-radius: 0 !important; }

          /* 予約一覧（A4縦）。現場の見やすさ優先で14pt。日付は月日だけにして幅を詰める。 */
          .rv-list table { font-size: 14pt; width: 100% !important; }
          .rv-list thead { display: table-header-group; }   /* 2枚目以降にも見出しを出す */
          .rv-list tr { break-inside: avoid; page-break-inside: avoid; }
          .rv-list th, .rv-list td {
            padding: 2px 4px !important; color: #000 !important;
            font-size: inherit !important; white-space: nowrap;
          }
          .rv-list thead th { font-size: 11pt !important; border-bottom: 1px solid #666 !important; }

          /* ── 白黒印刷用の塗り ──────────────────────────────
             ① 背景は既定では刷られないので exact を付けて必ず出す
             ② 画面の淡い色は刷るとほぼ白で、埋まっている感じが出ない
             ③ 色ではなく「濃さ」と「模様」で確定と仮予約を分ける          */
          .rv-print, .rv-print * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          /* いちど全部を白に戻してから敷き直す（画面の淡い色が灰色に化けるのを防ぐ） */
          .rv-table th, .rv-table td {
            background: #fff !important; background-image: none !important;
            color: #000 !important; border-color: #e3e3e3 !important;
          }
          .rv-table td.rv-occ { background: #d5d5d5 !important; }            /* 確定＝ベタ塗り */
          .rv-table td.rv-kari {                                              /* 仮予約＝斜線 */
            background-image: repeating-linear-gradient(45deg, #9b9b9b 0 2px, #fff 2px 7px) !important;
          }
          .rv-table td.rv-empty.rv-we { background: #f4f4f4 !important; }     /* 土日の空きだけ薄く */
          .rv-table td.rv-empty { color: transparent !important; }            /* 空きマスの「・」は消す */
          .rv-table .rv-time { color: #000 !important; }
          .rv-table th.rv-dayhead { background: #ededed !important; }
          .rv-table th.rv-dayhead.rv-we { background: #d4d4d4 !important; }
          .rv-table tbody tr.rv-daterow th { border-top-color: #4a4a4a !important; border-bottom-color: #9a9a9a !important; }
          .rv-table tbody tr.rv-sum td, .rv-table tbody tr.rv-sum th { background: #ededed !important; }
          /* 部屋と棟の区切りは紙でも分かる濃さに */
          .rv-table tbody tr.rv-roomend td, .rv-table tbody tr.rv-roomend th { border-bottom-color: #9a9a9a !important; }
          .rv-table tbody tr.rv-bldend td, .rv-table tbody tr.rv-bldend th { border-bottom-color: #4a4a4a !important; }
          /* 一覧のほうは文字で読むので、状態や送迎の色札は外して黒文字にする */
          .rv-list span { background: none !important; color: #000 !important; padding: 0 2px !important; font-size: inherit !important; }
          .rv-list tbody tr { border-top-color: #bbb !important; }
        }
        /* 紙の見出しに出す凡例。画面では見出しごと隠れている。 */
        .rv-lg { display: inline-block; width: 15px; height: 10px; border: 1px solid #555; vertical-align: -1px; }
        .rv-lg-occ { background: #d5d5d5; }
        .rv-lg-kari { background-image: repeating-linear-gradient(45deg, #9b9b9b 0 2px, #fff 2px 7px); }
        .rv-table { border-collapse: collapse; table-layout: fixed; }
        /* 朝昼夕の間は縦線と同じ薄さ。部屋と部屋の区切りだけを太くして見分ける。 */
        .rv-table th, .rv-table td {
          border: 1px solid #eef1f5;
          white-space: nowrap; text-align: center; overflow: hidden;
        }
        .rv-table tbody tr.rv-bldend td, .rv-table tbody tr.rv-bldend th { border-bottom: 3px solid #94a3b8; }
        /* 棟の間に入れる日付行。上下を太めに区切って、表の途中でも日付だと分かるようにする。 */
        .rv-table tbody tr.rv-daterow th { border-top: 3px solid #94a3b8; border-bottom: 2px solid #cbd5e1; height: 16px; }
        /* 部屋の区切り（朝昼夕の3行が1部屋） */
        .rv-table tbody tr.rv-roomend td, .rv-table tbody tr.rv-roomend th { border-bottom: 2px solid #cbd5e1; }
        /* 予約の塊を枠で囲う。border-collapse と喧嘩しないよう内側の影で描く。
           隣のマスと同じ人かどうかで辺を出し分けるので、月またぎや同日交代も自然に囲える。 */
        /* 既定値は var() のフォールバックで持つ。td 側に --bt などを書いてしまうと
           そちらの詳細度が勝って .rv-t が効かなくなる（枠が出なくなる）。 */
        .rv-table td {
          box-shadow: var(--bt, 0 0 #0000), var(--bb, 0 0 #0000), var(--bl, 0 0 #0000), var(--br, 0 0 #0000);
        }
        .rv-t { --bt: inset 0 2px 0 #1e293b; }
        .rv-b { --bb: inset 0 -2px 0 #1e293b; }
        .rv-l { --bl: inset 2px 0 0 #1e293b; }
        .rv-r { --br: inset -2px 0 0 #1e293b; }
        /* 左に固定する2列。背景色は各セルのクラスに任せる（ここで白を敷くと棟の色が消える）。 */
        .rv-fix { position: sticky; }
        .rv-table thead .rv-fix { z-index: 25; }
        .rv-table tbody .rv-fix { z-index: 5; }
        /* 仮予約：確定と一目で見分けられるよう斜線を敷く（印刷でも残る） */
        .rv-kari { background-image: repeating-linear-gradient(45deg, rgba(0,0,0,.05) 0 3px, transparent 3px 6px); }
        /* 予約のマスはつまんで動かせる */
        .rv-grab { cursor: grab; }
        .rv-grab:active { cursor: grabbing; }
        /* 入所時間（初日の名前の上）・退所時間（最終日の名前の下）。送迎あり以外は FA／DS／他DS 付き。 */
        /* 時刻は8pxだと年配の職員に読みにくいので12pxにしてある（1.5倍・2026-09-22 現場の声）。
           マスは幅54px・高さ18pxなので、"FA 09:00" でもこの大きさまでなら収まる。 */
        .rv-time { font-size: 12px; line-height: 1; letter-spacing: -.04em; color: #475569; font-weight: 400; }
        /* 名前と同じマスに並べるときだけは、名前がつぶれないよう少し小さくする */
        .rv-both .rv-time { font-size: 10px; }
        /* 送迎の略号（FA／DS／他DS）は時刻より少し小さく。数字のほうを読ませたいので。 */
        .rv-time .rv-abbr { font-size: .8em; }
        /* 時刻はそれぞれの塊のほうへ寄せる。入所は右下（これから始まる塊は右下へ伸びる）、
           退所は左上（終わる塊は左上から来ている）。どちらの塊の時刻か迷わなくなる。
           ⚠️ マス側の字と行間も詰めること。行ボックスがマスいっぱいのままだと縦の寄せが効かない。 */
        .rv-table td.rv-tin, .rv-table td.rv-tout { font-size: 12px; line-height: 1; }
        .rv-table td.rv-tin  { text-align: right; vertical-align: bottom; padding: 0 1px 1px 0; }
        .rv-table td.rv-tout { text-align: left;  vertical-align: top;    padding: 1px 0 0 1px; }
        /* 氏名は苗字と名前で2段。1段あたりが短くなるぶん文字を大きくできる。
           書体はメイリオ指定（現場の見やすさ優先。無い環境では既定のゴシックに落ちる）。 */
        /* 書体は明朝。太字にしないほうが字面が静かで読みやすい（現場の指定）。 */
        .rv-name {
          line-height: 1.12; font-weight: 400;
          font-family: "Yu Mincho", "YuMincho", "Hiragino Mincho ProN", "MS PMincho", "MS Mincho", serif;
        }
        /* 行の高さを全部そろえる。いちばん背の高い「入所時間＋氏名2段＋退所時間」に合わせる
           ＝日によって行がガタつかず、横に目で追える。はみ出しは td の overflow:hidden で切る。 */
        /* 1部屋＝朝昼夕の3行。1行は氏名1行ぶんの高さでそろえる。 */
        .rv-table tbody tr.rv-mealrow td, .rv-table tbody tr.rv-mealrow th { height: 18px; }
        /* 予約毎の表示では氏名は1回だけ。そのマスだけ枠外へはみ出させ、塊の幅で中央に置く。
           はみ出す先は同じ塊の（名前を出さない）マスなので、隣の予約を隠さない。 */
        .rv-table td.rv-haslabel { overflow: visible; position: relative; z-index: 3; }
        /* 名前と時刻を1マスに並べるとき（夕食まで食べて退所する日など） */
        .rv-both { display: flex; align-items: center; justify-content: center; gap: 2px; width: 100%; }
        .rv-blockname {
          position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
          white-space: nowrap; overflow: hidden; text-align: center; line-height: 1;
          pointer-events: none;   /* クリックやホバーは下のマスに通す */
        }
      `}</style>

      {/* 紙に出るときだけの見出し。貼り出したときに何の表か分かるようにする。 */}
      <div className="rv-printhead hidden print:block mb-1">
        {printChart ? (
          <>
            <span className="text-base font-bold">
              {/* 紙の見出しは法人名で（2026-11-09 現場の指定。以前は「グラン悠遊　ショート予約台帳」） */}
              ネオライフサポート　ショートステイ　予約台帳　{year}年{month}月
            </span>
            <span className="ml-4 text-[10px] font-normal text-gray-600">
              <span className="rv-lg rv-lg-occ" /> 確定 {rows.filter(r => r.status === '確定').length}件
              　<span className="rv-lg rv-lg-kari" /> 仮予約 {rows.filter(r => r.status === '仮予約').length}件
              {occupancy && `　稼働率 ${occupancy.pct}%`}　当月利用者数 {userCount}名　印刷 {today}
            </span>
          </>
        ) : (
          <span className="text-base font-bold">
            ネオライフサポート　ショートステイ　予約一覧　{year}年{month}月（{rows.length}件・あいうえお順）
            <span className="ml-3 text-[10px] font-normal text-gray-600">印刷 {today}</span>
          </span>
        )}
      </div>

      {/* 件数と稼働率は上の帯（ReserveApp）へ渡して、タイトル・月選びと1行に並べている。 */}
      <div className="rv-noprint flex items-center gap-2 flex-wrap">
        <button onClick={() => openNew(rooms[0]?.building ?? 'さくら', rooms[0]?.room ?? 1, isoOf(year, month, 1))}
          className="bg-emerald-500 text-white rounded-lg px-3 py-1.5 text-sm font-semibold hover:bg-emerald-600">＋ 予約追加</button>
        {/* 表示方式の切り替えは上の帯（ReserveApp）へ移した */}
        <button onClick={() => { const open = !trashOpen; setTrashOpen(open); if (open) loadTrash(); }}
          className={`rounded-lg px-2.5 py-1.5 text-sm font-semibold ${trashOpen ? 'bg-slate-600 text-white' : 'bg-slate-200 text-slate-700 hover:bg-slate-300'}`}>
          🗑 削除履歴
        </button>
        <button onClick={() => doPrint('chart')} className="bg-sky-500 text-white rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-sky-600">🖨 一覧表印刷</button>
        <button onClick={() => doPrint('half')} title="1〜15日と16日〜をA3縦2枚に分けて刷ります（両面印刷で表裏）。1か月を1枚に刷るより文字が約1.5倍になります。"
          className="bg-sky-500 text-white rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-sky-600">🖨 一覧表印刷0.5</button>
        <button onClick={() => doPrint('list')} className="bg-sky-500 text-white rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-sky-600">🖨 予約リスト印刷</button>
        <button onClick={() => doPrint('names')} title="この月の利用者の氏名だけを A4縦で刷ります。同じ人が何回使っても1回だけ出ます（あいうえお順）。"
          className="bg-sky-500 text-white rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-sky-600">🖨 利用者名印刷</button>
        {/* 入浴・洗濯管理表。日曜はじまりの1週間ぶんを Excel で落とす。 */}
        <span className="inline-flex items-center gap-1 rounded-lg bg-teal-50 border border-teal-200 px-2 py-1"
          title="選んだ週の入浴・洗濯管理表を Excel で作ります。">
          <span className="text-xs font-semibold text-teal-800">🛁 入浴表</span>
          <select value={bathWeek} onChange={e => setBathWeek(e.target.value)}
            className="border border-teal-300 rounded px-1 py-1 text-xs bg-white">
            {sundays.map(s => <option key={s.start} value={s.start}>{s.label}</option>)}
          </select>
          <button disabled={busy || !bathWeek} onClick={downloadBathSheet}
            className="bg-teal-600 text-white rounded px-2.5 py-1 text-xs font-bold hover:bg-teal-700 disabled:opacity-40">
            Excelを作る
          </button>
        </span>
        {/* 記録表①②。選んだ日から4日ぶんを Excel で落とす（2026-11-09 に2日→4日）。
            ユニットごとに使うので、さくら1〜4日目・すみれ1〜4日目 の順（両面で2日ずつ表裏）。 */}
        <span className="inline-flex items-center gap-1 rounded-lg bg-violet-50 border border-violet-200 px-2 py-1"
          title="選んだ日から4日ぶんの記録表を Excel で作ります（月はまたがず、月末で止まります）。両面印刷すると、ユニットごとに1日目と2日目、3日目と4日目が表裏になります。各部屋の利用者名と来所・帰所が入ります。">
          <span className="text-xs font-semibold text-violet-800">📋 記録表</span>
          <input type="date" value={recDay} onChange={e => setRecDay(e.target.value)}
            className="border border-violet-300 rounded px-1 py-1 text-xs bg-white" />
          <button disabled={busy || !recDay} onClick={() => downloadRecordSheet('1')}
            className="bg-violet-600 text-white rounded px-2 py-1 text-xs font-bold hover:bg-violet-700 disabled:opacity-40">①</button>
          <button disabled={busy || !recDay} onClick={() => downloadRecordSheet('2')}
            className="bg-violet-600 text-white rounded px-2 py-1 text-xs font-bold hover:bg-violet-700 disabled:opacity-40">②</button>
        </span>
        {/* 食事管理アプリへの書き出しは予約の保存ごとに自動。これは失敗したときのやり直し用。 */}
        <button onClick={syncMealsNow} disabled={busy}
          title="予約台帳の内容を、食事管理アプリのショートの食事欄へ反映し直します（2027年1月から）。ふだんは予約を保存するたびに自動で反映されます。"
          className="bg-amber-100 text-amber-800 rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-amber-200 disabled:opacity-40">🍽 食事管理へ反映</button>
        {/* 「🔄 更新」は上の帯（ReserveApp）へ移した */}
      </div>

      {/* お知らせの行（1行ぶんの高さを常に確保）。
          ⚠️ 出たり消えたりでチャートが上下に動くと見づらく、ドラッグ中は掴んだマスも
             見失うので、中身が無くても高さは取っておく（現場の指定・2026-09-30）。
             並びは 取り消しボタン → 知らせ → 警告 → ドラッグ中の行き先。
             1行に収まらないときは横にスクロールする。
             時刻の合わない入れ替わりは件数だけ出し、押すと一覧を浮かせて出す。 */}
      <div className="rv-noprint relative">
        <div className="h-9 flex items-center gap-2 overflow-x-auto overflow-y-hidden whitespace-nowrap">
          {lastDelete && (
            <button disabled={busy} onClick={() => restoreDeleted()}
              title={`${lastDelete.name} さん ${bldLabel(lastDelete.building)}${pad2(lastDelete.room)}号 ${lastDelete.start}〜${lastDelete.end}`}
              className="shrink-0 rounded-lg bg-red-600 text-white px-2.5 py-1 text-sm font-bold hover:bg-red-700 disabled:opacity-40">
              ↩ 削除を取り消す（{lastDelete.name}）
            </button>
          )}
          {lastMove && (
            <button disabled={busy} onClick={doUndoMove}
              className="shrink-0 rounded-lg bg-amber-500 text-white px-2.5 py-1 text-sm font-bold hover:bg-amber-600 disabled:opacity-40">
              ↩ 直前の移動を戻す
            </button>
          )}
          {msg && (
            <span className="shrink-0 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-sm text-emerald-800 font-medium">
              {msg}
            </span>
          )}
          {error && (
            <span className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-sm text-red-700">⚠ {error}</span>
          )}
          {doubleBooked.size > 0 && (
            <span className="shrink-0 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-sm text-red-800">
              ⚠ 同じ人が同じ日に2部屋以上（表の赤いマス）
            </span>
          )}
          {timeClash.size > 0 && (
            <button onClick={() => setClashOpen(o => !o)}
              className="shrink-0 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-sm text-red-800 font-bold hover:bg-red-100">
              ⚠ 入れ替わりの時刻が合わない {timeClash.size}件 {clashOpen ? '▲' : '▼'}
            </button>
          )}
          {/* ドラッグ中の行き先を文字でも出す（マスが小さいので取り違え防止） */}
          {drag && preview && (
            <span className="shrink-0 rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-1 text-sm text-sky-900 font-medium">
              🖐 {drag.rv.name} さん → <b>{bldLabel(preview.building)}{pad2(preview.room)}号</b>
              {' '}{mdOf(preview.start)} 〜 {mdOf(preview.end)}（{nightsOf(preview.start, preview.end)}泊）
              {preview.start !== drag.rv.start && <span className="ml-2 text-sky-700">
                ※ {Math.round((new Date(preview.start).getTime() - new Date(drag.rv.start).getTime()) / 86400000) > 0 ? '＋' : ''}
                {Math.round((new Date(preview.start).getTime() - new Date(drag.rv.start).getTime()) / 86400000)}日
              </span>}
            </span>
          )}
        </div>
        {/* 時刻の合わない入れ替わりの一覧。チャートを押し下げないよう浮かせて出す。 */}
        {clashOpen && timeClash.size > 0 && (
          <div className="absolute left-0 top-full mt-1 z-40 max-w-[48rem] max-h-64 overflow-y-auto rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-sm text-red-800 shadow-lg space-y-1">
            <div className="font-bold flex items-center gap-2">
              ⚠ 同じ日の入れ替わりで時刻が合っていません（{timeClash.size}件）
              <button onClick={() => setClashOpen(false)} className="ml-auto text-xs text-red-600 underline">閉じる</button>
            </div>
            <ul className="list-disc pl-5">
              {[...timeClash.entries()].map(([k, c]) => (
                <li key={k} className={c.unknown ? 'text-amber-800' : ''}>
                  {k.split('|')[0].replace('-', '')}号　{mdOf(c.day)}：
                  <b>{c.outName}</b> さん退所 {c.outTime || '（時刻未入力）'} →{' '}
                  <b>{c.inName}</b> さん入所 {c.inTime || '（時刻未入力）'}
                  {c.unknown ? '（時刻がはっきりしないので確認できません）' : '（前の人が出る前に次の人が入ります）'}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 削除の履歴。消した予約は消さずに「削除ログ」シートへ積んであるので、あとからでも戻せる。 */}
      {trashOpen && (
        <div className="rv-noprint rounded-xl border border-slate-300 bg-white overflow-hidden">
          <div className="px-3 py-2 font-bold text-sm bg-slate-100 border-b border-slate-200 flex items-center gap-2">
            🗑 削除履歴（新しい順）
            <span className="font-normal text-xs text-slate-500">消した予約は「削除ログ」シートに残っています。月をまたいだぶんも出ます。</span>
            <button onClick={loadTrash} className="ml-auto text-xs text-sky-600 underline">再読込</button>
          </div>
          {trash === null ? <div className="px-3 py-4 text-sm text-gray-400 animate-pulse">読み込み中...</div>
            : trash.length === 0 ? <div className="px-3 py-4 text-sm text-gray-400">まだ1件も削除していません。</div>
            : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-gray-500 bg-gray-50">
                    <th className="px-3 py-1.5">削除日時</th><th className="px-2 py-1.5">氏名</th>
                    <th className="px-2 py-1.5">部屋</th><th className="px-2 py-1.5">期間</th>
                    <th className="px-2 py-1.5">状態</th><th className="px-2 py-1.5">備考</th>
                    <th className="px-2 py-1.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {trash.map((t, i) => (
                    <tr key={`${t.id}-${i}`} className={`border-t border-gray-100 ${t.undone ? 'text-gray-400' : ''}`}>
                      <td className="px-3 py-1.5 tabular-nums text-xs">{t.deletedAt}</td>
                      <td className="px-2 py-1.5 font-medium">{t.name}</td>
                      <td className="px-2 py-1.5">{bldLabel(t.building)}{pad2(t.room)}</td>
                      <td className="px-2 py-1.5 tabular-nums text-xs">{t.start} 〜 {t.end}</td>
                      <td className="px-2 py-1.5 text-xs">{t.status}</td>
                      <td className="px-2 py-1.5 text-xs text-gray-500">{t.note}</td>
                      <td className="px-2 py-1.5">
                        {t.undone
                          ? <span className="text-xs text-gray-400">戻しました</span>
                          : <button disabled={busy} onClick={() => restoreDeleted(false, t)}
                              className="px-2 py-1 rounded bg-emerald-500 text-white text-xs font-bold hover:bg-emerald-600 disabled:opacity-40">戻す</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </div>
      )}

      {/* 書こうとしたら重なっていたときの確認（移動・削除の取り消しで共用）。
          答えるまで残るものなので、チャートを押し下げないよう浮かせて出す。
          ボタンは見出しのすぐ下＝長い一覧でもスクロールせずに押せる位置に置く。 */}
      {ask && (
        <div className="rv-noprint fixed inset-x-0 top-24 z-50 mx-auto w-[min(48rem,92vw)] rounded-xl border border-amber-300 bg-amber-50 shadow-xl px-4 py-3 text-sm text-amber-900 space-y-2">
          <div className="font-bold">⚠ {ask.title}</div>
          <div className="flex items-center gap-2 flex-wrap">
            <button disabled={busy} onClick={ask.onConfirm}
              className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-40">{ask.confirmLabel}</button>
            <button disabled={busy} onClick={() => setAsk(null)} className="px-2 py-1.5 text-amber-700 underline">やめる</button>
            <span className="text-xs text-amber-700">※ 入れ替えたいときは、先に片方を「キャンセル待ち」へ逃がしてください</span>
          </div>
          <ul className="list-disc pl-5 max-h-40 overflow-y-auto">
            {ask.conflicts.map((c, i) => (
              <li key={i}>
                <ConflictLine c={c} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 予約の追加・編集 */}
      {/* 予約の入力欄は右端のパネルに出す（2026-09-30 現場の指定）。
          ⚠️ 表の上に普通に置くと、開くたびにチャートが10行ぶんほど下がって見づらい。
             右端に浮かせれば チャートは動かず、左の部屋名と月の前半〜中旬は見えたまま。
             パネルが出ている間もチャートは触れるので、別のマスを押せばそのまま切り替わる。
          20日以降に始まる予約は左端に出す（LEFT_PANEL_FROM_DAY）。 */}
      {form && (
        <div className={`rv-noprint fixed top-0 bottom-0 z-40 max-w-full flex flex-col bg-white shadow-2xl border-emerald-200 ${
          panelSide === 'left' ? 'left-0 border-r' : 'right-0 border-l'}`}
          style={{ width: PANEL_W }}>
          <div className="flex items-center gap-2 px-4 py-2.5 border-b border-emerald-100 bg-emerald-50">
            <span className="font-bold text-gray-800">{form.id ? '✏️ 予約を編集' : '＋ 予約追加'}</span>
            <button disabled={busy} onClick={() => { setForm(null); setConflicts(null); }}
              aria-label="閉じる" title="閉じる（Esc）"
              className="ml-auto w-8 h-8 rounded-lg text-gray-500 hover:bg-white hover:text-gray-800 text-lg leading-none">×</button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {/* 期間（±1日ボタン付き。延長・短縮が多いので押すだけで直せるように） */}
          <div className="space-y-2">
            <label className="text-xs text-gray-600 space-y-1 block">
              <span className="font-semibold block">開始日（入所日）</span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => patch({ start: addDays(form.start, -1) })}
                  className="px-2 py-1.5 rounded bg-gray-100 hover:bg-gray-200 font-bold">−</button>
                <input type="date" value={form.start}
                  onChange={e => patch({ start: e.target.value, end: form.end < e.target.value ? e.target.value : form.end })}
                  className="border border-gray-200 rounded-md px-2 py-1.5 text-sm" />
                <DowTag iso={form.start} />
                <button type="button" onClick={() => { const s = addDays(form.start, 1); patch({ start: s, end: form.end < s ? s : form.end }); }}
                  className="px-2 py-1.5 rounded bg-gray-100 hover:bg-gray-200 font-bold">＋</button>
              </div>
            </label>
            <label className="text-xs text-gray-600 space-y-1 block">
              <span className="font-semibold block">終了日（退所日）</span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => { const e2 = addDays(form.end, -1); if (e2 >= form.start) patch({ end: e2 }); }}
                  className="px-2 py-1.5 rounded bg-gray-100 hover:bg-gray-200 font-bold">−</button>
                <input type="date" value={form.end} min={form.start}
                  onChange={e => patch({ end: e.target.value })}
                  className="border border-gray-200 rounded-md px-2 py-1.5 text-sm" />
                <DowTag iso={form.end} />
                <button type="button" onClick={() => patch({ end: addDays(form.end, 1) })}
                  className="px-2 py-1.5 rounded bg-gray-100 hover:bg-gray-200 font-bold">＋</button>
              </div>
            </label>
            <div className="text-sm font-semibold text-gray-700">{formNights}泊{formNights + 1}日</div>
          </div>

          {/* この期間の空き状況 */}
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm">
            {vacLoading ? <span className="text-gray-400 animate-pulse">空き部屋を確認中…</span>
              : !vacancy ? <span className="text-gray-400">期間を入れると空き部屋が出ます</span>
              : freeList.length === 0
                ? <span className="text-red-700 font-bold">この期間に丸ごと空いている部屋はありません</span>
                : <span className="text-slate-700">
                    この期間に空いている部屋：<b className="text-emerald-700">{freeList.length}室</b>
                    <span className="text-xs text-slate-500 ml-2">
                      {freeList.map(v => `${bldLabel(v.building)}${pad2(v.room)}`).join('・')}
                    </span>
                  </span>}
          </div>

          {/* パネルの幅に合わせて 氏名 → 棟・状態 → 部屋 の順に積む */}
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-gray-600 space-y-1 col-span-2">
              <span className="font-semibold">氏名</span>
              <input list="rv-people" value={form.name} onChange={e => patch({ name: e.target.value })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm" placeholder="氏名を選ぶ / 入力" />
              <datalist id="rv-people">{people.map(p => <option key={p.name} value={p.name}>{p.furi}</option>)}</datalist>
            </label>
            <label className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold">棟</span>
              <select value={form.building} onChange={e => patch({ building: e.target.value })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                {buildings.map(b => <option key={b.name} value={b.name}>{bldLabel(b.name)}</option>)}
              </select>
            </label>
            <label className="text-xs text-gray-600 space-y-1 col-span-2 order-last">
              <span className="font-semibold">部屋（○＝この期間ずっと空き）</span>
              <select value={form.room} onChange={e => patch({ room: Number(e.target.value) })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                {(buildings.find(b => b.name === form.building)?.rooms ?? []).map(r => {
                  const v = vacOf(r.building, r.room);
                  const mark = r.staging ? '' : !vacancy ? '' : v?.free ? '　○ 空き' : `　× ${v?.takenBy?.[0]?.name ?? '予約あり'}`;
                  return <option key={r.room} value={r.room}>{pad2(r.room)}号{mark}{r.disabled ? '（使用しない）' : ''}</option>;
                })}
              </select>
            </label>
            <label className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold">状態</span>
              <select value={form.status} onChange={e => patch({ status: e.target.value as '仮予約' | '確定' })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                <option value="仮予約">仮予約</option>
                <option value="確定">確定</option>
              </select>
            </label>
          </div>

          {/* 入退所の時間と送迎区分は別もの。
              パネルの幅に合わせて 入所（時間・送迎）／退所（時間・送迎）／備考 の3段に積む。 */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-3 items-end">
            {/* 時刻は「時」「分」のプルダウン。分は5分刻み。 */}
            <div className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold block">入所時間（初日）</span>
              <TimeSelect value={form.inTime} onChange={v => patch({ inTime: v })} />
            </div>
            {/* 送迎は入所と退所で違うことがあるので別々に選ぶ */}
            <label className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold block">入所の送迎</span>
              <select value={form.soutaiIn} required onChange={e => patch({ soutaiIn: e.target.value as SoutaiKind })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                <SoutaiOptions />
              </select>
            </label>
            <div className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold block">退所時間（最終日）</span>
              <TimeSelect value={form.outTime} onChange={v => patch({ outTime: v })} />
            </div>
            <label className="text-xs text-gray-600 space-y-1">
              <span className="font-semibold block">退所の送迎</span>
              <select value={form.soutaiOut} required onChange={e => patch({ soutaiOut: e.target.value as SoutaiKind })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm bg-white">
                <SoutaiOptions />
              </select>
            </label>
            <label className="text-xs text-gray-600 space-y-1 col-span-2">
              <span className="font-semibold block">備考</span>
              <input type="text" value={form.note} onChange={e => patch({ note: e.target.value })}
                className="w-full border border-gray-200 rounded-md px-2 py-1.5 text-sm" placeholder="連絡事項など" />
            </label>
          </div>
          {(!form.soutaiIn || !form.soutaiOut) && (
            <p className="text-xs font-bold text-red-700">
              ⚠ {!form.soutaiIn && '入所'}{!form.soutaiIn && !form.soutaiOut && '・'}{!form.soutaiOut && '退所'}の送迎が未選択です。
              選んでから保存してください。
            </p>
          )}
          {(SOUTAI_ABBR[form.soutaiIn] || SOUTAI_ABBR[form.soutaiOut]) && (
            <div className="text-xs text-slate-600">
              ※ 表の時刻の前に
              {SOUTAI_ABBR[form.soutaiIn] && <> 入所は <b>{SOUTAI_ABBR[form.soutaiIn]}</b></>}
              {SOUTAI_ABBR[form.soutaiIn] && SOUTAI_ABBR[form.soutaiOut] && '、'}
              {SOUTAI_ABBR[form.soutaiOut] && <> 退所は <b>{SOUTAI_ABBR[form.soutaiOut]}</b></>}
              {' '}と出ます。
            </div>
          )}

          {!nameKnown && (
            <div className="text-xs text-amber-700">
              ※「{form.name}」さんは利用者シートにいません。このまま登録できますが、次回から選べるようにするには利用者シートに足してください。
            </div>
          )}

          {conflicts && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 space-y-2">
              <div className="font-bold">⚠ 予約が重なっています（まだ保存していません）</div>
              <ul className="list-disc pl-5 max-h-32 overflow-y-auto">
                {conflicts.map((c, i) => (
                  <li key={i}>
                    <ConflictLine c={c} />
                  </li>
                ))}
              </ul>
              <button disabled={busy} onClick={() => doSave(true)} className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-40">重なったまま保存する</button>
            </div>
          )}
          </div>

          {/* 保存・削除・閉じるはパネルの下に固定（項目が長くても押しに行かずに済むように） */}
          <div className="flex items-center gap-2 flex-wrap px-4 py-3 border-t border-gray-100 bg-gray-50">
            <button disabled={busy} onClick={() => doSave()} className="px-4 py-2 rounded-lg bg-emerald-500 text-white font-bold hover:bg-emerald-600 disabled:opacity-40">保存</button>
            {form.id && <button disabled={busy} onClick={doDelete} className="px-4 py-2 rounded-lg bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-40">🗑 削除</button>}
            <button disabled={busy} onClick={() => { setForm(null); setConflicts(null); }} className="px-3 py-2 text-gray-500 underline">閉じる</button>
            {busy && <span className="text-sm text-gray-400 animate-pulse">処理中...</span>}
          </div>
        </div>
      )}

      {/* 部屋×日付 */}
      {loading ? <div className="text-sm text-gray-400 animate-pulse p-4">読み込み中...</div> : (
        <div ref={bodyRef} className="rv-chart rv-scroll bg-white rounded-xl border border-gray-100 shadow-sm overflow-auto max-h-[64vh] print:max-h-none"
             onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPreview(null); }}>
          {/* 右端パネルが出ている間は、表の右に同じ幅の余白を足す。
              表が画面幅にちょうど収まっているときでも横にずらせるようにするため。 */}
          <div className="flex w-max">
          {chartTable({ days: dates, dw: dayW, labels: labelGrids.full, main: true })}
          {form && <div className="rv-noprint shrink-0" style={{ width: PANEL_W }} aria-hidden />}
          </div>
        </div>
      )}

      {/* 半月ずつの印刷（A3縦2枚）。押したときだけ組み立てる。画面には出さない。 */}
      {printHalf && !loading && (
        <div className="rv-halves hidden">
          {halves.map(h => (
            <div key={h.key} className="rv-half">
              <div className="mb-1">
                <span className="text-base font-bold">
                  ネオライフサポート　ショートステイ　予約台帳　{year}年{month}月（{h.label} {h.days[0]}日〜{h.days[h.days.length - 1]}日）
                </span>
                <span className="ml-4 text-[10px] font-normal text-gray-600">
                  <span className="rv-lg rv-lg-occ" /> 確定 {rows.filter(r => r.status === '確定').length}件
                  　<span className="rv-lg rv-lg-kari" /> 仮予約 {rows.filter(r => r.status === '仮予約').length}件
                  {occupancy && `　稼働率 ${occupancy.pct}%`}　当月利用者数 {userCount}名　印刷 {today}
                </span>
              </div>
              <div className="rv-halftable">
                {chartTable({ days: h.days, dw: halfDW, labels: h.labels })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 利用者名印刷（A4縦）。押したときだけ組み立てる。画面には出さない。 */}
      {printWhat === 'names' && !loading && (
        <div className="rv-names hidden">
          <div className="mb-2 text-base font-bold">
            ネオライフサポート　ショートステイ　利用者名一覧　{year}年{month}月（{nameList.length}名・あいうえお順）
            <span className="ml-3 text-[10px] font-normal text-gray-600">印刷 {today}</span>
          </div>
          <table>
            <tbody>
              {nameList.map(n => <tr key={n}><td>{n}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}

      {/* この月の予約一覧 */}
      <div className="rv-list bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="rv-listhead print:hidden px-3 py-2 font-bold text-sm bg-gray-50 border-b border-gray-200">
          {year}年{month}月にかかる予約（{rows.length}件）
          <span className="ml-2 font-normal text-xs text-gray-400">あいうえお順</span>
        </div>
        {rows.length === 0 ? (
          <div className="px-3 py-4 text-sm text-gray-400">この月の予約はまだありません。</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 bg-gray-50">
                <th className="px-3 py-1.5">氏名</th><th className="px-2 py-1.5">部屋</th>
                <th className="px-2 py-1.5">期間</th><th className="px-2 py-1.5">泊</th>
                <th className="px-2 py-1.5">状態</th>
                <th className="px-2 py-1.5">入所（送迎）</th><th className="px-2 py-1.5">退所（送迎）</th>
                <th className="px-2 py-1.5">備考</th><th className="rv-noprint px-2 py-1.5"></th>
              </tr>
            </thead>
            <tbody>
              {listRows.map(r => (
                <tr key={r.id} className="border-t border-gray-100">
                  <td className="px-3 py-1.5 font-medium text-gray-800">{r.name}</td>
                  <td className="px-2 py-1.5 text-gray-600">{bldLabel(r.building)}{pad2(r.room)}</td>
                  {/* 紙（A4縦）は幅が足りないので月日だけにする */}
                  <td className="px-2 py-1.5 text-gray-600 tabular-nums whitespace-nowrap">
                    <span className="print:hidden">{r.start} 〜 {r.end}</span>
                    <span className="hidden print:inline">{mdOf(r.start)}〜{mdOf(r.end)}</span>
                  </td>
                  <td className="px-2 py-1.5 text-gray-500 tabular-nums">{nightsOf(r.start, r.end)}</td>
                  <td className="px-2 py-1.5">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${r.status === '確定' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>{r.status}</span>
                  </td>
                  <td className="px-2 py-1.5 text-xs text-gray-600 tabular-nums whitespace-nowrap">
                    {r.inTime} <SoutaiBadge s={r.soutaiIn} />
                  </td>
                  <td className="px-2 py-1.5 text-xs text-gray-600 tabular-nums whitespace-nowrap">
                    {r.outTime} <SoutaiBadge s={r.soutaiOut} />
                  </td>
                  <td className="px-2 py-1.5 text-xs text-gray-500">{r.note}</td>
                  <td className="rv-noprint px-2 py-1.5">
                    <button onClick={() => openEdit(r)} className="text-sky-600 underline text-xs">編集</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <p className="rv-noprint text-xs text-gray-400">
        ※ <b>予約のマスはつまんで動かせます</b>（部屋替えと日付ずらしが同時にできます。塊ごと動き、泊数は変わりません）。
        動かす先が埋まっているときは確認してから動かします。入れ替えたいときは、先に片方を<b>「キャンセル待ち」</b>へ逃がしてください
        （キャンセル待ちは実在しない部屋なので、空き部屋数や空き検索には出ません）。
        移動は「↩ 直前の移動を戻す」、削除は「↩ 削除を取り消す」で、それぞれ直前の1回を取り消せます。
        <b>消した予約は「削除ログ」シートに残る</b>ので、あとから気づいたときも「🗑 削除履歴」からいつでも戻せます
        （消したときと同じ内容・同じ行で戻ります）。
        空きマスをクリックで追加、予約のマスをクリックで編集。期間を入れると、その期間を丸ごと押さえられる部屋が選択肢に「○」で出ます。
        入所時間は初日の名前の上、退所時間は最終日の名前の下に出ます。送迎は4択で、送迎あり以外は時間の前に略号が付きます
        （家族送迎＝<b>FA</b>、デイ送迎＝<b>DS</b>、他デイ送迎＝<b>他DS</b>）。
        ※ タッチ操作ではドラッグできないので、その場合は編集フォームで部屋と期間を直してください。
      </p>
    </div>
  );
}
