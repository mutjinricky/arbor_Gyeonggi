// 외부 데이터의 fetched_at·기준일을 한 곳에서 노출.
// fetchExternal.mjs / 기타 수집기가 생성한 JSON의 fetched_at 또는 별도 필드를 읽음.

import fireRisk from '../../data/external/fire_risk_sigungu.json'
import weather from '../../data/external/weather_sigungu.json'
import soil from '../../data/external/soil_sigungu.json'
import fireHistory from '../../data/external/fire_history_sigungu.json'
import ggClimate from '../../data/external/gg_climate_phase1.json'

function formatDate(iso) {
  if (!iso) return '미상'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${mo}-${da} ${h}:${mi}`
}

function ageLabel(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const hours = Math.round((Date.now() - d) / (1000 * 60 * 60))
  if (hours < 1) return '방금'
  if (hours < 24) return `${hours}시간 전`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}일 전`
  const months = Math.round(days / 30)
  if (months < 12) return `${months}개월 전`
  return `${Math.round(months / 12)}년 전`
}

export const DATA_FRESHNESS = [
  {
    key: 'fire_risk',
    label: '산불 위험 (실시간)',
    source: '산림청 산불위험예보 API',
    fetched_at: fireRisk?.fetched_at,
    reference: fireRisk?.by_sigun
      ? Object.values(fireRisk.by_sigun)[0]?.analdate
      : null,
    refresh: '3시간 간격 (산림청 표준)',
    granularity: '시군구 (31/31)'
  },
  {
    key: 'weather',
    label: '기상 스트레스 (실시간)',
    source: '기상청 단기예보 API',
    fetched_at: weather?.fetched_at,
    reference: weather
      ? `${weather.base_date} ${weather.base_time} 발표`
      : null,
    refresh: '하루 8회 (02·05·08·11·14·17·20·23시)',
    granularity: '시군 격자 (30/31)'
  },
  {
    key: 'soil',
    label: '토양·지형',
    source: '농진청 토양도 V2 API',
    fetched_at: soil?.fetched_at,
    reference: '농진청 분기별 갱신',
    refresh: '분기 1회',
    granularity: '시군 대표 PNU (22/31)'
  },
  {
    key: 'damage_history',
    label: '피해 이력',
    source: '산림청 산불피해대장 (예년 2016~2025) + 경기기후플랫폼 시군 홍수위험도',
    fetched_at: fireHistory?.fetched_at,
    reference: fireHistory
      ? `${fireHistory.average_period} 평균 (${fireHistory.gyeonggi_totals?.count_10yr_avg}건/년)`
      : null,
    refresh: '연 1회 (산림청 통계연보)',
    granularity: '시군 실측 (산불 60% + 홍수 40%)'
  },
  {
    key: 'vegetation',
    label: '식생·수종 취약성',
    source: '수종 매트릭스 v0.1 + 경기기후플랫폼 수관폐쇄율 + 도시숲표준지 등급 + SDR(과밀)',
    fetched_at: null,
    reference: '복합 — 사이트별 매칭',
    refresh: '데이터셋 갱신 시',
    granularity: '사이트별 (6,305 수관폐쇄율 + 63 활력도 + 582 SDR)'
  },
  {
    key: 'management_gap',
    label: '관리공백·노후도',
    source: '도시공원·가로수길 표준데이터 (지정고시일·식재년도) + 경기기후 읍면동 공원평가 보정',
    fetched_at: null,
    reference: 'CSV 갱신 시',
    refresh: 'data.go.kr 표준데이터 갱신 주기',
    granularity: '사이트별 (CSV 컬럼) + 읍면동 보정 (6,911건)'
  },
  // 보조 데이터 (위험 모델에 직접 또는 간접 기여)
  {
    key: 'gg_climate',
    label: '경기기후플랫폼 (보조)',
    source: '경기기후플랫폼 WFS API · 7개 레이어',
    fetched_at: ggClimate?.fetched_at,
    reference: '시군 홍수·공원·산사태·수관폐쇄율·탄소·식생·녹지',
    refresh: '플랫폼 갱신 주기 (분기·연 단위)',
    granularity: '시군·읍면동·격자·polygon 다층'
  },
  {
    key: 'vworld',
    label: 'VWorld 정밀 지오코딩 (보조)',
    source: 'VWorld 역지오코딩 API',
    fetched_at: null,
    reference: '사이트별 19자리 PNU 매핑 (6,898/6,918, 99.7%)',
    refresh: '사이트 추가 시',
    granularity: '사이트별 정밀 PNU'
  }
]

export { formatDate, ageLabel }
