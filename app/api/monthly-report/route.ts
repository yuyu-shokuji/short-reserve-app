import { NextRequest, NextResponse } from 'next/server';
import { buildMonthlyReport } from '@/lib/monthly-report';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';   // exceljs は Node の Buffer を使うので Edge では動かない

/** 月間報告書（その月の利用者の人数分・1人1シート）を xlsx で返す。/api/monthly-report?ym=2027-01 */
export async function GET(req: NextRequest) {
  try {
    const { buffer, filename, count } = await buildMonthlyReport(req.nextUrl.searchParams.get('ym') ?? '');
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="monthly.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'X-Count': String(count),
        'Cache-Control': 'no-store',
      },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
