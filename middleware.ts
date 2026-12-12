import { NextRequest, NextResponse } from 'next/server';

// 2026-12-12 予約台帳は食事管理アプリのショート画面へ統合した。
// このアプリはもう使わない：画面はすべて統合先へ移し、API は書き込みも含めて止める
// （古い画面を開いたままの人が保存しても、本番シートに書かないように）。
const MOVED_TO = 'https://meal-app-eta-nine.vercel.app/short';

export function middleware(req: NextRequest) {
  if (req.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: `予約台帳は食事管理アプリへ移りました。${MOVED_TO} を開いてください（「ショート用」のパスワード）。` },
      { status: 410 },
    );
  }
  // 307（一時的）にしておく：308 はブラウザが覚えてしまい、戻したくなっても戻せない
  return NextResponse.redirect(MOVED_TO, 307);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.ico).*)'],
};
