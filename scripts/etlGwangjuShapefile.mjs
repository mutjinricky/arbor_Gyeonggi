// 경기도 광주시 가로수 Shapefile (.shp + .dbf + .prj) → 가로수길 사이트
// 산림청 전국 가로수 데이터에서 광주시가 누락되어 있어 별도 데이터로 보완.
//
// 입력: data/raw/경기도 광주시_가로수_*/RDL_TREE_PS.{shp,dbf,prj}
// 출력: ETL이 합칠 수 있도록 도로구간(BJD_CDE)별 집계 + 가로수길 사이트 JSON 부분 출력
//
// 좌표계: Korea_2000_Central_Belt_2010 (EPSG:5186) → WGS84 (EPSG:4326)
// 21,472 단목 → 행정동 단위로 약 50~100개 사이트 집계
//
// 사용:
//   node scripts/etlGwangjuShapefile.mjs > data/external/gwangju_trees.json
//
// 또는 import해서 etl.mjs에서 직접 호출 (별도 통합)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as shapefile from 'shapefile'
import proj4 from 'proj4'

proj4.defs(
  'EPSG:5186',
  '+proj=tmerc +lat_0=38 +lon_0=127 +k=1 +x_0=200000 +y_0=600000 +ellps=GRS80 +units=m +no_defs'
)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

// data/raw 또는 data/source-csv 어디든 광주 shapefile 폴더 탐색
function findShpDir() {
  for (const baseDir of [
    path.join(ROOT, 'data', 'raw'),
    path.join(ROOT, 'data', 'source-csv'),
    'c:/Users/kangh/gyeonggi_mvp/public_data'
  ]) {
    if (!fs.existsSync(baseDir)) continue
    for (const entry of fs.readdirSync(baseDir)) {
      if (/광주시_가로수/.test(entry)) {
        const full = path.join(baseDir, entry)
        if (fs.statSync(full).isDirectory() && fs.existsSync(path.join(full, 'RDL_TREE_PS.shp'))) {
          return full
        }
      }
    }
  }
  return null
}

const TODAY = new Date('2026-05-28')

function round(n, p) {
  const k = Math.pow(10, p)
  return Math.round(n * k) / k
}

async function main() {
  const dir = findShpDir()
  if (!dir) {
    console.error('광주시 Shapefile 폴더를 찾을 수 없음')
    process.exit(1)
  }
  console.error(`Shapefile 디렉토리: ${dir}`)

  const shpPath = path.join(dir, 'RDL_TREE_PS.shp')
  const dbfPath = path.join(dir, 'RDL_TREE_PS.dbf')

  // 행정동(BJD_CDE)별 집계
  const groups = new Map()
  const source = await shapefile.open(shpPath, dbfPath, { encoding: 'euc-kr' })
  let count = 0
  let outOfBbox = 0
  while (true) {
    const r = await source.read()
    if (r.done) break
    count++
    const { geometry, properties } = r.value
    if (!geometry || !geometry.coordinates) continue
    const [x, y] = geometry.coordinates
    let lng, lat
    try {
      ;[lng, lat] = proj4('EPSG:5186', 'EPSG:4326', [x, y])
    } catch {
      continue
    }
    if (!isFinite(lat) || !isFinite(lng)) continue
    // 경기 bbox
    if (!(lat >= 36.8 && lat <= 38.3 && lng >= 126.4 && lng <= 127.9)) {
      outOfBbox++
      continue
    }
    const bjd = properties.BJD_CDE || '미상'
    const treeCode = properties.TRE_CDE || '미상'
    const treYmd = properties.TRE_YMD || ''
    const locDes = properties.LOC_DES || ''
    if (!groups.has(bjd)) {
      groups.set(bjd, {
        bjd,
        locDes: locDes,
        xs: [],
        ys: [],
        speciesCount: new Map(),
        years: []
      })
    }
    const g = groups.get(bjd)
    g.xs.push(lng)
    g.ys.push(lat)
    g.speciesCount.set(treeCode, (g.speciesCount.get(treeCode) || 0) + 1)
    // 식재일자 (placeholder 1900-01-01 제외)
    if (treYmd && treYmd.length >= 4) {
      const yr = Number(treYmd.slice(0, 4))
      if (yr > 1950 && yr <= TODAY.getFullYear()) g.years.push(yr)
    }
  }

  console.error(`단목 총 ${count}개 · 경기 bbox 밖 ${outOfBbox}개 · 행정동 ${groups.size}개`)

  const sites = []
  let idx = 0
  for (const g of groups.values()) {
    const cx = g.xs.reduce((a, b) => a + b, 0) / g.xs.length
    const cy = g.ys.reduce((a, b) => a + b, 0) / g.ys.length
    // 수종코드(TRE018 등) → "혼효림" 일괄 치환. 코드표 미보유로 정확 수종명 불가.
    // 원본 코드 분포는 _species_mix에 보존하여 향후 매핑 작업 시 활용 가능.
    const speciesMix = [...g.speciesCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([s, c]) => `${s}(${c})`)
      .join(', ')
    const avgYear = g.years.length
      ? Math.round(g.years.reduce((a, b) => a + b, 0) / g.years.length)
      : null
    const years = avgYear ? TODAY.getFullYear() - avgYear : null
    idx++
    sites.push({
      id: `GG-GWANGJU-DONG-${String(idx).padStart(4, '0')}`,
      name: `${g.locDes || g.bjd} 가로수 (광주시)`,
      type: 'street_tree',
      city: '광주시',
      address: `경기도 광주시 ${g.locDes || ''}`.trim(),
      latitude: round(cy, 6),
      longitude: round(cx, 6),
      area_m2: null,
      length_m: null,
      main_species: '혼효림',
      managing_agency: '광주시 공원정책과',
      source_dataset: '경기도 광주시 가로수 (Shapefile, 단목)',
      source_url: 'https://data.gg.go.kr/',
      _coord_approx: true,
      _established_years: years,
      _tree_count: g.xs.length,
      _species_mix: speciesMix,
      _bjd_code: g.bjd
    })
  }

  console.error(`집계: ${sites.length}개 사이트`)
  // 표준 출력은 JSON
  console.log(JSON.stringify(sites, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
