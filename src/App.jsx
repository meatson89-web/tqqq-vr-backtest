import { useState, useMemo, useRef, useEffect } from 'react'
import {
  ResponsiveContainer, ComposedChart, Area, Line, Scatter, ReferenceArea,
  XAxis, YAxis, Tooltip, CartesianGrid,
} from 'recharts'
import {
  getRollingWindows, runFinalBacktest, DEFAULT_SETTINGS, DATA_START, DATA_END,
  SIM_START, dataForSource,
  getBoosterStatus, getSellConditionStatus, checkGainCondition, getRegimeStatus,
  throttlePctForRsi, throttleFirstTier,
} from './lib/backtest'
import Monitor from './monitor/Monitor.jsx'
import DrawdownRecord from './drawdown/DrawdownRecord.jsx'
import DrawdownMonitor from './drawdown/DrawdownMonitor.jsx'
import SoxlSummary from './soxl/SoxlSummary.jsx'
import SoxlBoard from './soxl/SoxlBoard.jsx'
import './App.css'

// 주식 영역 색. 과열 스로틀 구간만 주황으로 갈아끼운다.
// 부스터 세로 음영(#f59e0b, 투명도 0.14)과 구분되도록 더 진한 주황을 쓴다.
const STOCK_COLOR = '#10b981'
const HOT_COLOR = '#f97316'
const PRICE_COLOR = '#38bdf8'
// 나스닥100이 200일선 아래인 구간(POOL 지출 정지) 음영.
// 부스터 주황과 반대 의미라 대비되는 청회색을 쓴다.
const REGIME_COLOR = '#64748b'

function fmtPct(v) {
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
}
function fmtB(v) {
  return `${(v / 1e8).toFixed(2)}억`
}
function fmtMonthYear(d) {
  return d.slice(0, 7).replace('-', '.')
}
// 롤링 윈도우의 id는 숫자, 직접 기간 조회는 `custom-...` 문자열이라 타입이 섞인다.
// 두 화면이 같은 판정을 각자 하다가 한쪽이 숫자에 startsWith를 호출해 앱이 죽었다.
function isCustomWindow(win) {
  return String(win.id).startsWith('custom-')
}

// 매도 RSI만 파라미터 패널에서 조정 가능하므로 settings에서 읽는다.
const rulesOf = settings => [
  { label: 'MA 기간', value: '180일' },
  { label: '이격도 기준', value: '> 40%' },
  { label: 'RSI(14)', value: `≥ ${settings.sellRsi}` },
  { label: '수익률 기준', value: '≥ 25%' },
  { label: '매도 비율', value: '주식 70%' },
  { label: '단계매도', value: settings.tierEnabled ? `이격도 > ${settings.tierDisp}% · RSI ≥ ${settings.tierRsi} → ${Math.round(settings.tierSellFrac * 100)}% 먼저` : '사용 안 함' },
  { label: '매도 쿨다운', value: '10거래일' },
  { label: '과열 스로틀', value: 'RSI ≥ 70 → POOL 0%' },
  { label: '추세국면', value: settings.regimeEnabled ? `QQQ < ${settings.regimeMaLen}일선 → POOL 정지` : '사용 안 함' },
  { label: '거래비용', value: `편도 ${settings.feePct}%` },
]

function RulesPanel({ settings }) {
  return (
    <div className="rules-panel">
      <div className="rules-grid">
        {rulesOf(settings).map(r => (
          <div key={r.label} className="rule-item">
            <div className="rule-label">{r.label}</div>
            <div className="rule-value">{r.value}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

function StrategyInfo() {
  return (
    <div className="rules-panel info-panel-static">
      <h3 className="panel-heading">전략 설명</h3>
      <div className="info-body">
        <p>
          <b>수치 기준</b> — 옵션별 검증 수치는 2026-11-27 데이터, 단계매도를 켠 기본값으로 재측정했습니다. 날짜를 밝힌 개별 실험과
          특정 사건 설명은 그 시점 설정의 측정값입니다. 데이터가 쌓이면 이 글의 수치와 화면의 계산값은 조금씩 달라집니다.
          2026-11 감사 뒤 기본값이 세 가지 바뀌었고(추세국면 잠금을 당일 종가로 판정, 편도 거래비용 0.1% 반영,
          MDD를 적립금 제외 기준으로 계산), 옵션별 검증 수치와 매도 RSI 표는 그 기준으로 다시 쟀습니다.
        </p>
        <p>
          <b>이 숫자를 얼마나 믿어도 되나 (2026-11 감사)</b> — 계산 자체는 이 코드를 쓰지 않고 다시 짠 엔진과
          47개 사례에서 일치합니다. 하지만 <b>최종자산 숫자 하나는 정확한 값이 아닙니다.</b> 전체 구간 1027.1억은
          적립 요일(월~금)과 부스터 낙폭(-28~-32%)만 바꾼 25가지 중 하나이고, 그 25가지는{' '}
          <b>608억~1367억(중앙 1006억)</b>에 걸쳐 있습니다. 부스터가 <i>주 1회 하루의 종가</i>로 POOL 전액 투입을
          정하기 때문입니다. 신호를 하루 늦춰 전일 종가로 판정하면 643.5억(-37.3%)입니다.
          화면에서 못 바꾸는 고정 상수도 평평하지 않습니다 — 이격도 기간 180일을 162일·198일로 바꾸면 -35%·-16%,
          이격도 임계 40%를 36%·44%로 바꾸면 -19%·-36%로 <i>고원이 아니라 봉우리</i>입니다(매도 비율 70%는 56%·84%에서
          -15%·+17%, POOL 5%는 4%·6%에서 -8%·+3%로 이쪽도 평평하지 않습니다). 최종자산의 약 60%가 부스터 6건에서 나오고, 2021-11-19 70% 매도 한 건을
          놓치면 612억으로 40% 줄어듭니다. 5년 창을 월 단위로 촘촘히 밀면 TQQQ 단순 적립을 이기는 비율이
          2010년 이후 시작 57%, 1999~2010년 시작(합성) 30%이고(10년 창은 90%·23%),
          {' '}<b>하위 10% 결과와 원금 손실 확률(5년 창 19%)은 TQQQ 단순 적립과 같습니다</b> — 이 전략은 나쁜 시대를
          막아주지 않고 좋은 시대에 위쪽을 얹는 구조입니다. 백테스트 상세 화면의 총자산 아래에 이 범위를 창마다 같이 표시합니다.
        </p>
        <p>
          <b>계산에 깔린 가정</b> — ① RSI·이격도·부스터 낙폭·추세국면을 <i>당일 종가</i>로 판정하고 같은 종가에
          체결합니다(장 마감 직전에 판단해 주문한다는 가정). ② 거래비용은 편도 0.1%이고 파라미터 패널에서 바꿀 수
          있습니다(0%면 1044.9억, 0.25%면 1001.0억). ③ 환율은 1,350원 고정이라 환율 변동과 환차익 과세는 반영하지
          않습니다. ④ POOL 현금의 이자는 0%입니다(전략에 불리한 쪽 가정). ⑤ 수요일이 휴장인 주(16.7년 중 11주)는
          적립과 재투자를 건너뜁니다. ⑥ 가격은 배당 재투자를 가정한 수정주가이고, 수백억 원을 하루 종가에 체결할 때의
          시장 충격은 반영하지 않습니다. ⑦ MDD는 적립금을 뺀 단위가치 기준입니다 — 총자산 기준은 새로 넣은 적립금이
          낙폭을 메워 5년 창에서 최대 10%p 얕게 나옵니다.
        </p>
        <p>
          <b>이 페이지의 수치를 어떻게 읽어야 하나</b> — 아래 검증 수치는 전부 <i>세후</i>이고,
          왼쪽 "5년 롤링 윈도우" 화면과 같은 창 23개(합성 11 + 실제 12, 5년 창을 1년씩 슬라이드)
          기준입니다. <b>창 23개는 검증 23회가 아닙니다.</b> 이웃끼리 4년씩 겹치므로 실질 독립
          표본은 전체 27.4년 ÷ 창 5년 = 5개(카키색 카드)뿐입니다. 그래서 신뢰구간은 겹치는
          만큼을 한 덩어리로 묶는 블록 부트스트랩으로 냅니다 — 23개를 독립 표본처럼 세면
          구간이 실제보다 좁게 나옵니다.
          {' '}<b>창을 왜 이렇게 잘랐나</b> — 예전에는 분기 슬라이드 46개를 썼는데, 이웃끼리 95%가
          겹쳐 신뢰구간이 2.6배 좁게 나왔습니다(1년 슬라이드는 1.3배). 반대로 아예 안 겹치게
          3등분하면 자르는 위치에 휘둘립니다 — 368가지 절단 위치를 전수로 돌리니 같은 규칙의
          평균 개선폭이 +0.16%~+4.08%로 3.91%p 흔들렸습니다(1년 슬라이드는 2.49%p).
          1년 슬라이드가 그 둘 사이의 절충입니다. (<code>scripts/window-design.mjs</code>)
        </p>
        <p>
          <b>매수</b> — 시작일에 초기 투입금을 일시 매수하고, 이후 매주 수요일마다 정액을 적립매수합니다.
        </p>
        <p>
          <b>매도</b> — <i>주가가 180일 이동평균보다 40%를 초과해서 높고</i>, <i>RSI(14)가 매도 임계 이상</i>이고,
          <i> 평단가 대비 수익률이 25% 이상</i>인 세 조건을 동시에 만족하면 보유 주식의 70%를 매도합니다.
          매도 직후 10거래일 동안은 재매도하지 않습니다(쿨다운).
          매도 RSI 임계는 상단 파라미터 패널에서 조정할 수 있고 기본값은 73입니다.
        </p>
        <p>
          <b>매도 RSI 임계 — 23창 재측정</b> (73 대비 세후 총자산 차이, 단계매도 1단도 같은 RSI를 씁니다). 아래로 내리는 건 확실히
          나쁘고, 올리는 건 평균은 좋아지기도 하지만 신뢰구간이 벌어지고 75에서 한 번 꺼집니다.
        </p>
        <table className="sell-table" style={{ marginTop: 0 }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>매도 RSI</th>
              <th>23창 평균</th><th>개선</th><th>블록 95% CI</th>
              <th>독립 5창</th><th>QLD</th><th>전체구간 세후</th><th>매도수</th>
            </tr>
          </thead>
          <tbody>
            {[
              ['70', '-6.9%', '6/23', '[-13.5, -1.3]', '-6.6% (0/5)', '-1.8%', '737.9억', '41회'],
              ['72', '-2.8%', '1/23', '[-5.8, -0.6]', '-1.2% (0/5)', '-0.7%', '895.6억', '34회'],
              ['73 (현재)', '—', '—', '—', '—', '—', '1027.1억', '31회'],
              ['74', '+1.2%', '10/23', '[-1.1, 4.5]', '+3.1% (2/5)', '+0.6%', '1059.8억', '30회'],
              ['75', '-1.5%', '11/23', '[-12.3, 9.2]', '-1.9% (2/5)', '+0.7%', '813.1억', '25회'],
              ['76', '+2.9%', '11/23', '[-3.2, 11.0]', '+2.6% (2/5)', '+0.8%', '1171.5억', '23회'],
              ['78', '+2.8%', '9/23', '[-4.7, 12.6]', '+4.7% (2/5)', '+2.3%', '1098.1억', '20회'],
              ['80', '+0.0%', '12/23', '—', '+0.2%', '—', '705.8억', '13회'],
              ['85', '-2.5%', '10/23', '—', '+5.6%', '—', '434.1억', '2회'],
              ['90+ (사실상 매도 없음)', '-1.0%', '10/23', '—', '+7.3%', '—', '494.9억', '0회'],
            ].map(r => (
              <tr key={r[0]} className={r[0].startsWith('73') ? 'row-current' : undefined}>
                {r.map((c, i) => <td key={i} style={i === 0 ? { textAlign: 'left' } : undefined}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          <b>확실한 것</b> — <i>72 이하로 내리면 안 됩니다.</i> 70은 23창 평균 -6.9%, 독립 5창에서 0/5,
          QLD에서도 -1.8%로 세 데이터가 모두 같은 방향입니다. 자주 팔면 세금만 내고 반등에 못 올라탑니다.
          {' '}<i>80 이상도 안 됩니다.</i> 매도가 13회 이하로 줄면서 전체 구간이 78의 1098.1억에서
          80은 705.8억, 82는 456.5억으로 무너지고, 90 이상은 매도가 아예 안 걸려 순수 적립식(494.9억)과 같아집니다.
          즉 <b>내부 최적점이 실제로 존재하며 대략 74~78 사이</b>입니다. 다만 그 안의 75는 23창 -1.5%, 전체 구간 MDD -75.1%로 구멍입니다.
        </p>
        <p>
          <b>불확실한 것 — 그 안에서 어디인지.</b> 지표마다 봉우리가 다릅니다: 전체 구간은 76(1171.5억, 78은 1098.1억, 74는 1059.8억),
          23창 평균은 76(+2.9%)·78(+2.8%), 독립 5창은 78(+4.7%)에서 정점입니다. 게다가 74부터
          <b> 신뢰구간이 0을 포함합니다</b>(74는 [-1.1, 4.5], 76은 [-3.2, 11.0]). 평균을 끌어올리는 건 소수의 창,
          특히 합성 2009-03~2014-03 한 창입니다(74에서 +21.2%, 78에서 +31.8%).
          {' '}<b>기본값을 73으로 두는 이유</b> — 74~78 중 신뢰구간이 0을 벗어나는 값이 없고, 개선폭이 작으며
          이미 한 번 최적화한 파라미터를 같은 데이터로 또 옮기는 것이라 과최적화 위험이 누적됩니다. 74~78로 올리고 싶다면 파라미터 패널에서
          직접 바꿔 확인해 보세요. 다만 75 이상은 전체 구간 MDD가 -58.0%에서 -61%(76·78) ~ -75%(75)로 나빠집니다.
          2026-11 감사에서 학습(합성 1999~2010)·검증(실제 2010~)으로 나눠 다시 봤을 때도 74·76은 검증 구간에서만
          좋아지고 학습 구간에서는 차이가 없어 통과하지 못했습니다. 73은 좋은 구간(74~78)의 아래쪽 끝이고
          72 이하와 80 이상에서 절벽이라, 평평한 고원이 아니라 좁은 능선입니다.
          (<code>scripts/sweep-sellrsi.mjs</code>)
        </p>
        <p>
          <b>POOL 재투자</b> — 매도로 확보한 현금은 POOL에 쌓이고, 매주 수요일 POOL 잔고의 5%가
          정액 적립금과 함께 재투자됩니다(그날 RSI가 70 이상이면 아래 <i>과열 스로틀</i>에 따라 0%).
        </p>
        <p>
          <b>양도소득세</b> — 일반 해외주식 계좌 기준으로 연간 실현손익을 합산해 250만원을 공제한
          뒤 22%를 이듬해 5월에 납부하는 것으로 계산합니다. 이 전략은 이익 실현 매도를 반복하므로
          세금 영향이 큽니다. 2010~2026 전체 구간(납입 8.36억) 기준으로,
          매도를 전혀 하지 않는 단순 적립식은 <b>494.9억</b>인데
          이 전략은 세금이 없다고 가정하면 <b>2336.2억(4.72배)</b>, 실제로 세금을 내고 굴리면
          {' '}<b>1027.1억(2.08배)</b>입니다. 누적 납세액이 325.6억입니다.
          <b> 세금이 우위를 4.72배에서 2.08배로 깎지만 역전시키지는 않습니다.</b>{' '}
          (예전 설명에 "세후로는 역전된다"고 적혀 있었으나 현재 설정에서는 사실이 아니라 바로잡았습니다.)
          그래도 세금을 빼고 본 수치는 실제로 손에 남는 금액이 아니므로, 이 페이지의 모든 판정은 세후로 합니다.
        </p>
        <p>
          <b>POOL 부스터</b> — 최근 N거래일(기본 252일 = 1년) 고점 대비 설정한 낙폭(기본 -30%) 이상
          하락한 주에는, 평소 5%였던 POOL 재투자 비율을 설정한 값(기본 50%)까지 올려서 급락 구간에
          더 공격적으로 재투자합니다.
          <b> 강도를 60%에서 100%로 올렸습니다</b> — 25%로는 발동해도 바닥에서 현금이 절반 남았습니다
          (2020-03-20 저점의 POOL 비중 55.3%). 60%면 18.5%까지 내려가고, 25~100% 전 구간이 단조롭게
          개선됩니다. 예전에는 100%가 한 주에 전액을 써버려 급반등 구간에서 꺾인다는 이유로 60%에
          머물렀는데, 추세국면 필터를 켠 지금은 그 단점이 사라졌습니다 — 200일선 아래에서는 POOL
          지출이 멈추므로 하락 도중에 실탄이 마르지 않습니다. 23창 재측정(2026-09-02 데이터)에서
          100%는 60% 대비 평균 <b>+2.7%</b>, 독립 5창 <b>+4.0%</b>, <b>나빠진 창 0개</b>,
          실제 전체구간 <b>+22.9%</b>였고 MDD(-66.6%→-66.9%)와 잔존율(83%)은 사실상 그대로입니다.
          {' '}<b>2026-11-30부터 기본값은 50%입니다(사용자 결정).</b> 한 번에 다 쓰지 않고 POOL을 남겨 두려는 선택이며,
          23창 재측정에서 100% 대비 평균 -2.8%, 실제 데이터 창 -5.3%(4개 개선·9개 악화), MDD는 0.2%p 개선입니다.
          다른 문단의 수치는 100%로 잰 값입니다.
          다만 이 이점은 추세국면 필터가 켜져 있을 때만 유효합니다 — 끄면 23창 평균 -0.3%,
          최악 창 -9.3%로 뒤집힙니다.
          {' '}<b>검증(23창 기준)</b> — 끄기 대비 평균 <b>+15.2%</b>(중앙값은 +0.0%), 블록 95% 신뢰구간 [-4.4, 39.8]로 <b>0을 포함합니다</b>.
          23창 중 8개 개선·10개 차이 없음·악화 5개. 전체 구간은 401.8억 → 1027.1억(+155.6%)로
          이 화면에서 가장 효과가 큰 옵션입니다.
          <b> 다만 대가가 분명합니다</b> — MDD가 -52.9%에서 <b>-58.0%로 나빠집니다.</b> 바닥에서 현금을
          쏟아붓는 규칙이니 당연한 결과입니다. 그리고 국면을 심하게 탑니다: 실제 12창은 7개 개선인데
          합성 11창은 1개뿐이고, 독립 5창에서는 3/5입니다(닷컴 -26.5%, 금융위기 -31.5%, 2009~2014 +16.9%).
          {' '}<i>급락 뒤 빠른 반등</i>이 오는 국면에서만 값을 합니다.
          {' '}<b>가장 큰 약점은 판정이 주 1회 하루의 종가라는 점입니다</b> — 적립 요일만 바꿔도 전체 구간이
          696억(화)~1181억(월)으로 갈립니다. 예를 들어 2020-03-04(수)는 고점 대비 -24.7%라 부스터가 꺼져 있었는데
          전날은 -32.9%, 다음 날은 -31.3%였습니다. 하루만 달랐어도 POOL 약 58억이 폭락 직전에 전부 들어갔습니다.
          비율을 50%로 줄이거나 2주 연속 확인을 두면 요일 차이는 줄지만 평균이 9~21% 깎여 채택하지 않았습니다.
        </p>
        <p>
          <b>기준 고점 기간을 60일에서 252일(1년)로 바꿨습니다 (2026-09-06).</b> 60일 고점은 긴 침체의
          바닥 다지기 국면에서 저절로 리셋됩니다 — 가격이 최근 고점 근처에 머물러 -30% 조건이 영영
          발동 불가가 됩니다. 1년 고점은 침체 전 고점이 남아 있어 조건이 계속 무장된 상태로 유지되고,
          추세국면 잠금이 풀리는 첫 주, 즉 복구 초입에서 POOL을 씁니다.
          {' '}<b>구조</b> — 252일 고점은 항상 60일 고점보다 크거나 같으므로, 이 변경은 발동 조건을
          <i> 추가만 하고 제거하지 않습니다</i>(합성·실제 전 구간에서 "60일은 무장인데 252일은 아닌 날"
          0건). 하방 경로는 "새로 산 날이 나빴다" 하나뿐이고, 그 경로는 추세국면 필터가 이미 막습니다.
          {' '}<b>근거</b> — 27년 합성 표본에서 252일에서만 무장하는 날은 807거래일(78개 구간)이고,
          그 날들의 전방 126일 수익률 중앙값은 <b>+33.5%</b>로 무조건 기저 +17.9%의 약 1.9배입니다.
          5년 롤링 창을 2주 간격 564창까지 촘촘하게 깔면 평균 <b>+2.0%</b>, 이긴 창 평균 +12.5% ·
          진 창 평균 -2.0%로 <b>손익비 약 6배</b>입니다.
          {' '}<b>믿지 말아야 할 부분</b> — 승률은 근거가 아닙니다. 23창에서 5승/3패로 보이지만
          격자를 촘촘하게 하면 <b>105승/97패/362무</b>, 사실상 동전던지기입니다. 평균이 양수인 것은
          순전히 손익비 덕입니다. 최악 창도 격자에 따라 -4.8%에서 <b>-10.7%</b>까지 벌어집니다.
          실제 TQQQ 데이터만 보면 16.5년 중 <b>2023-02-08 단 하루</b>의 의사결정이 전체구간 +18.4%의
          전부이고, 그 하루를 빼면 차이가 정확히 0입니다. 252일을 120일보다 선호할 근거는 합성 데이터의
          2009년 금융위기 재진입 2건뿐입니다(실제 데이터 47창에서 120일과 252일은 완전히 동일).
          블록 부트스트랩 95% 신뢰구간은 어떤 격자에서도 <b>0을 포함</b>합니다 — 통계적 유의성은 없고,
          이 변경은 "메커니즘과 사건 몇 건"에 대한 판단입니다. 되돌리려면 이 칸을 60으로 되돌리면 됩니다.
        </p>
        <p>
          <b>주의 — 재투자 "속도"를 무조건 올리면 안 됩니다.</b> 평상시 재투자율(5%)을 10~15%로
          올리는 실험은 모두 크게 나빠졌습니다. 매도는 RSI가 높은 <i>고점</i>에서 일어나므로, 빨리
          재투입하면 방금 판 가격에 도로 사게 됩니다. 5%의 굼뜸은 과열이 식기를 기다리는 장치입니다.
          부스터가 효과적인 이유는 빠르기 때문이 아니라 <i>이미 크게 빠진 뒤에만</i> 빠르기 때문입니다.
        </p>
        <p>
          <b>과열 스로틀</b> — 수요일 그날의 RSI(14)가 <i>70 이상이면 POOL 재투자를 아예 하지
          않습니다</i>(0%). 정액 적립금은 그대로 들어가고 POOL 부분만 멈춥니다. 부스터가 켜진
          주에는 적용되지 않습니다(고점 대비 -30% 급락 상황이라 RSI가 애초에 낮아 겹치지 않습니다).
          {' '}<b>이유</b> — 매도는 RSI 73 부근에서 일어나므로 매도 직후 몇 주는 POOL이 크고 RSI는
          아직 높습니다. 이때 평소대로 5%를 사면 방금 판 가격 근처에서 되사서 평단가를 올리고,
          곧 오는 조정을 그대로 맞습니다. 전체 866주 중 98주(11%)에서 발동합니다.
        </p>
        <p>
          <b>과열 스로틀 검증(23창 기준)</b> — 끄기 대비 평균 <b>+0.9%</b>, 중앙 +0.0%,
          블록 부트스트랩 95% 신뢰구간 [-0.3, 2.5]으로 <b>0을 포함하고</b>(거래비용과 당일 종가 잠금을 반영하기 전에는
          [0.1, 2.7]로 간신히 벗어났습니다), 23창 중 13개에서 개선됩니다.
          실제 12창만 보면 +1.8%(7개 개선), 합성 11창은 -0.1%(6개 개선)입니다.
          전체 구간은 <b>952.4억 → 1027.1억(+7.8%)</b>이고 MDD는 -58.0%로 변화가 없습니다.
          {' '}<b>"그냥 덜 사서" 좋아진 게 아닙니다.</b> 이 규칙은 총 POOL 재투자액을 줄이지
          않습니다 — 오히려 2.8% 늘어납니다. 과열 때 안 쓴 돈이 POOL에 남아 잔고가 커지고,
          나중에 그 큰 잔고의 5%로 더 많이 들어가기 때문입니다. 즉 <i>금액이 아니라 타이밍만
          옮긴 것</i>입니다. RSI 조건 없이 상시 2.5%로 낮추기만 한 대조군은 같은 23창에서 평균
          <b> -3.1%로 오히려 나빠지고 신뢰구간도 [-9.1, 1.8]로 0을 포함</b>합니다. 독립 5창 평균은 -5.2%,
          2015~2020 구간은 -6.0%입니다. 즉 효과는 덜 사는 데서 나오지 않고 <i>RSI 조건의 타이밍</i>에서 나옵니다.
          다만 부스터를 끄면 효과가 사라집니다(전체 구간 +0.0%). 이익 대부분이 "아낀 현금이 바닥에서 쓰이는" 경로에서 나옵니다.
        </p>
        <p>
          <b>과열 스로틀 — 믿지 말아야 할 부분.</b> 임계값 68~72는 결과가 평평한 고원이라
          단일 봉우리에 맞춘 값은 아닙니다. 다만 <i>68 아래로 내리면 단조롭게 나빠집니다</i> —
          RSI 65~70은 과열이 아니라 그냥 강세여서, 그 구간에서 덜 사는 건 위 대조군과 같은
          행동이 됩니다(65 이상 2.5%를 1단으로 덧붙이면 전체 구간이 +10.4%→+10.1%로 내려가고
          신뢰구간이 0을 포함하게 됩니다).
          {' '}<b>독립 5창으로 좁히면 평균이 -0.0%로 사라지고 그중 둘(2009-03~2014-03, 2015-02~2020-02)은 -1.7%·-1.2%입니다.</b>{' '}
          국면 의존적인 규칙이지 보편적 개선이 아닙니다 — 실제 12창 중 악화된 5개는 전부
          2010-02~2015-02 시작창(저변동 우상향 국면)에 몰려 있고 최대 손실이 -1.2%인 반면,
          2016-02~2019-02 시작창은 +4.9~+5.6%입니다. 작고 잦은 손실과 크고 드문 이익을
          맞바꾸는 보험에 가깝습니다.
          {' '}<b>표본외 근거는 절반만 있습니다</b> — 합성 데이터가 실제와 겹치는 구간에서
          기준선 총자산은 1~4%, 개선폭은 0.0~0.2%p 오차로 재현되므로 합성 자체는 믿을 만합니다.
          그런데 실제 데이터가 아예 없는 1999~2005 시작창 24개에서는 결과가 정확히 <b>±0.0%</b>입니다.
          그 국면은 5년간 매도가 중앙값 2회에 그치고 POOL이 총자산의 6%까지밖에 안 쌓여서
          스로틀이 건드릴 대상이 없습니다 — 반증이 아니라 <i>무효과</i>입니다. 반면 금융위기를
          지나는 2005~2010 시작창 20개는 20개 전부 개선(+1.4%)됐습니다. 즉 <b>POOL이 의미 있는
          크기로 쌓이는 국면에서만 검증됐고, 그렇지 않은 국면에서는 아무 일도 일어나지 않습니다.</b>{' '}
          이익의 약 2/3은 부스터와의 상승효과에서 나오므로 부스터를 끄면 효과도 함께 줄어듭니다.
        </p>
        <p>
          <b>완화매도(옵션, 2026-11-30부터 기본 꺼짐)</b> — 마지막 수익실현 매도로부터 설정한 개월 수(기본 7개월) 이상
          지나면, RSI·이격도 기준을 설정한 폭만큼 낮춰서(수익률 25% 기준은 그대로) 매도를
          시도합니다. 이때는 보유 주식을 70%가 아니라 설정한 작은 비율(기본 5%)만 팔아
          POOL을 조금씩 확보합니다.
          {' '}<b>검증(23창 기준)</b> — 끄기 대비 평균 <b>+0.8%</b>, 중앙 +0.3%, 블록 95% 신뢰구간
          [-0.1, 1.9]로 <b>0을 포함합니다.</b> 23창 중 14개 개선. 전체 구간은 996.3억 → 1027.1억(+3.1%)이고 MDD 변화는 없습니다.
          <b> 독립 5창에서는 3/5에 그칩니다</b>(닷컴 +0.0%, 금융위기 +0.3%, 2009~2014 <b>-1.0%</b>,
          2015~2020 +9.3%, 2020~2025 +1.2%). 효과의 크기가 다른 옵션에 비해 작고, 완화 파라미터를
          이웃 값으로 바꿔도 전체 결과가 1.1배 안에서만 움직입니다. 확정된 개선으로 보지 마세요.
          {' '}다른 문단의 수치는 완화매도를 켠 상태로 잰 값입니다.
        </p>
        <p>
          <b>단계매도(기본 켜짐, 2026-11-29)</b> — 이격도 40%에 못 닿고 꺾이는 상승에서도 일부는 실현하려는 절충안입니다.
          이격도가 35%를 넘으면(RSI ≥ 73, 수익률 25% 조건은 같음. 1단 RSI는 입력 칸에서 바꿀 수 있고, 2단은 기본 매도 RSI를 그대로 씀) 보유 주식의 20%를 먼저 팔고, 40%를 넘으면 기존대로 70%를 팝니다.
          두 단계는 상승 한 번에 한 번씩만 걸리고, 이격도가 20% 아래로 내려오면 다시 걸립니다.
          두 번째 단계(40%·70%)는 끈 상태와 똑같이 쿨다운 10거래일 뒤 다시 걸립니다.
          {' '}<b>검증(23창 기준)</b> — 끄기 대비 평균 <b>-0.8%</b>, 중앙 -0.1%, 실제 데이터 12창 평균 <b>-2.4%</b>(1개 개선·8개 악화),
          최악 창 -9.8%, 최고 창 +10.2%, MDD는 0.3%p 개선에 그칩니다. 1단 매도가 2024-06·2025-09처럼 하락 전에 걸리기도 했지만
          2017-03·2023-12처럼 큰 상승 직전에 걸리기도 했습니다. <b>성과를 올리는 규칙이 아니라, 실제 창 기준 2% 남짓의 비용을 내고
          40% 전에 일부라도 실현하는 장치입니다.</b> 1단 RSI를 60~82로 바꿔 봐도 실제 창 평균이 0 이상인 값은 없었고(76이 -1.8%로
          가장 덜 나쁘지만 15년간 4번만 걸림), RSI 조건을 낮추거나 1단을 33%로 낮추면 더 나빠졌습니다.
        </p>
        <p>
          <b>추세국면 필터</b> — 나스닥100(QQQ)의 <i>당일</i> 종가가 200일선 아래인
          동안 <b>부스터와 POOL 재투자를 모두 멈춥니다</b>. 주간 정액 적립금은 그대로
          들어가고, <b>매도는 전혀 하지 않는 순수 매수측 규칙</b>입니다. 선 위로 돌아와 3거래일
          연속 유지되면 해제되며 복귀 후 가속 매수는 하지 않습니다. 차트의 청회색 세로 음영이 이 구간입니다.
        </p>
        <p>
          <b>잠금 판정을 전일 종가에서 당일 종가로 바꿨습니다 (2026-11 감사).</b> RSI·이격도·부스터 낙폭은 모두 당일
          종가로 판정하는데 잠금만 전일 종가라, <i>TQQQ는 이미 -30%인데 QQQ가 그날 처음 200일선을 깬 날</i>에는
          부스터가 잠금보다 먼저 터질 수 있었습니다. 수요일에는 그런 날이 없었지만 2022-01-20(목)이 정확히 그런
          날이라, 적립 요일만 목요일로 바꾸면 전체 구간이 464억(MDD -82%)으로 무너졌습니다. 당일 종가로 맞추면
          같은 목요일이 920억(MDD -60%)이고, 5개 요일의 최저가 464억 → 696억이 됩니다.
          {' '}<b>대가</b> — 지금 쓰는 수요일 기준으로는 오히려 조금 손해입니다. 전체 구간 1036.1억 → 1027.1억(-0.9%),
          23창 평균 -1.8%(개선 1·악화 13)이고, 합성 2008-03·2009-03 시작창은 -17~-18%입니다. 즉 수익을 올리는 변경이
          아니라 <i>요일 운에 대한 보험</i>이며, 근거는 2010년 이후 데이터에만 있습니다. 되돌리려면
          {' '}<code>regimeSameDay: false</code> 한 줄입니다. 이 아래 문단들의 날짜별 사건 서술은 전일 종가 방식일 때의 측정입니다.
        </p>
        <p>
          <b>왜 매도가 아니라 매수를 막는가</b> (도입 당시 설정 기준) — 2019-02~2024-02 창의 총자산 고점(19.97억,
          2021-12-27)에서 <b>주식비중은 이미 32.1%였고 현금이 67.9%였습니다.</b> 그런데도 MDD가
          -79.1%였습니다. 고점부터 저점까지 <b>부스터가 10.61억을 하락장에 재투입</b>했기 때문입니다.
          팔 주식이 부족한 게 아니라 <i>현금을 하락 도중에 다 쓴 것</i>이므로, 세금 22%를 물고
          더 파는 것보다 안 쓰게 막는 쪽이 쌉니다. 실제로 2022-01-26 하루에 POOL 11.05억의 60%인
          <b>6.63억이 하락 초입에 투입</b>됐고, 이 규칙은 바로 그걸 막습니다.
        </p>
        <p>
          <b>성과 — 연속 경로에서는 크게 이기고, 5년 창은 절반 넘게 집니다.</b> 둘 다 사실이라 같이 적습니다.
          연속 경로(실제로 겪는 모습)는 실제 TQQQ 2010-2026 기준 <b>760.14억/MDD -80.6% → 1027.12억/MDD -58.0%</b>,
          합성 1999-2026 기준 1351.51억 → 2007.95억(+48.6%)입니다. 5년 창 23개로 세면
          <b>평균 +4.2%지만 중앙값 -0.1%, 7승 12패</b>입니다. 평균은 2018~2021 시작창(+22.3~+64.6%)이 끌어올린 값이고,
          2022가 없는 창에서는 집니다(2009-03창 -28.4%, 2008-03창 -26.8%, 2010-02창 -11.4%).
          창이 매번 1억으로 새로 시작해서 2022를 피한 이득이 창 밖으로 못 넘어가기 때문입니다.
          <b> 평시에 조금씩 내고 10년에 한 번 크게 받는 보험</b>으로 보는 게 정확합니다.
        </p>
        <p>
          <b>잠금은 즉시, 해제는 확인 후.</b> 장기 하락은 200일선을 한 번만 넘지 않습니다. 즉시 해제로
          두면 2022년 하락 한 덩어리가 <b>6조각</b>으로 쪼개지고, 그 틈(2022-02-02 2거래일,
          2022-03-30 1거래일)에 <b>수요일이 정확히 2번</b> 낍니다. 그 주는 잠금이 풀려 부스터가
          살아 있었습니다. 실제로는 그날 부스터 조건이 꺼져 있어 유출이 없었지만, 그때 POOL이
          10.24억·9.73억이었으니 조건만 맞았으면 6억이 하락 도중에 나갔습니다 — 운이었지 설계가
          아니었습니다. 그래서 <b>해제 확인일수 3거래일</b>을 뒀습니다(1→6조각, 2→3조각, 3→1조각. 당일 종가로 판정하는 지금은 1→5조각, 2→2조각, 3→1조각입니다).
          진입 타이밍은 건드리지 않으므로 2022-01-26을 잡는 능력은 그대로입니다.
          다만 <b>어떤 값으로도 모든 약세장이 한 덩어리가 되지는 않습니다</b> — 2015-08~2016-07
          횡보장은 확인일수 10에서도 4조각입니다. 시장이 실제로 선 위아래를 오간 구간이라 그게 맞습니다.
        </p>
        <p>
          <b>추세국면 — 믿지 말아야 할 부분.</b> 개선의 거의 전부가 <b>2022-01-26 단 한 주</b>에서 나옵니다.
          이탈 후 며칠까지 기다렸다가 잠그는 방식을 시험해 보면 4일까지는 평탄하지만 5일부터 절벽입니다
          (TQQQ 평균 +6.7% → -4.4%). 그 매수가 이탈 3거래일째에 일어나기 때문이며, 이는
          <b>단일 사건 의존이라는 뜻</b>입니다. 반면 MA 기간은 100~250 전 구간에서 MDD 개선이
          TQQQ +6.9~8.7%p로 평탄해 200은 봉우리가 아니라 고원 안입니다 — 이쪽은 과최적화가 아닙니다.
          검증 규격상 <b>G4(유의성)는 통과하지 못합니다</b> — 블록 부트스트랩 95% 신뢰구간이
          [-8.6, 18.6]으로 0을 포함합니다. 27년 표본에서 이 규칙이 활약할 국면(POOL이 큰 상태에서의
          장기 하락)이 사실상 2022 한 번뿐이라 표본이 근본적으로 부족합니다.
        </p>
        <p>
          <b>추세국면 — 비용과 무효 구간.</b> 비용은 2022가 없는 창의 기회손실입니다. 2009-03~2014-03 창은
          23.90억 → <b>17.12억(-28.4%)</b>, 2010-02~2015-02 창은 15.39억 → <b>13.63억(-11.4%)</b>입니다.
          도입 당시 가장 컸던 코로나 창(2015-05~2020-05, -18.5%)의 비용은 현재 설정(부스터 100%·고점 252일·단계매도)에서
          10.78억 → 10.73억(-0.5%)으로 줄었습니다. 그래도 200일선은 <i>V자 급락</i>과 <i>장기 하락</i>을 구분하지 못합니다.
          그리고 <b>닷컴·금융위기에는 아예 무효합니다</b>(닷컴 1.41억 → 1.41억, MDD -100.0% 그대로).
          POOL은 수익실현 매도로만 채워지는데 장기 약세장에는 매도가 안 나와 <i>지킬 현금 자체가
          없기</i> 때문입니다. 이 규칙을 켜도 그런 국면은 못 피합니다.
        </p>
        <p>
          <b>이 전략이 막지 못하는 것</b> — 실제 TQQQ는 2010-02 상장이라 닷컴버블도 금융위기도
          없습니다. 그래서 QQQ로 1999년까지 역산한 합성 데이터(<code>scripts/build-sim-tqqq.mjs</code>,
          차입비용 반영, 실제 TQQQ와 일간 상관 0.9990·MDD -81.5% vs -81.7%로 검증, 가격 데이터와 함께 매일 자동 갱신)를
          {' '}<b>롤링 윈도우 화면 앞쪽 11개 창(점선 카드)으로 이미 넣어 두었습니다.</b> 직접 클릭해 보세요.
          <b> 1999-03~2004-03 구간은 3.18억을 넣고 1.41억(원금의 44%), 2004-03~2009-03 구간은
          3.21억을 넣고 0.67억(원금의 21%)으로 끝납니다.</b> MDD는 -94~-100%입니다.
          매도 조건이 <i>이격도 40% 초과</i>를 요구하는데 하락장에서는 주가가 180일선 위로 그만큼
          올라갈 일이 없어, 5년간 매도가 2~4회에 그칩니다. 매도 규칙이 구조적으로 발동하지 못합니다.
          독립 표본 5개(카키색) 중 2개가 이 구간이라는 점을 기억하세요 — 초록색 카드만 보면
          이 전략이 안전해 보이지만, 겹치는 창을 걷어내고 보면 <b>5개 중 2개가 원금의 절반 이하로 끝납니다.</b>{' '}
          순수 적립식을 포함해 어떤 규칙도 이 구간을 구하지 못했습니다. 위에 넣은
          <b>추세국면 필터도 닷컴에는 1.41억 → 1.41억으로 아무 변화가 없습니다</b>
          (금융위기 0.67→0.67억). 잠금이 100주 넘게 걸려도 쓸 POOL 자체가 없어 발동할 대상이 없기 때문입니다. 기초자산이 -99.95% 빠지면 그 자산
          안에서의 매매 규칙으로는 해결되지 않습니다. 이 리스크에 대한 대응은 파라미터가 아니라
          비중 상한·자산배분 차원이어야 합니다.
        </p>
        <p>
          <b>파라미터</b> — 초기 투입금, 수요일 적립금, 부스터 조건은 5년 롤링 윈도우·직접 기간 설정 메뉴 위쪽의
          파라미터 패널에서 직접 바꾸고 "적용"을 누르면 모든 백테스트(롤링 윈도우 + 직접 기간 설정)에
          한번에 반영됩니다. 매도 RSI 임계도 파라미터로 열어 두었습니다.
          나머지 매도 조건(이격도 40%·수익률 25%·매도비율 70%·쿨다운 10일)과
          과열 스로틀(RSI 70 → POOL 0%)은 화면에서 조정할 수 없는 고정 상수입니다.
          추세국면 필터는 사용 여부와 MA 기간만 열어 두었습니다 — 대기일수(1일)와 복귀 후
          가속 재투자(0주)는 스윕에서 기각된 값이라 고정했습니다.
        </p>
        <p style={{ color: '#9ca3af', fontSize: 12 }}>
          위 검증 수치를 다시 뽑는 스크립트: <code>scripts/restate-evidence.mjs</code>(옵션별 23창 재측정),{' '}
          <code>scripts/sweep-sellrsi.mjs</code>(매도 RSI 스윕), <code>scripts/window-design.mjs</code>(슬라이드 간격 비교),{' '}
          <code>scripts/opt-rsi-throttle6.mjs</code>(합성 90창), <code>scripts/validate.mjs</code>(변경안 게이트),{' '}
          <code>scripts/sweep-regime.mjs</code>(추세국면 스윕 — 대기일수·부스터비율·가속주수).
          마지막 재측정: 2026-11-27 데이터(단계매도 켠 기본값). 날짜를 밝힌 개별 실험은 그 시점 측정값입니다.
        </p>
      </div>
    </div>
  )
}

function numField(label, value, onChange, opts = {}) {
  return (
    <label key={label} className="param-field">
      <span>{label}</span>
      <span className="param-input">
        <input
          type="number" min={opts.min ?? 0} max={opts.max} step={opts.step ?? 1}
          value={value}
          onChange={e => onChange(Number(e.target.value))}
          disabled={opts.disabled}
        />
        <em>{opts.unit}</em>
      </span>
    </label>
  )
}

function ParametersPanel({ draft, onDraftChange, onApply, dirty }) {
  const set = (field, value) => onDraftChange({ ...draft, [field]: value })
  return (
    <div className="rules-panel param-panel">
      <h3 className="panel-heading">파라미터 설정</h3>
      <div className="param-grid">
        {numField('초기 투입금', draft.initialKRW / 1e8, v => set('initialKRW', v * 1e8), { step: 0.1, unit: '억원' })}
        {numField('수요일 적립금', draft.weeklyKRW / 10000, v => set('weeklyKRW', v * 10000), { step: 5, unit: '만원' })}
        {numField('매도 RSI 임계', draft.sellRsi, v => set('sellRsi', v), { min: 50, max: 100, step: 1, unit: 'RSI' })}
        {numField('거래비용 (편도)', draft.feePct, v => set('feePct', v), { min: 0, max: 2, step: 0.05, unit: '%' })}
      </div>
      <p style={{ fontSize: 11, color: '#9ca3af', textAlign: 'left', margin: '4px 0 0' }}>
        매도 RSI를 올리면 덜 팔고, 내리면 자주 팝니다. 90 이상이면 매도가 아예 안 걸려 순수 적립식이 됩니다.
        72 이하는 23창 평균이 나빠집니다(72는 23창 중 개선 0개). 나머지 매도 조건(이격도 40%·수익률 25%·매도비율 70%·쿨다운 10일)과
        과열 스로틀(RSI 70 → POOL 0%)은 고정입니다. 거래비용은 수수료·환전 스프레드·슬리피지를 합친 편도 가정치로,
        매수·매도 양쪽에 붙습니다.
      </p>

      <div className="param-divider" />

      <label className="param-checkbox">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={e => set('enabled', e.target.checked)}
        />
        POOL 부스터 사용 (고점 대비 급락 시 재투자 비율 상향)
      </label>
      <div className="param-grid">
        {numField('기준 고점 기간', draft.lookback, v => set('lookback', v), { min: 5, max: 400, step: 1, unit: '거래일', disabled: !draft.enabled })}
        {numField('하락 임계치', draft.drawdownPct, v => set('drawdownPct', v), { min: 5, max: 70, step: 1, unit: '%', disabled: !draft.enabled })}
        {numField('재투자 비율', draft.ratioPct, v => set('ratioPct', v), { min: 5, max: 200, step: 1, unit: '%', disabled: !draft.enabled })}
      </div>

      <div className="param-divider" />

      <label className="param-checkbox">
        <input
          type="checkbox"
          checked={draft.relaxEnabled}
          onChange={e => set('relaxEnabled', e.target.checked)}
        />
        완화매도 사용 (오래 매도 못하면 RSI·이격도 기준 낮춰서 매도)
      </label>
      <div className="param-grid">
        {numField('미매도 기준', draft.relaxMonths, v => set('relaxMonths', v), { min: 1, max: 24, step: 1, unit: '개월', disabled: !draft.relaxEnabled })}
        {numField('RSI 완화폭', draft.relaxRsiDrop, v => set('relaxRsiDrop', v), { min: 0, max: 40, step: 1, unit: 'p', disabled: !draft.relaxEnabled })}
        {numField('이격도 완화폭', draft.relaxDispDrop, v => set('relaxDispDrop', v), { min: 0, max: 40, step: 1, unit: 'p', disabled: !draft.relaxEnabled })}
        {numField('완화매도 비율', draft.relaxSellFrac * 100, v => set('relaxSellFrac', v / 100), { min: 1, max: 70, step: 1, unit: '%', disabled: !draft.relaxEnabled })}
      </div>

      <div className="param-divider" />

      <label className="param-checkbox">
        <input
          type="checkbox"
          checked={draft.tierEnabled}
          onChange={e => set('tierEnabled', e.target.checked)}
        />
        단계매도 사용 (이격도 40% 전에 1단에서 일부 먼저 매도, 40%에서는 기존대로 70%)
      </label>
      <div className="param-grid">
        {numField('1단 이격도', draft.tierDisp, v => set('tierDisp', v), { min: 10, max: 39, step: 1, unit: '%', disabled: !draft.tierEnabled })}
        {numField('1단 RSI', draft.tierRsi, v => set('tierRsi', v), { min: 50, max: 90, step: 1, unit: '이상', disabled: !draft.tierEnabled })}
        {numField('1단 매도 비율', draft.tierSellFrac * 100, v => set('tierSellFrac', v / 100), { min: 1, max: 70, step: 1, unit: '%', disabled: !draft.tierEnabled })}
        {numField('재장전 이격도', draft.tierResetDisp, v => set('tierResetDisp', v), { min: -20, max: 35, step: 1, unit: '% 미만', disabled: !draft.tierEnabled })}
      </div>

      <div className="param-divider" />

      <label className="param-checkbox">
        <input
          type="checkbox"
          checked={draft.regimeEnabled}
          onChange={e => set('regimeEnabled', e.target.checked)}
        />
        추세국면 필터 사용 (나스닥100이 200일선 아래면 POOL 지출 정지)
      </label>
      <p style={{ fontSize: 11, color: '#9ca3af', textAlign: 'left', margin: '4px 0 0' }}>
        나스닥100(QQQ) <b>당일</b> 종가가 200일선 아래인 동안 부스터와 POOL 재투자를 모두 멈춥니다.
        주간 정액 적립금은 그대로 들어가고 <b>매도는 하지 않습니다</b>. 잠금은 <b>즉시 걸리고 해제만
        확인을 거칩니다</b> — 선 위로 올라와도 아래 일수만큼 유지돼야 풀립니다. 장기 하락이 200일선을
        넘나들며 여러 조각으로 쪼개지고, 그 틈에 낀 수요일에 부스터가 살아나는 것을 막기 위한 것입니다.
        MA 기간은 100~250 전 구간에서 결과가 평탄해 200에 맞춰 깎은 값이 아닙니다.
      </p>
      <div className="param-grid">
        {numField('국면 MA 기간', draft.regimeMaLen, v => set('regimeMaLen', v), { min: 50, max: 300, step: 10, unit: '일', disabled: !draft.regimeEnabled })}
        {numField('해제 확인일수', draft.regimeExitDays, v => set('regimeExitDays', v), { min: 1, max: 30, step: 1, unit: '거래일', disabled: !draft.regimeEnabled })}
      </div>
      <p style={{ fontSize: 11, color: '#9ca3af', textAlign: 'left', margin: '4px 0 0' }}>
        해제 확인일수 1이면 하루만 선 위로 올라와도 잠금이 풀려 2022년 하락이 5조각으로 쪼개집니다.
        3이면 한 덩어리가 되고, 최종자산은 1 대비 5.5% 줄어듭니다. 5·8도 한 덩어리지만 진짜 바닥
        매수가 밀려 수익이 3보다 각각 2.6%·5.4% 더 깎입니다.
      </p>

      <div className="param-divider" />

      <label className="param-checkbox">
        <input
          type="checkbox"
          checked={draft.taxEnabled}
          onChange={e => set('taxEnabled', e.target.checked)}
        />
        양도소득세 반영 (일반 해외주식 계좌 · 22% · 연 250만원 공제)
      </label>

      <button type="button" className="run-btn apply-btn" onClick={onApply} disabled={!dirty}>
        {dirty ? '적용' : '적용됨'}
      </button>
    </div>
  )
}

// 날짜를 년·월·일 드롭다운 세 개로 고른다. type="date"는 휴대폰에서 OS 달력/휠이 떠서
// 2010년까지 한 칸씩 넘겨야 하고 직접 입력도 안 돼 불편했다. 드롭다운은 PC와 휴대폰에서 똑같이 보인다.
function DateSelect({ value, onChange }) {
  const [y, m, d] = value.split('-').map(Number)
  const years = []
  for (let k = +DATA_START.slice(0, 4); k <= +DATA_END.slice(0, 4); k++) years.push(k)
  const daysIn = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate()
  const pad = n => String(n).padStart(2, '0')
  // 월을 바꿔 그 달에 없는 날(예: 31일 → 2월)이 되면 말일로 맞춘다
  const set = (yy, mm, dd) => onChange(`${yy}-${pad(mm)}-${pad(Math.min(dd, daysIn(yy, mm)))}`)
  const range = n => Array.from({ length: n }, (_, i) => i + 1)
  return (
    <span className="date-select">
      <select value={y} onChange={e => set(+e.target.value, m, d)} aria-label="년">
        {years.map(v => <option key={v} value={v}>{v}년</option>)}
      </select>
      <select value={m} onChange={e => set(y, +e.target.value, d)} aria-label="월">
        {range(12).map(v => <option key={v} value={v}>{v}월</option>)}
      </select>
      <select value={d} onChange={e => set(y, m, +e.target.value)} aria-label="일">
        {range(daysIn(y, m)).map(v => <option key={v} value={v}>{v}일</option>)}
      </select>
    </span>
  )
}

function CustomRangeForm({ onRun }) {
  const [startDate, setStartDate] = useState(DATA_START)
  const [endDate, setEndDate] = useState(DATA_END)
  const [err, setErr] = useState(null)

  const submit = e => {
    e.preventDefault()
    if (startDate >= endDate) { setErr('시작일이 종료일보다 빨라야 합니다'); return }
    if (startDate < DATA_START || endDate > DATA_END) { setErr(`데이터 범위(${DATA_START} ~ ${DATA_END}) 안에서 선택해주세요`); return }
    setErr(null)
    onRun({ id: `custom-${startDate}-${endDate}`, startDate, endDate })
  }

  return (
    <form onSubmit={submit} className="rules-panel" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
      <h3 className="panel-heading" style={{ width: '100%' }}>직접 기간 설정</h3>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#9ca3af' }}>
        시작일
        <DateSelect value={startDate} onChange={setStartDate} />
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: '#9ca3af' }}>
        종료일
        <DateSelect value={endDate} onChange={setEndDate} />
      </label>
      <button type="submit" className="run-btn" style={{ marginTop: 0, padding: '8px 18px', fontSize: 13 }}>
        기간 조회
      </button>
      {err && <span className="error" style={{ marginTop: 0 }}>{err}</span>}
    </form>
  )
}

function Sidebar({ view, onSelect, collapsed, onToggle }) {
  const items = [
    { id: 'rolling', label: '5년 롤링 윈도우' },
    { id: 'custom', label: '직접 기간 설정' },
    { id: 'boosterStatus', label: '부스터 상황판' },
    { id: 'sellStatus', label: '매도조건 상황판' },
    { id: 'monitor', label: 'TQQQ 모니터링' },
    { id: 'ddRecord', label: '하락장 기록' },
    { id: 'ddMonitor', label: '하락장 모니터' },
    { id: 'soxlShort', label: 'SOXL 단기' },
    { id: 'soxlBoard', label: 'SOXL 투자 현황판' },
    { id: 'info', label: '전략 설명 보기' },
  ]
  const cur = items.find(it => it.id === view)
  return (
    <nav className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-head">
        {!collapsed && <span className="sidebar-title">메뉴</span>}
        <button
          className="sidebar-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          title={collapsed ? '메뉴 펼치기' : '메뉴 접기'}
        >
          {collapsed ? '»' : '«'}
        </button>
      </div>
      {/* 항목은 항상 DOM에 두고 접힘은 CSS로 처리 — 모바일(가로배치)에서 메뉴가 사라지지 않도록 */}
      <div className="sidebar-current" title={cur?.label}>{cur?.label ?? ''}</div>
      <div className="sidebar-items">
        {items.map(it => (
          <button
            key={it.id}
            className={`sidebar-item${view === it.id ? ' active' : ''}`}
            onClick={() => onSelect(it.id)}
          >
            {it.label}
          </button>
        ))}
      </div>
    </nav>
  )
}

function StatusItem({ label, value, tone }) {
  return (
    <div className={`status-item${tone ? ' ' + tone : ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  )
}

// 이번 주 수요일에 실제로 적용될 POOL 재투자 비율을 한 줄로 알려주는 배지.
// 우선순위는 백테스트 로직과 같다: 추세국면 잠금 > 부스터 > 과열 스로틀 > 기본 5%.
function PoolRatioBadge({ s }) {
  if (s.regimeLocked && s.effectivePoolPct < s.basePoolPct) {
    return <span className="status-badge on" style={{ background: '#1e293b', borderColor: '#64748b', color: '#cbd5e1' }}>
      🔒 추세국면 잠금 (POOL 주간 재투자 {s.basePoolPct}% → {s.effectivePoolPct}%, 정액 적립금은 유지)
    </span>
  }
  if (s.boosterOn) {
    return <span className="status-badge on">🟠 부스터 ON (POOL 주간 재투자 {s.basePoolPct}% → {s.ratioPct}%)</span>
  }
  if (s.throttleOn) {
    return <span className="status-badge on" style={{ background: '#7c2d12', borderColor: '#f97316', color: '#fdba74' }}>
      🔴 과열 스로틀 ON — RSI {s.rsiNow.toFixed(1)} ≥ {s.throttleRsi} (POOL 주간 재투자 {s.basePoolPct}% → {s.throttlePct}%)
    </span>
  }
  return <span className="status-badge off">⚪ 평상시 (POOL 주간 재투자 {s.basePoolPct}%)</span>
}

function BoosterStatusPanel({ settings }) {
  const s = useMemo(() => getBoosterStatus(settings), [settings])
  const rg = useMemo(() => getRegimeStatus(settings), [settings])
  if (!s.enabled) {
    return (
      <div className="rules-panel">
        <h3 className="panel-heading">부스터 상황판 <span style={{ fontWeight: 400, fontSize: 12, color: '#6b7280' }}>(기준일 {s.date})</span></h3>
        <div style={{ marginBottom: 10 }}><PoolRatioBadge s={s} /></div>
        <p style={{ color: '#9ca3af', fontSize: 13, textAlign: 'left' }}>
          현재 파라미터 패널에서 POOL 부스터가 꺼져 있습니다. 켜고 "적용"을 누르면 부스터 상황이 표시됩니다.
          {s.throttleEnabled && ` 과열 스로틀은 부스터와 별개로 계속 동작합니다 (현재 RSI ${s.rsiNow.toFixed(1)}).`}
        </p>
      </div>
    )
  }
  return (
    <div className="rules-panel">
      <h3 className="panel-heading">부스터 상황판 <span style={{ fontWeight: 400, fontSize: 12, color: '#6b7280' }}>(기준일 {s.date}, 매일 자동 갱신)</span></h3>
      <div style={{ marginBottom: 14 }}><PoolRatioBadge s={s} /></div>
      <div className="status-grid">
        <StatusItem label="최신 종가" value={`$${s.price.toFixed(2)}`} />
        <StatusItem label={`${s.lookback}거래일 고점`} value={`$${s.rollMax.toFixed(2)}`} />
        <StatusItem label="고점 발생일" value={s.rollMaxDate} />
        <StatusItem label={`현재 고점대비 (발동 기준 -${s.drawdownPct}%)`} value={`${s.ddNow.toFixed(1)}%`} tone={s.ddNow <= -s.drawdownPct ? 'warn' : undefined} />
        {/* 이 가격은 발동 임계선이다. 부스터가 꺼져 있으면 여기까지 "내려와야" 켜지고,
            켜져 있으면 여기를 "넘어서야" 꺼진다. 상태에 따라 이름이 반대가 된다. */}
        <StatusItem label={s.boosterOn ? 'OFF 전환 가격' : 'ON 전환 가격'} value={`$${s.offPrice.toFixed(2)} (${s.offPct >= 0 ? '+' : ''}${s.offPct.toFixed(1)}%)`} />
        <StatusItem label="고점 경과" value={`${s.daysSincePeak}거래일`} />
        <StatusItem label={`${s.lookback}일 창 이탈까지`} value={`${s.daysUntilRolloff}거래일`} />
        {s.throttleEnabled && (
          <StatusItem
            label={`과열 스로틀 (RSI ≥ ${s.throttleRsi})`}
            value={s.boosterOn
              ? `RSI ${s.rsiNow.toFixed(1)} · 부스터 우선`
              : `RSI ${s.rsiNow.toFixed(1)} · ${s.throttleOn ? `발동 (${s.throttlePct}%)` : '미발동'}`}
            tone={s.throttleOn && !s.boosterOn ? 'warn' : undefined}
          />
        )}
        <StatusItem label="이번 주 실제 재투자 비율" value={`${s.effectivePoolPct}%`} tone={s.effectivePoolPct < s.basePoolPct ? 'warn' : undefined} />
      </div>
      <div className="sub-heading" style={{ textAlign: 'left', marginTop: 4 }}>
        추세국면 — 나스닥100(QQQ) vs {settings.regimeMaLen}일선 <span style={{ fontWeight: 400, fontSize: 12, color: '#6b7280' }}>(기준일 {rg.date})</span>
      </div>
      <div className="status-grid">
        <StatusItem label="QQQ 최신 종가" value={`$${rg.close.toFixed(2)}`} />
        <StatusItem label={`QQQ ${settings.regimeMaLen}일선`} value={`$${rg.ma.toFixed(2)}`} />
        <StatusItem
          label={`${settings.regimeMaLen}일선 대비`}
          value={`${rg.gapPct >= 0 ? '+' : ''}${rg.gapPct.toFixed(2)}% (${rg.above ? '선 위' : '선 아래'})`}
          tone={rg.above ? 'ok' : 'warn'}
        />
        {!rg.enabled && <StatusItem label="추세국면 상태" value="필터 꺼짐 (참고용)" />}
        {rg.enabled && (
          <StatusItem
            label={`추세국면 상태 (${rg.dwellDays === 1 ? '' : `${rg.dwellDays}일 `}${settings.regimeMaLen}일선)`}
            value={!rg.lockedNext
              ? (rg.locked
                ? `선 위 +${rg.gapPct.toFixed(1)}% · 다음 거래일 해제`
                : `선 위 +${rg.gapPct.toFixed(1)}% · 정상`)
              : !rg.locked
                ? `선 아래 ${rg.gapPct.toFixed(1)}% · 다음 거래일부터 POOL 지출 정지`
                : rg.above
                  ? `해제 대기 ${rg.nextAboveRun}/${rg.exitDays}일 · 아직 정지`
                  : `이탈 ${rg.nextDwell}일째 · POOL 지출 정지`}
            tone={rg.locked || rg.lockedNext ? 'warn' : 'ok'}
          />
        )}
      </div>
      {rg.enabled && (
        <p style={{ color: '#9ca3af', fontSize: 12, textAlign: 'left', marginTop: 10 }}>
          {rg.locked && rg.lockedNext
            ? (!rg.above
              ? `나스닥100(QQQ) 최신 종가 ${rg.close.toFixed(2)}가 ${settings.regimeMaLen}일선 ${rg.ma.toFixed(2)} 아래라 부스터와 POOL 재투자가 모두 정지된 상태입니다. 주간 정액 적립금은 그대로 들어갑니다. 선 위로 올라온 뒤 ${rg.exitDays}거래일 연속 유지돼야 해제되며, 복귀 후 가속 매수는 하지 않습니다.`
              : `선 위로 올라왔지만 아직 ${rg.nextAboveRun}/${rg.exitDays}거래일이라 잠금이 유지됩니다. ${rg.exitDays - rg.nextAboveRun}거래일 더 선 위에 있으면 해제됩니다. 하락 도중의 짧은 반등에 잠금이 풀려 부스터가 살아나는 것을 막기 위한 장치입니다.`)
            : rg.locked
              ? `선 위에서 ${rg.exitDays}거래일 연속 마감해 다음 거래일부터 잠금이 풀립니다. 그날부터 부스터와 POOL 재투자가 다시 동작합니다.`
            : !rg.above
              ? `나스닥100(QQQ) 최신 종가 ${rg.close.toFixed(2)}가 ${settings.regimeMaLen}일선 ${rg.ma.toFixed(2)}보다 ${Math.abs(rg.gapPct).toFixed(1)}% 아래로 내려갔습니다. 잠금은 전일 종가로 판정하므로 다음 거래일부터 부스터와 POOL 재투자가 멈춥니다(매도는 하지 않음). 이후 선 위로 올라와도 ${rg.exitDays}거래일 연속 유지돼야 풀립니다.`
              : `나스닥100(QQQ) 최신 종가 ${rg.close.toFixed(2)}가 ${settings.regimeMaLen}일선 ${rg.ma.toFixed(2)}보다 ${rg.gapPct.toFixed(1)}% 위라 국면 필터는 대기 중입니다. 종가가 ${rg.ma.toFixed(2)} 아래로 내려가면 ${rg.sameDay ? '그날부터' : '다음 날부터'} 부스터와 POOL 재투자가 멈춥니다(매도는 하지 않음). 이후 선 위로 올라와도 ${rg.exitDays}거래일 연속 유지돼야 풀립니다.`}
        </p>
      )}
      <p style={{ color: '#9ca3af', fontSize: 12, textAlign: 'left', marginTop: 10 }}>
        {s.boosterOn
          ? `가격이 $${s.offPrice.toFixed(2)} 이상으로 오르거나, 고점이 ${s.lookback}일 창에서 밀려나 기준 고점 자체가 낮아지면 부스터가 꺼집니다.`
          : `${s.lookback}거래일 고점 대비 -${s.drawdownPct}% 인 $${s.offPrice.toFixed(2)} 이하로 내려가면 부스터가 켜지고, 그 주 수요일부터 POOL 재투자 비율이 ${s.basePoolPct}%에서 ${s.ratioPct}%로 올라갑니다. 다만 ${s.daysUntilRolloff}거래일 뒤 현재 고점($${s.rollMax.toFixed(2)}, ${s.rollMaxDate})이 ${s.lookback}일 창에서 밀려나면 기준 고점이 낮아져 전환 가격도 함께 내려갑니다.`}
      </p>
      {s.throttleEnabled && (
        <p style={{ color: '#9ca3af', fontSize: 12, textAlign: 'left', marginTop: 6 }}>
          {s.throttleOn
            ? `RSI(14)가 ${s.rsiNow.toFixed(1)}로 ${s.throttleRsi} 이상이라 이번 주 수요일 POOL 재투자는 ${s.throttlePct}%입니다. 정액 적립금은 그대로 들어갑니다. RSI가 ${s.throttleRsi} 아래로 내려오면 기본 ${s.basePoolPct}%로 돌아갑니다.`
            : `RSI(14)가 ${s.rsiNow.toFixed(1)}로 ${s.throttleRsi} 미만이라 과열 스로틀은 꺼져 있습니다. ${s.throttleRsi} 이상으로 올라가면 그 주 POOL 재투자가 ${s.throttleFirstPct}%로 줄어듭니다(정액 적립금은 유지). 부스터가 켜진 주에는 스로틀보다 부스터가 우선합니다.`}
        </p>
      )}
    </div>
  )
}

function SellStatusPanel({ settings }) {
  const s = useMemo(() => getSellConditionStatus(settings), [settings])
  const [avgCostInput, setAvgCostInput] = useState('')
  const [gain, setGain] = useState(null)

  const calc = () => {
    const v = Number(avgCostInput)
    if (!v || v <= 0) return
    setGain(checkGainCondition(v))
  }

  const allMet = s.rsiMet && s.dispMet && gain?.meets

  return (
    <div className="rules-panel">
      <h3 className="panel-heading">매도조건 상황판 <span style={{ fontWeight: 400, fontSize: 12, color: '#6b7280' }}>(기준일 {s.date}, 매일 자동 갱신)</span></h3>
      <div className="status-grid">
        <StatusItem label="TQQQ 현재가" value={`$${s.priceUSD.toFixed(2)}`} />
        <StatusItem label={`RSI(14) — 기준 ≥ ${s.sellRsi}`} value={s.rsiNow.toFixed(1)} tone={s.rsiMet ? 'ok' : undefined} />
        <StatusItem label="180일 이격도" value={`${s.dispNow.toFixed(1)}%`} tone={s.dispMet ? 'ok' : undefined} />
        <StatusItem label="이격도 40% 도달가" value={`${s.targetPrice.toFixed(2)} (${s.neededPct >= 0 ? '+' : ''}${s.neededPct.toFixed(1)}%)`} />
        {s.tierDisp != null && (
          <StatusItem label={`단계매도 1단 — 이격도 ${s.tierDisp}% 도달가 (RSI ≥ ${s.tierRsi}, ${Math.round(s.tierSellFrac * 100)}% 매도)`}
            value={`${s.tierTargetPrice.toFixed(2)} (${s.tierTargetPrice >= s.priceUSD ? '+' : ''}${((s.tierTargetPrice / s.priceUSD - 1) * 100).toFixed(1)}%)`}
            tone={s.dispNow > s.tierDisp ? 'ok' : undefined} />
        )}
      </div>

      <div className="sub-heading" style={{ color: '#9ca3af' }}>목표가 도달 기간별 예상 RSI (기준 ≥ {s.sellRsi})</div>
      <table className="sell-table">
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>도달 기간</th>
            <th>일평균 상승률</th>
            <th>예상 RSI</th>
            <th>RSI조건</th>
          </tr>
        </thead>
        <tbody>
          {s.scenarios.map(sc => (
            <tr key={sc.days}>
              <td style={{ textAlign: 'left' }}>{sc.days}거래일</td>
              <td>{sc.dailyPct >= 0 ? '+' : ''}{sc.dailyPct.toFixed(2)}%/일</td>
              <td>{sc.projectedRsi.toFixed(1)}</td>
              <td style={{ color: sc.meets ? '#10b981' : '#ef4444' }}>{sc.meets ? '충족' : '미달'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="param-divider" />
      <div style={{ textAlign: 'left', fontSize: 13, color: '#e2e8f0', marginBottom: 4 }}>
        세 번째 조건(평단가 대비 수익률 25%↑)은 보유 포지션의 평단가를 입력해야 계산됩니다.
      </div>
      <div className="gain-form">
        <label style={{ fontSize: 13, color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 8 }}>
          평단가(USD)
          <input type="number" min={0} step={0.01} value={avgCostInput}
            onChange={e => setAvgCostInput(e.target.value)} placeholder="예: 55.00" />
        </label>
        <button type="button" className="run-btn" style={{ marginTop: 0, padding: '8px 20px', fontSize: 13 }} onClick={calc}>
          계산
        </button>
      </div>

      {gain && (
        <div style={{ marginTop: 14 }}>
          <div className="status-grid">
            <StatusItem label="현재 수익률" value={`${gain.gainPct >= 0 ? '+' : ''}${gain.gainPct.toFixed(1)}%`} tone={gain.meets ? 'ok' : undefined} />
            <StatusItem label="25% 도달가" value={`$${gain.targetPriceFor25.toFixed(2)} (${gain.neededPct >= 0 ? '+' : ''}${gain.neededPct.toFixed(1)}%)`} />
          </div>
          <div style={{ marginTop: 10 }}>
            <span className={`status-badge ${allMet ? 'triggered' : 'off'}`}>
              {allMet ? '🔴 지금 매도조건 전부 충족!' : `아직 미충족 (RSI ${s.rsiMet ? 'O' : 'X'} / 이격도 ${s.dispMet ? 'O' : 'X'} / 수익률 ${gain.meets ? 'O' : 'X'})`}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

function WindowGrid({ windows, selected, onSelect }) {
  return (
    <div className="window-grid">
      {windows.map(w => {
        const returnPct = w.stats.returnAfterTaxPct
        const colorClass = returnPct > 150 ? 'green' : returnPct > 80 ? 'yellow' : 'red'
        const isSelected = selected && selected.id === w.id
        return (
          <div
            key={w.id}
            className={`window-card ${colorClass}${isSelected ? ' selected' : ''}${w.independent ? ' independent' : ''}`}
            onClick={() => onSelect(w)}
            style={w.source === 'sim' ? { borderStyle: 'dashed' } : undefined}
          >
            {/* 합성·독립 배지까지 한 줄에 들어가야 카드 높이가 들쭉날쭉해지지 않는다 */}
            <div style={{ fontSize: 11, color: '#9ca3af', marginBottom: 4, whiteSpace: 'nowrap' }}>
              {fmtMonthYear(w.startDate)}~{fmtMonthYear(w.endDate)}
              {w.source === 'sim' && <span style={{ fontSize: 10, color: '#a78bfa', marginLeft: 4 }}>합성</span>}
              {w.independent && <span style={{ fontSize: 10, color: '#d4d47a', marginLeft: 4 }}>독립</span>}
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#e2e8f0' }}>
              {fmtB(w.stats.finalAfterTax)}
              <span style={{ fontSize: 11, fontWeight: 400, color: '#9ca3af', marginLeft: 4 }}>
                / 납입 {fmtB(w.stats.totalIn)}
              </span>
            </div>
            <div style={{ fontSize: 12, color: '#e2e8f0', marginTop: 3 }}>
              수익률 {fmtPct(returnPct)}&nbsp;&nbsp;IRR {w.stats.irr.toFixed(0)}%
            </div>
            <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 3 }}>
              MDD {w.stats.mdd.toFixed(1)}%&nbsp;&nbsp;매도 {w.stats.sellCount}회
            </div>
          </div>
        )
      })}
    </div>
  )
}

// 합성 창을 열었을 때의 경고. 이 화면의 숫자는 실제 체결 가능했던 값이 아니다.
function SimNotice({ win }) {
  return (
    <div className="rules-panel" style={{ borderColor: '#7c3aed', marginTop: 16 }}>
      <p style={{ color: '#c4b5fd', fontSize: 13, textAlign: 'left', margin: 0 }}>
        <b>합성 데이터 구간입니다 ({fmtMonthYear(win.startDate)}~{fmtMonthYear(win.endDate)}).</b>{' '}
        TQQQ는 2010-02 상장이라 이 기간에는 존재하지 않았습니다. QQQ 일간수익률을 3배로 키우고
        차입비용(2 × 단기금리 + 스프레드)과 운용보수를 뺀 값이며, 스프레드는 2010년 이후 실제
        TQQQ의 누적수익률에 맞춰 보정했습니다. 겹치는 기간에서 실제와 대조하면 기준선 총자산은
        1~4%, 전략 개선폭은 0.0~0.2%p 차이로 재현됩니다. 그래도 <i>실제로 체결 가능했던 값은
        아닙니다</i> — 국면이 어떤 모양이었는지 보는 용도로만 쓰세요.
      </p>
    </div>
  )
}

function SellDot({ cx, cy, payload }) {
  if (!cx || !cy) return null
  return (
    <polygon
      points={`${cx},${cy + 2} ${cx - 5},${cy - 7} ${cx + 5},${cy - 7}`}
      fill={payload?.sellRelaxed ? '#f59e0b' : '#ef4444'}
    />
  )
}

function CustomTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null
  const d = payload[0]?.payload
  if (!d) return null
  const total = (d.pool || 0) + (d.stock || 0)
  return (
    <div style={{
      background: '#1e2030', border: '1px solid #374151',
      padding: '10px 14px', borderRadius: 6, fontSize: 12,
    }}>
      <p style={{ color: '#9ca3af', margin: '0 0 4px' }}>{label}</p>
      <p style={{ color: '#f3f4f6', margin: '2px 0' }}>TQQQ 가격: ${d.priceUSD != null ? d.priceUSD.toFixed(2) : '-'}</p>
      <p style={{ color: '#f3f4f6', margin: '2px 0' }}>RSI(14): {d.rsi != null && !isNaN(d.rsi) ? d.rsi.toFixed(1) : '-'}</p>
      <p style={{ color: '#f3f4f6', margin: '2px 0' }}>180일 이격도: {d.disp != null && !isNaN(d.disp) ? `${d.disp.toFixed(1)}%` : '-'}</p>
      {d.hot && <p style={{ color: HOT_COLOR, margin: '2px 0' }}>과열 스로틀 발동 — POOL 재투자 중단</p>}
      <p style={{ color: '#e2e8f0', margin: '6px 0 2px' }}>총자산(세전): {(total / 1e8).toFixed(2)}억</p>
      <p style={{ color: d.hot ? HOT_COLOR : STOCK_COLOR, margin: '2px 0' }}>주식: {((d.stock || 0) / 1e8).toFixed(2)}억</p>
      <p style={{ color: '#3b82f6', margin: '2px 0' }}>POOL: {((d.pool || 0) / 1e8).toFixed(2)}억</p>
      <p style={{ color: '#9ca3af', margin: '2px 0' }}>투입: {((d.totalIn || 0) / 1e8).toFixed(2)}억</p>
    </div>
  )
}

// 대표 수치 하나가 얼마나 흔들리는지 같이 보여준다. 부스터는 "주 1회 하루의 종가"로 POOL 전액 투입을
// 정하므로, 적립 요일(월~금)과 부스터 낙폭(±2%p)만 바꿔도 결과가 크게 갈린다(2026-11 감사).
// 그 25가지의 범위와, 신호를 하루 늦췄을 때(전일 종가 판정)의 값을 총자산 옆에 적는다.
function SensitivityNote({ win, settings, data, finalAfterTax }) {
  const s = useMemo(() => {
    const run = ov => runFinalBacktest(win.startDate, win.endDate, { ...settings, ...ov }, data).stats.finalAfterTax
    const cells = []
    for (let wd = 1; wd <= 5; wd++) {
      for (let k = -2; k <= 2; k++) cells.push(run({ buyWeekday: wd, drawdownPct: settings.drawdownPct + k }))
    }
    cells.sort((a, b) => a - b)
    return {
      min: cells[0], med: cells[12], max: cells[24],
      rank: cells.filter(v => v > finalAfterTax).length + 1,
      lag: run({ signalLagDays: 1 }),
    }
  }, [win.startDate, win.endDate, settings, data, finalAfterTax])
  return (
    <p style={{ fontSize: 12, color: '#9ca3af', textAlign: 'left', margin: '0 0 12px' }}>
      <b>위 총자산을 정확한 값으로 읽지 마세요.</b> 같은 규칙에서 적립 요일(월~금)과 부스터 낙폭
      (-{settings.drawdownPct - 2}~-{settings.drawdownPct + 2}%)만 바꾼 25가지의 세후 총자산은{' '}
      <b>{fmtB(s.min)} ~ {fmtB(s.max)}</b>(중앙 {fmtB(s.med)})이고, 지금 설정은 그중 {s.rank}번째입니다.
      신호를 하루 늦춰 전일 종가로 판정하면 {fmtB(s.lag)}({fmtPct((s.lag / finalAfterTax - 1) * 100)})입니다.
    </p>
  )
}

function BacktestDetail({ window: win, settings }) {
  // 합성 창이면 합성 시계열로 다시 돌려야 한다. 안 그러면 카드의 숫자와
  // 상세 화면의 숫자가 어긋난다(합성 창 기간엔 실제 데이터가 아예 없다).
  const data = useMemo(() => dataForSource(win.source), [win.source])
  const { daily, trades, boostTrades, stats } = useMemo(
    () => runFinalBacktest(win.startDate, win.endDate, settings, data),
    [win.startDate, win.endDate, settings, data]
  )

  const sellDates = useMemo(() => new Set(trades.map(t => t.date)), [trades])
  const relaxedSellDates = useMemo(() => new Set(trades.filter(t => t.relaxed).map(t => t.date)), [trades])
  const throttleRsi = throttleFirstTier(settings)?.[0] ?? null

  // 부스터 발동(조건 충족) 구간을 연속 구간으로 묶어서 차트 음영 표시용으로 변환
  const boostRanges = useMemo(() => {
    const ranges = []
    let start = null
    for (let i = 0; i < daily.length; i++) {
      if (daily[i].boostCond && start === null) start = daily[i].date
      if (!daily[i].boostCond && start !== null) {
        ranges.push([start, daily[i - 1].date])
        start = null
      }
    }
    if (start !== null) ranges.push([start, daily[daily.length - 1].date])
    return ranges
  }, [daily])
  const boostBoundaryDates = useMemo(() => new Set(boostRanges.flat()), [boostRanges])

  // 200일선 아래로 잠긴 구간. 차트 음영용으로 연속 구간으로 묶는다.
  const regimeRanges = useMemo(() => {
    if (!settings.regimeEnabled) return []
    const ranges = []
    let start = null
    for (let i = 0; i < daily.length; i++) {
      if (daily[i].regimeLocked && start === null) start = daily[i].date
      if (!daily[i].regimeLocked && start !== null) {
        ranges.push([start, daily[i - 1].date])
        start = null
      }
    }
    if (start !== null) ranges.push([start, daily[daily.length - 1].date])
    return ranges
  }, [daily, settings.regimeEnabled])
  const regimeBoundaryDates = useMemo(() => new Set(regimeRanges.flat()), [regimeRanges])

  // 과열 스로틀이 걸리는 날(=RSI가 임계 이상)의 경계일. 차트를 5일 간격으로 솎아내므로
  // 경계일을 따로 남겨두지 않으면 음영/색 전환 지점이 최대 5일씩 밀린다.
  const hotBoundaryDates = useMemo(() => {
    const set = new Set()
    let prev = false
    for (let i = 0; i < daily.length; i++) {
      const hot = throttlePctForRsi(daily[i].rsi, settings) !== null
      if (hot !== prev) {
        set.add(daily[i].date)
        if (i > 0) set.add(daily[i - 1].date)
      }
      prev = hot
    }
    return set
  }, [daily, settings])

  const chartData = useMemo(() => {
    return daily
      // 마지막 날은 항상 포함 — 빠지면 차트 끝값이 요약(종료일 기준)과 어긋난다
      .filter((d, i) => i % 5 === 0 || i === daily.length - 1 || sellDates.has(d.date) || boostBoundaryDates.has(d.date) || hotBoundaryDates.has(d.date) || regimeBoundaryDates.has(d.date))
      .map(d => ({
        date: d.date,
        pool: d.pool,
        stock: d.stockValue,
        totalIn: d.totalIn,
        priceUSD: d.priceUSD,
        rsi: d.rsi,
        disp: d.disp,
        hot: throttlePctForRsi(d.rsi, settings) !== null,
        sell: sellDates.has(d.date) ? d.total : null,
        sellRelaxed: relaxedSellDates.has(d.date),
      }))
  }, [daily, sellDates, relaxedSellDates, boostBoundaryDates, hotBoundaryDates, regimeBoundaryDates, settings])

  // 주식 영역을 구간별로 다른 색으로 칠하기 위한 가로 그라디언트 stop 목록.
  // 전환 지점마다 같은 offset에 stop을 두 개 찍어 색이 그라데이션 없이 딱 끊기게 한다.
  // (Recharts의 Area는 하나의 path라서 색을 나누려면 이 방법뿐이다.)
  // 가로 확대·이동: 보이는 구간 = chartData 인덱스 [a, b]. 기간이 바뀌면 전체 보기로 돌아간다.
  const N = chartData.length
  const [viewState, setViewState] = useState({ key: chartData, v: [0, N - 1] })
  const view = viewState.key === chartData ? viewState.v : [0, N - 1]
  const full = view[0] === 0 && view[1] === N - 1
  const clampView = (a, b) => {
    const len = Math.round(Math.min(N - 1, Math.max(Math.min(N - 1, 20), b - a)))
    a = Math.round(Math.max(0, Math.min(N - 1 - len, a)))
    return [a, a + len]
  }
  const setView = fn => setViewState(st => {
    const cur = st.key === chartData ? st.v : [0, N - 1]
    return { key: chartData, v: typeof fn === 'function' ? fn(cur) : fn }
  })
  // 중심 c(인덱스)를 고정하고 f배로 넓히거나 좁힌다
  const zoom = (f, c) => setView(([a, b]) => { c ??= (a + b) / 2; return clampView(c - (c - a) * f, c + (b - c) * f) })
  const boxRef = useRef(null)
  const viewRef = useRef(view); viewRef.current = view
  const zoomRef = useRef(null); zoomRef.current = { zoom, setView, clampView }
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    // 플롯 영역 = 왼쪽 축 55 + 오른쪽 축 45 + 기본 여백 5씩
    const PLOT_L = 60, PLOT_R = 50
    const plotW = () => Math.max(1, el.getBoundingClientRect().width - PLOT_L - PLOT_R)
    // 휠: 위아래 = 커서 위치를 중심으로 확대·축소, 좌우(트랙패드 또는 Shift+휠) = 이동
    const onWheel = ev => {
      ev.preventDefault()
      const [a, b] = viewRef.current
      const { zoom, setView, clampView } = zoomRef.current
      const dx = ev.shiftKey ? ev.deltaY : ev.deltaX, dy = ev.shiftKey ? 0 : ev.deltaY
      if (Math.abs(dx) > Math.abs(dy)) { const d = dx / plotW() * (b - a); setView(clampView(a + d, b + d)); return }
      const fx = Math.min(1, Math.max(0, (ev.clientX - el.getBoundingClientRect().left - PLOT_L) / plotW()))
      zoom(Math.exp(dy * 0.0015), a + fx * (b - a))
    }
    // 마우스로 끌어서 좌우 이동
    let drag = null
    const down = ev => { if (ev.pointerType === 'mouse' && ev.button === 0) { drag = { x: ev.clientX, v: viewRef.current }; el.style.cursor = 'grabbing' } }
    const move = ev => {
      if (!drag) return
      const [a, b] = drag.v, d = (ev.clientX - drag.x) / plotW() * (b - a)
      const { setView, clampView } = zoomRef.current
      setView(clampView(a - d, b - d))
    }
    const up = () => { drag = null; el.style.cursor = '' }
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [])
  const shown = useMemo(() => chartData.slice(view[0], view[1] + 1), [chartData, view[0], view[1]])
  // 음영 구간을 보이는 범위로 자른다(범주형 축이라 범위 밖 날짜는 그려지지 않는다)
  const clipRanges = ranges => {
    if (!shown.length) return []
    const lo = shown[0].date, hi = shown[shown.length - 1].date
    return ranges.filter(([s, e]) => e >= lo && s <= hi).map(([s, e]) => [s < lo ? lo : s, e > hi ? hi : e])
  }

  const stockStops = useMemo(() => {
    const n = shown.length
    if (!n) return []
    if (n === 1) return [{ offset: 0, hot: !!shown[0].hot }, { offset: 1, hot: !!shown[0].hot }]
    const stops = [{ offset: 0, hot: !!shown[0].hot }]
    let prev = !!shown[0].hot
    for (let i = 1; i < n; i++) {
      const hot = !!shown[i].hot
      if (hot !== prev) {
        const off = i / (n - 1)
        stops.push({ offset: off, hot: prev }, { offset: off, hot })
        prev = hot
      }
    }
    stops.push({ offset: 1, hot: prev })
    return stops
  }, [shown])
  const hasHot = useMemo(() => stockStops.some(s => s.hot), [stockStops])

  // 부스터/완화매도 on-off 4가지 조합을 한번에 비교 (체크박스 일일이 바꿔가며
  // 재조회하지 않아도 되도록). '세팅값'은 현재 파라미터 패널에 적용된 그대로.
  const compareRows = useMemo(() => {
    const R = settings.regimeEnabled
    const variants = [
      { label: '세팅값', enabled: settings.enabled, relaxEnabled: settings.relaxEnabled, regimeEnabled: R, isCurrent: true },
      { label: R ? '추세국면 끄기' : '추세국면 켜기', enabled: settings.enabled, relaxEnabled: settings.relaxEnabled, regimeEnabled: !R },
      { label: '부스터 적용', enabled: true, relaxEnabled: false, regimeEnabled: R },
      { label: '완화매도 적용', enabled: false, relaxEnabled: true, regimeEnabled: R },
      { label: '완화매도+부스터 적용', enabled: true, relaxEnabled: true, regimeEnabled: R },
    ]
    return variants.map(v => {
      const { stats: vStats } = runFinalBacktest(win.startDate, win.endDate, {
        ...settings, enabled: v.enabled, relaxEnabled: v.relaxEnabled, regimeEnabled: v.regimeEnabled,
      }, data)
      return { label: v.label, isCurrent: !!v.isCurrent, stats: vStats }
    })
  }, [win.startDate, win.endDate, settings, data])

  return (
    <section style={{ marginTop: 20 }}>
      {win.source === 'sim' && <SimNotice win={win} />}
      <div className="stats-bar">
        <div className="stat-item">
          <span className="label">기간</span>
          <span className="value" style={{ fontSize: 13 }}>{stats.startDate} ~ {stats.endDate}</span>
        </div>
        <div className="stat-item">
          <span className="label">{stats.taxEnabled ? '총자산 (세후)' : '총자산'}</span>
          <span className="value">{fmtB(stats.finalAfterTax)}</span>
        </div>
        <div className="stat-item">
          <span className="label">{stats.taxEnabled ? '수익률 (세후)' : '수익률'}</span>
          <span className="value">{fmtPct(stats.returnAfterTaxPct)}</span>
        </div>
        <div className="stat-item">
          <span className="label">IRR</span>
          <span className="value">{fmtPct(stats.irr)}</span>
        </div>
        <div className="stat-item">
          <span className="label">MDD (적립금 제외)</span>
          <span className="value">{stats.mdd.toFixed(1)}%</span>
        </div>
        <div className="stat-item">
          <span className="label">매도횟수</span>
          <span className="value">{stats.sellCount}회</span>
        </div>
        <div className="stat-item">
          <span className="label">투입자본</span>
          <span className="value">{fmtB(stats.totalIn)}</span>
        </div>
        {stats.taxEnabled && (
          <div className="stat-item">
            <span className="label">납부세액</span>
            <span className="value">{fmtB(stats.taxPaid)}</span>
          </div>
        )}
        {settings.enabled && (
          <div className="stat-item">
            <span className="label">부스터 발동</span>
            <span className="value">{stats.boostedWeeks}/{stats.totalWeeks}주</span>
          </div>
        )}
        {settings.relaxEnabled && (
          <div className="stat-item">
            <span className="label">완화매도 발동</span>
            <span className="value">{stats.relaxedSellCount}/{stats.sellCount}회</span>
          </div>
        )}
        {settings.tierEnabled && (
          <div className="stat-item">
            <span className="label">1단 매도</span>
            <span className="value">{stats.tierSellCount}/{stats.sellCount}회</span>
          </div>
        )}
        {settings.regimeEnabled && (
          <div className="stat-item">
            <span className="label">국면 잠금</span>
            <span className="value">{stats.lockedWeeks}/{stats.totalWeeks}주</span>
          </div>
        )}
      </div>
      <SensitivityNote win={win} settings={settings} data={data} finalAfterTax={stats.finalAfterTax} />

      <div className="sub-heading">설정별 비교 (동일 기간, 나머지 파라미터 동일)</div>
      <table className="sell-table compare-table">
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>구분</th>
            <th>총자산</th>
            <th>납부세액</th>
            <th>IRR</th>
            <th>MDD</th>
            <th>매도횟수</th>
          </tr>
        </thead>
        <tbody>
          {compareRows.map(r => (
            <tr key={r.label} className={r.isCurrent ? 'row-current' : undefined}>
              <td style={{ textAlign: 'left' }}>{r.label}{r.isCurrent ? ' (현재)' : ''}</td>
              <td>{fmtB(r.stats.finalAfterTax)}</td>
              <td>{fmtB(r.stats.taxPaid)}</td>
              <td>{fmtPct(r.stats.irr)}</td>
              <td>{r.stats.mdd.toFixed(1)}%</td>
              <td>{r.stats.sellCount}회</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="chart-zoom">
        <span>휠 = 확대·축소 · 끌기 또는 아래 막대 = 좌우 이동{!full && shown.length > 0 && ` · ${shown[0].date} ~ ${shown[shown.length - 1].date}`}</span>
        <button type="button" onClick={() => zoom(0.6)} aria-label="확대">＋</button>
        <button type="button" onClick={() => zoom(1 / 0.6)} aria-label="축소">−</button>
        <button type="button" onClick={() => setView([0, N - 1])} disabled={full}>전체 보기</button>
      </div>
      <div ref={boxRef} className="chart-zoom-box">
      <ResponsiveContainer width="100%" height={380}>
        <ComposedChart data={shown}>
          <defs>
            <linearGradient id="stockSplit" x1="0" y1="0" x2="1" y2="0">
              {stockStops.map((st, i) => (
                <stop key={i} offset={`${(st.offset * 100).toFixed(4)}%`} stopColor={st.hot ? HOT_COLOR : STOCK_COLOR} />
              ))}
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#2e303a" />
          <XAxis dataKey="date" minTickGap={80} />
          <YAxis tickFormatter={v => `${(v / 1e8).toFixed(1)}억`} width={55} />
          <YAxis yAxisId="price" orientation="right" tickFormatter={v => `$${v.toFixed(0)}`} width={45} stroke={PRICE_COLOR} />
          <Tooltip content={<CustomTooltip />} />
          {clipRanges(regimeRanges).map(([s, e]) => (
            <ReferenceArea key={`rg-${s}-${e}`} x1={s} x2={e} fill={REGIME_COLOR} fillOpacity={0.22} strokeOpacity={0} ifOverflow="visible" />
          ))}
          {clipRanges(boostRanges).map(([s, e]) => (
            <ReferenceArea key={`${s}-${e}`} x1={s} x2={e} fill="#f59e0b" fillOpacity={0.14} strokeOpacity={0} ifOverflow="visible" />
          ))}
          <Area
            type="monotone" dataKey="pool" stackId="1"
            fill="#3b82f6" fillOpacity={0.6} stroke="#3b82f6" strokeWidth={1}
            isAnimationActive={false}
          />
          <Area
            type="monotone" dataKey="stock" stackId="1"
            fill="url(#stockSplit)" fillOpacity={0.6} stroke="url(#stockSplit)" strokeWidth={1}
            isAnimationActive={false}
          />
          <Line
            type="monotone" dataKey="totalIn"
            stroke="#9ca3af" strokeDasharray="4 3" strokeWidth={1.5}
            dot={false} isAnimationActive={false}
          />
          <Line
            yAxisId="price" type="monotone" dataKey="priceUSD"
            stroke={PRICE_COLOR} strokeDasharray="5 4" strokeWidth={2}
            dot={false} isAnimationActive={false}
          />
          <Scatter dataKey="sell" shape={<SellDot />} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      </div>
      <input type="range" className="chart-zoom-scroll" min={0} max={Math.max(0, N - 1 - (view[1] - view[0]))} value={view[0]}
        disabled={full} aria-label="차트 좌우 이동"
        style={{ '--thumb': `${((view[1] - view[0]) / Math.max(1, N - 1)) * 100}%` }}
        onChange={e => { const a = Number(e.target.value); setView(([x, y]) => clampView(a, a + (y - x))) }} />
      <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 8, marginBottom: 18, display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          <span>
            <span style={{ display: 'inline-block', width: 14, borderTop: `2px dashed ${PRICE_COLOR}`, marginRight: 6, verticalAlign: 'middle' }} />
            파란 점선 = TQQQ 가격 (오른쪽 축, $)
          </span>
          {settings.enabled && boostRanges.length > 0 && (
            <span>
              <span style={{ display: 'inline-block', width: 10, height: 10, background: '#f59e0b', opacity: 0.4, marginRight: 6, verticalAlign: 'middle' }} />
              세로 음영 = POOL 부스터 발동 중 (고점 대비 -{settings.drawdownPct}% 이상 하락)
            </span>
          )}
          {hasHot && (
            <span>
              <span style={{ display: 'inline-block', width: 10, height: 10, background: HOT_COLOR, opacity: 0.75, marginRight: 6, verticalAlign: 'middle' }} />
              주식 영역이 주황색 = RSI(14) {throttleRsi} 이상 과열 스로틀 구간 (그 주 POOL 재투자 중단, 정액 적립은 유지)
            </span>
          )}
          {regimeRanges.length > 0 && (
            <span>
              <span style={{ display: 'inline-block', width: 10, height: 10, background: REGIME_COLOR, opacity: 0.6, marginRight: 6, verticalAlign: 'middle' }} />
              세로 청회색 음영 = 나스닥100이 {settings.regimeMaLen}일선 아래 (POOL 지출 정지, 정액 적립은 유지)
            </span>
          )}
        </div>

      <table className="sell-table">
        <thead>
          <tr>
            <th>#</th>
            <th style={{ textAlign: 'left' }}>날짜</th>
            <th>가격$</th>
            <th>수익률</th>
            <th>RSI</th>
            <th>이격도</th>
            <th>POOL잔액</th>
            {(settings.relaxEnabled || settings.tierEnabled) && <th>구분</th>}
          </tr>
        </thead>
        <tbody>
          {trades.map(t => (
            <tr key={t.sellNo}>
              <td>{t.sellNo}</td>
              <td style={{ textAlign: 'left' }}>{t.date}</td>
              <td>${t.priceUSD.toFixed(2)}</td>
              <td style={{ color: t.returnPct >= 0 ? '#10b981' : '#ef4444' }}>
                {fmtPct(t.returnPct)}
              </td>
              <td>{t.rsi.toFixed(1)}</td>
              <td>{t.disp.toFixed(1)}%</td>
              <td>{fmtB(t.poolAfter)}</td>
              {(settings.relaxEnabled || settings.tierEnabled) && (
                <td style={{ color: t.relaxed ? '#f59e0b' : t.tier === 1 ? '#38bdf8' : '#9ca3af' }}>{t.relaxed ? '완화' : t.tier === 1 ? '1단' : '기본'}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {settings.enabled && (
        <>
          <div className="sub-heading">부스터 매수 내역 ({boostTrades.length}회)</div>
          <table className="sell-table">
            <thead>
              <tr>
                <th>#</th>
                <th style={{ textAlign: 'left' }}>날짜</th>
                <th>가격$</th>
                <th>POOL(전)</th>
                <th>비율</th>
                <th>매수금액</th>
                <th>POOL(후)</th>
              </tr>
            </thead>
            <tbody>
              {boostTrades.map((b, i) => (
                <tr key={`${b.date}-${i}`}>
                  <td>{i + 1}</td>
                  <td style={{ textAlign: 'left' }}>{b.date}</td>
                  <td>${b.priceUSD.toFixed(2)}</td>
                  <td>{fmtB(b.poolBefore)}</td>
                  <td>{b.ratioPct.toFixed(0)}%</td>
                  <td>{fmtB(b.buyAmt)}</td>
                  <td>{fmtB(b.poolAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  )
}

function App() {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS)
  const [draft, setDraft] = useState(DEFAULT_SETTINGS)
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings)

  const windows = useMemo(() => getRollingWindows(settings), [settings])
  const realCount = windows.filter(w => w.source === 'real').length
  const simCount = windows.length - realCount
  const indepCount = windows.filter(w => w.independent).length
  const [sel, setSel] = useState(null)
  const [view, setView] = useState('rolling')
  // 메뉴 접힘 상태는 새로고침해도 유지
  const [navCollapsed, setNavCollapsed] = useState(
    () => localStorage.getItem('navCollapsed') === '1')
  const toggleNav = () => setNavCollapsed(v => {
    localStorage.setItem('navCollapsed', v ? '0' : '1')
    return !v
  })

  const applySettings = () => setSettings(draft)

  return (
    <div className="page">
      <header>
        <h1>{view.startsWith('soxl') ? 'SOXL 단기 전략 대시보드' : 'TQQQ MA180 전략 대시보드'}</h1>
        <div className="sub">데이터 최신일: {DATA_END} (매일 자동 갱신)</div>
      </header>
      {(view === 'rolling' || view === 'custom') && <>
        <RulesPanel settings={settings} />
        <ParametersPanel draft={draft} onDraftChange={setDraft} onApply={applySettings} dirty={dirty} />
      </>}

      <div className="layout">
        <Sidebar
          view={view}
          onSelect={id => { setView(id); if (id !== 'custom') setSel(null) }}
          collapsed={navCollapsed}
          onToggle={toggleNav}
        />
        <div className="main-content">
          {view === 'info' && <StrategyInfo />}
          {view === 'boosterStatus' && <BoosterStatusPanel settings={settings} />}
          {view === 'sellStatus' && <SellStatusPanel settings={settings} />}
          {view === 'monitor' && <Monitor />}
          {view === 'ddRecord' && <DrawdownRecord />}
          {view === 'ddMonitor' && <DrawdownMonitor />}
          {view === 'soxlShort' && <SoxlSummary />}
          {view === 'soxlBoard' && <SoxlBoard />}

          {view === 'custom' && (
            <>
              <CustomRangeForm onRun={setSel} />
              {sel && isCustomWindow(sel) && <BacktestDetail window={sel} settings={settings} />}
            </>
          )}

          {view === 'rolling' && (
            <>
              <section className="section-title">
                5년 롤링 윈도우 (1년씩 슬라이드) — 합성 {simCount}개 + 실제 {realCount}개 = {windows.length}개 (독립 표본 {indepCount}개)
              </section>
              <p style={{ fontSize: 12, color: '#9ca3af', textAlign: 'left', margin: '-8px 0 12px' }}>
                오래된 순. 앞쪽 {simCount}개는 실제 데이터가 없는 {SIM_START.slice(0, 7)}~{DATA_START.slice(0, 7)} 구간을
                합성 TQQQ로 채운 것이고(점선 카드), 뒤쪽 {realCount}개가 실제 TQQQ {DATA_START.slice(0, 7)}~{DATA_END.slice(0, 7)}입니다.
                5년 창을 1년씩 밀었습니다. 합성 창 중 2010-02 이후 시작분은 실제 창과 같은 기간이라 뺐습니다.
              </p>
              <p style={{ fontSize: 12, color: '#9ca3af', textAlign: 'left', margin: '0 0 12px' }}>
                <span style={{ display: 'inline-block', width: 10, height: 10, background: '#3a3a24', border: '1px solid #a3a34d', marginRight: 6, verticalAlign: 'middle' }} />
                <b>카키색 {indepCount}개 = 실질 독립 표본.</b> 가장 오래된 창부터 서로 겹치지 않게 이어 붙인 사슬입니다
                (전체 27.4년 ÷ 창 5년 = 5.5개가 상한). <b>창 {windows.length}개가 검증 {windows.length}회는 아닙니다</b> —
                나머지 {windows.length - indepCount}개는 이 {indepCount}개와 데이터를 4년씩 나눠 쓰는 것이라 별도 표본이 아닙니다.
                겹치는 창을 독립인 양 세면 신뢰구간이 실제보다 좁게 나옵니다.
              </p>
              <WindowGrid windows={windows} selected={sel} onSelect={setSel} />
              {sel && !isCustomWindow(sel) && <BacktestDetail window={sel} settings={settings} />}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default App
