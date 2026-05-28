// 경기기후플랫폼 WFS API 통합 수집기
// 4단계로 진행:
//   Phase 1: 시군 단위 데이터 (홍수위험·시군공원점수)
//   Phase 2: 읍면동 공원평가 (사이트 좌표 → 읍면동 매칭)
//   Phase 3: 산사태 polygon (1등급·취약지역) → 사이트 INTERSECTS
//   Phase 4: 격자 데이터 (교목피도·수목높이·토양탄소·식생도·녹지) → 시군별 BBOX
//
// 결과는 data/external/gg_climate_*.json 캐시. ETL에서 자동 머지.
//
// 사용:
//   node --env-file=.env scripts/fetchGgClimate.mjs phase1
//   node --env-file=.env scripts/fetchGgClimate.mjs phase2
//   node --env-file=.env scripts/fetchGgClimate.mjs phase3
//   node --env-file=.env scripts/fetchGgClimate.mjs phase4
//   node --env-file=.env scripts/fetchGgClimate.mjs all

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const EXT_DIR = path.join(ROOT, 'data', 'external')

const KEY = process.env.GG_CLIMATE_KEY
if (!KEY) {
  console.error('GG_CLIMATE_KEY 미설정. .env에 추가 후 재실행.')
  process.exit(1)
}

const WFS_BASE = 'https://climate.gg.go.kr/ols/api/geoserver/wfs'

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

// WFS GetFeature 호출 (BBOX 또는 maxFeatures)
async function wfsGetFeature({ typename, bbox, maxFeatures = 5000, attempt = 1 }) {
  const url = new URL(WFS_BASE)
  url.searchParams.set('service', 'WFS')
  url.searchParams.set('version', '1.1.0')
  url.searchParams.set('request', 'GetFeature')
  url.searchParams.set('typename', typename)
  url.searchParams.set('outputFormat', 'application/json')
  url.searchParams.set('maxFeatures', String(maxFeatures))
  url.searchParams.set('srsName', 'EPSG:4326')
  if (bbox) url.searchParams.set('bbox', bbox)
  url.searchParams.set('apiKey', KEY)
  const res = await fetch(url)
  if (res.status === 429 && attempt < 5) {
    await sleep(2000 * attempt)
    return wfsGetFeature({ typename, bbox, maxFeatures, attempt: attempt + 1 })
  }
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const text = await res.text()
  if (text.startsWith('<?xml')) {
    const msg = text.match(/<ows:ExceptionText>([^<]+)<\/ows:ExceptionText>/)?.[1] || 'XML 응답'
    throw new Error(msg)
  }
  return JSON.parse(text)
}

// ──────────────────────────────────────────
// Phase 1: 시군 단위
// ──────────────────────────────────────────
async function phase1() {
  console.log('\n=== Phase 1: 시군 단위 (홍수위험·공원점수) ===')

  // 시군 홍수위험도 지수
  console.log('[sgg_flod_dngr_evl] 시군 홍수위험도 지수')
  const flood = await wfsGetFeature({ typename: 'spggcee:sgg_flod_dngr_evl', maxFeatures: 200 })
  const floodByCity = {}
  for (const f of flood.features || []) {
    let name = f.properties.sgg_nm || ''
    name = name.replace(/^경기도\s*/, '').trim()
    if (!name) continue
    // 시군별 최신 연도 우선
    const existing = floodByCity[name]
    if (!existing || Number(f.properties.crtr_yr) > Number(existing.crtr_yr)) {
      floodByCity[name] = {
        flood_risk_idx: Number(f.properties.flod_dngr_idx),
        oldbuld_idx: Number(f.properties.flod_dngr_oldbuld_idx),
        ppltn_idx: Number(f.properties.flod_dngr_ppltn_idx),
        crtr_yr: f.properties.crtr_yr
      }
    }
  }
  console.log(`  수집: ${Object.keys(floodByCity).length} 시군`)

  await sleep(500)

  // 시군 공원 종합 점수
  console.log('[sigun_park_scr] 시군 파크 점수')
  const park = await wfsGetFeature({ typename: 'spggcee:sigun_park_scr', maxFeatures: 200 })
  const parkByCity = {}
  for (const f of park.features || []) {
    const name = f.properties.sigun_nm || ''
    if (!name) continue
    const existing = parkByCity[name]
    if (!existing || (f.properties.crtr_ymd > existing.crtr_ymd)) {
      parkByCity[name] = {
        snths_scr: Number(f.properties.park_snths_scr),
        grbt_area_rt: Number(f.properties.grbt_area_rt),
        bnt_ppltn_rt: Number(f.properties.park_srvc_bnt_ppltn_rt),
        crtr_ymd: f.properties.crtr_ymd
      }
    }
  }
  console.log(`  수집: ${Object.keys(parkByCity).length} 시군`)

  const out = {
    _summary: '경기기후플랫폼 Phase1 - 시군 홍수·공원 점수',
    fetched_at: new Date().toISOString(),
    source: '경기기후플랫폼 WFS (sgg_flod_dngr_evl, sigun_park_scr)',
    flood_by_city: floodByCity,
    park_by_city: parkByCity
  }
  fs.writeFileSync(path.join(EXT_DIR, 'gg_climate_phase1.json'), JSON.stringify(out, null, 2), 'utf8')
  console.log('  → gg_climate_phase1.json')
}

// ──────────────────────────────────────────
// Phase 2: 읍면동 공원 평가
// ──────────────────────────────────────────
async function phase2() {
  console.log('\n=== Phase 2: 읍면동 공원평가 (tm_emd_park_scr) ===')
  // 경기도 전체 BBOX
  const ggBbox = '126.4,36.8,127.9,38.3,EPSG:4326'
  const data = await wfsGetFeature({
    typename: 'spggcee:tm_emd_park_scr',
    bbox: ggBbox,
    maxFeatures: 5000
  })
  console.log(`  수집: ${data.features?.length || 0} 읍면동 polygon`)
  // emd_cd → { snths_scr, geometry } 매핑 저장
  const features = (data.features || []).map((f) => ({
    emd_cd: (f.properties.emd_cd || '').trim(),
    emd_nm: f.properties.emd_nm,
    sigun_nm: f.properties.sigun_nm,
    snths_scr: Number(f.properties.park_snths_scr),
    geometry: f.geometry
  }))
  const out = {
    _summary: '경기기후플랫폼 Phase2 - 읍면동 공원평가',
    fetched_at: new Date().toISOString(),
    source: '경기기후플랫폼 WFS (tm_emd_park_scr)',
    features
  }
  fs.writeFileSync(path.join(EXT_DIR, 'gg_climate_phase2.json'), JSON.stringify(out), 'utf8')
  console.log('  → gg_climate_phase2.json (' + features.length + ' polygon)')
}

// ──────────────────────────────────────────
// Phase 3: 산사태 polygon
// ──────────────────────────────────────────
async function phase3() {
  console.log('\n=== Phase 3: 산사태 polygon ===')
  const ggBbox = '126.4,36.8,127.9,38.3,EPSG:4326'

  // 산사태 1등급
  console.log('[ldsld_grd1] 산사태 1등급구역')
  const grade1 = await wfsGetFeature({
    typename: 'spggcee:ldsld_grd1',
    bbox: ggBbox,
    maxFeatures: 50000
  })
  console.log(`  ${grade1.features?.length || 0} polygon`)

  await sleep(500)

  // 산사태 취약지역
  console.log('[ldsld_weak_rgn] 산사태 취약지역')
  const weak = await wfsGetFeature({
    typename: 'spggcee:ldsld_weak_rgn',
    bbox: ggBbox,
    maxFeatures: 50000
  })
  console.log(`  ${weak.features?.length || 0} polygon`)

  const out = {
    _summary: '경기기후플랫폼 Phase3 - 산사태 polygon',
    fetched_at: new Date().toISOString(),
    source: '경기기후플랫폼 WFS (ldsld_grd1, ldsld_weak_rgn)',
    grade1_polygons: (grade1.features || []).map((f) => f.geometry),
    weak_polygons: (weak.features || []).map((f) => ({
      sigun_nm: f.properties.sigun_nm,
      emd_nm: f.properties.emd_nm,
      addr: f.properties.lotno_addr,
      geometry: f.geometry
    }))
  }
  fs.writeFileSync(path.join(EXT_DIR, 'gg_climate_phase3.json'), JSON.stringify(out), 'utf8')
  console.log('  → gg_climate_phase3.json')
}

// ──────────────────────────────────────────
// Phase 4: 격자 데이터 (시군별 BBOX, centroid만 보존)
// ──────────────────────────────────────────
function centroid(geom) {
  // GeoJSON Polygon/MultiPolygon → 첫 ring의 평균. 정확한 무게중심 아니지만 사이트 매칭에 충분.
  if (!geom) return null
  let coords = null
  if (geom.type === 'Polygon') coords = geom.coordinates[0]
  else if (geom.type === 'MultiPolygon') coords = geom.coordinates[0][0]
  else if (geom.type === 'Point') return geom.coordinates
  if (!coords || coords.length === 0) return null
  let sx = 0, sy = 0
  for (const [x, y] of coords) { sx += x; sy += y }
  return [sx / coords.length, sy / coords.length]
}

async function phase4() {
  console.log('\n=== Phase 4: 격자 데이터 (시군별 BBOX, centroid 보존) ===')
  // 시군 BBOX: 큰 시군은 4분할
  const CITY_BBOX = {
    수원시: [['126.95,37.20,127.025,37.26', '127.025,37.20,127.10,37.26', '126.95,37.26,127.025,37.32', '127.025,37.26,127.10,37.32']],
    성남시: [['127.05,37.35,127.135,37.425', '127.135,37.35,127.22,37.425', '127.05,37.425,127.135,37.50', '127.135,37.425,127.22,37.50']],
    의정부시: ['126.99,37.69,127.10,37.79'],
    안양시: ['126.91,37.36,127.00,37.43'],
    부천시: ['126.72,37.45,126.82,37.55'],
    광명시: ['126.83,37.43,126.91,37.52'],
    평택시: [['126.83,36.92,127.065,37.025', '127.065,36.92,127.30,37.025', '126.83,37.025,127.065,37.13', '127.065,37.025,127.30,37.13']],
    동두천시: ['127.02,37.83,127.13,37.97'],
    안산시: [['126.65,37.18,126.80,37.305', '126.80,37.18,126.95,37.305', '126.65,37.305,126.80,37.43', '126.80,37.305,126.95,37.43']],
    고양시: [['126.69,37.55,126.83,37.67', '126.83,37.55,126.97,37.67', '126.69,37.67,126.83,37.79', '126.83,37.67,126.97,37.79']],
    과천시: ['126.97,37.39,127.04,37.48'],
    구리시: ['127.12,37.55,127.18,37.65'],
    남양주시: [['127.10,37.55,127.25,37.67', '127.25,37.55,127.40,37.67', '127.10,37.67,127.25,37.79', '127.25,37.67,127.40,37.79']],
    오산시: ['127.03,37.10,127.13,37.21'],
    시흥시: ['126.71,37.30,126.87,37.49'],
    군포시: ['126.88,37.30,126.99,37.40'],
    의왕시: ['126.92,37.30,127.00,37.41'],
    하남시: ['127.13,37.47,127.30,37.60'],
    용인시: [['127.05,37.07,127.195,37.23', '127.195,37.07,127.34,37.23', '127.05,37.23,127.195,37.39', '127.195,37.23,127.34,37.39']],
    파주시: [['126.62,37.69,126.835,37.855', '126.835,37.69,127.05,37.855', '126.62,37.855,126.835,38.02', '126.835,37.855,127.05,38.02']],
    이천시: [['127.30,37.10,127.425,37.265', '127.425,37.10,127.55,37.265', '127.30,37.265,127.425,37.43', '127.425,37.265,127.55,37.43']],
    안성시: [['127.10,36.86,127.29,36.995', '127.29,36.86,127.48,36.995', '127.10,36.995,127.29,37.13', '127.29,36.995,127.48,37.13']],
    김포시: [['126.43,37.55,126.62,37.67', '126.62,37.55,126.81,37.67', '126.43,37.67,126.62,37.79', '126.62,37.67,126.81,37.79']],
    화성시: [['126.65,36.95,126.925,37.125', '126.925,36.95,127.20,37.125', '126.65,37.125,126.925,37.30', '126.925,37.125,127.20,37.30']],
    광주시: [['127.18,37.27,127.34,37.41', '127.34,37.27,127.50,37.41', '127.18,37.41,127.34,37.55', '127.34,37.41,127.50,37.55']],
    양주시: [['126.95,37.73,127.075,37.83', '127.075,37.73,127.20,37.83', '126.95,37.83,127.075,37.93', '127.075,37.83,127.20,37.93']],
    포천시: [['127.05,37.79,127.25,37.985', '127.25,37.79,127.45,37.985', '127.05,37.985,127.25,38.18', '127.25,37.985,127.45,38.18']],
    여주시: [['127.45,37.13,127.615,37.275', '127.615,37.13,127.78,37.275', '127.45,37.275,127.615,37.42', '127.615,37.275,127.78,37.42']],
    연천군: [['126.85,37.95,127.00,38.125', '127.00,37.95,127.15,38.125', '126.85,38.125,127.00,38.30', '127.00,38.125,127.15,38.30']],
    가평군: [['127.30,37.65,127.475,37.85', '127.475,37.65,127.65,37.85', '127.30,37.85,127.475,38.05', '127.475,37.85,127.65,38.05']],
    양평군: [['127.30,37.30,127.54,37.525', '127.54,37.30,127.78,37.525', '127.30,37.525,127.54,37.75', '127.54,37.525,127.78,37.75']]
  }

  const layers = [
    { typename: 'spggcee:tree_cvg', field: 'tree_cvg' },
    { typename: 'spggcee:tree_avg_hgt', field: 'tree_avg_hgt' },
    { typename: 'spggcee:soil_mrcog_cbn_strgat', field: 'soil_1kg_mrcog_cbn_strgat' },
    { typename: 'spggcee:soil_cbn_vul', field: 'soil_cbn_vul_idx' },
    { typename: 'spggcee:forest_cbn_abpvl', field: 'cbn_abpvl' }
  ]

  for (const layer of layers) {
    const name = layer.typename.replace('spggcee:', '')
    const layerDir = path.join(EXT_DIR, `gg_climate_grid_${name}`)
    fs.mkdirSync(layerDir, { recursive: true })

    console.log(`[${name}] 격자 데이터`)
    for (const [city, bboxes] of Object.entries(CITY_BBOX)) {
      const cityFile = path.join(layerDir, `${city}.json`)
      if (fs.existsSync(cityFile)) {
        const ex = JSON.parse(fs.readFileSync(cityFile, 'utf8'))
        console.log(`  ${city}: 캐시 ${ex.length}건`)
        continue
      }
      const bboxList = Array.isArray(bboxes[0]) ? bboxes[0] : bboxes
      const merged = []
      for (const bbox of bboxList) {
        try {
          const data = await wfsGetFeature({
            typename: layer.typename,
            bbox: bbox + ',EPSG:4326',
            maxFeatures: 20000
          })
          for (const f of data.features || []) {
            const v = Number(f.properties[layer.field])
            if (!isFinite(v)) continue
            const c = centroid(f.geometry)
            if (!c) continue
            merged.push({ x: c[0], y: c[1], v })
          }
        } catch (e) {
          console.warn(`    ${city} ${bbox}: ${e.message}`)
        }
        await sleep(500)
      }
      fs.writeFileSync(cityFile, JSON.stringify(merged), 'utf8')
      console.log(`  ${city}: ${merged.length}건`)
    }
    console.log(`  → ${layerDir}/`)
  }
}

// ──────────────────────────────────────────
const mode = process.argv[2] || 'all'

;(async () => {
  fs.mkdirSync(EXT_DIR, { recursive: true })
  if (mode === 'phase1' || mode === 'all') await phase1()
  if (mode === 'phase2' || mode === 'all') await phase2()
  if (mode === 'phase3' || mode === 'all') await phase3()
  if (mode === 'phase4' || mode === 'all') await phase4()
  console.log('\n완료')
})().catch((e) => {
  console.error('FAIL:', e)
  process.exit(1)
})
