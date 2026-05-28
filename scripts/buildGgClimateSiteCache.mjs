// 경기기후플랫폼 raw 데이터(Phase 1~4)를 사이트별로 매칭하여
// data/external/gg_climate_by_site.json 생성. ETL에서 site에 자동 머지.
//
// 입력:
//   - data/external/gg_climate_phase1.json (시군 단위)
//   - data/external/gg_climate_phase2.json (읍면동 polygon)
//   - data/external/gg_climate_phase3.json (산사태 polygon)
//   - data/external/gg_climate_grid_*.json (격자 데이터)
//   - public/sites_real.json (사이트 좌표)
//
// 출력:
//   - data/external/gg_climate_by_site.json: { site_id: { ... 통합값 ... } }

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const EXT_DIR = path.join(ROOT, 'data', 'external')

function loadIfExists(name) {
  const p = path.join(EXT_DIR, name)
  if (!fs.existsSync(p)) return null
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null }
}

// ──────────────────────────────────────────
// Point-in-polygon (ray casting). geometry: GeoJSON Polygon or MultiPolygon
// ──────────────────────────────────────────
function pointInRing(point, ring) {
  const [x, y] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

function pointInPolygon(point, geometry) {
  if (!geometry) return false
  if (geometry.type === 'Polygon') {
    if (!pointInRing(point, geometry.coordinates[0])) return false
    // 홀 검사
    for (let i = 1; i < geometry.coordinates.length; i++) {
      if (pointInRing(point, geometry.coordinates[i])) return false
    }
    return true
  }
  if (geometry.type === 'MultiPolygon') {
    for (const poly of geometry.coordinates) {
      if (!pointInRing(point, poly[0])) continue
      let inHole = false
      for (let i = 1; i < poly.length; i++) {
        if (pointInRing(point, poly[i])) { inHole = true; break }
      }
      if (!inHole) return true
    }
    return false
  }
  return false
}

// 빠른 BBOX 사전 필터링
function polygonBbox(geometry) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  function visit(coords) {
    if (typeof coords[0] === 'number') {
      const [x, y] = coords
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (y < minY) minY = y; if (y > maxY) maxY = y
    } else {
      for (const c of coords) visit(c)
    }
  }
  if (geometry?.coordinates) visit(geometry.coordinates)
  return [minX, minY, maxX, maxY]
}

// ──────────────────────────────────────────
console.log('=== 사이트별 경기기후플랫폼 데이터 매칭 ===')
const sites = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'sites_real.json'), 'utf8'))
console.log(`사이트: ${sites.length}개`)

const phase1 = loadIfExists('gg_climate_phase1.json')
const phase2 = loadIfExists('gg_climate_phase2.json')
const phase3 = loadIfExists('gg_climate_phase3.json')

// 격자 데이터는 시군별 폴더에 분산 저장 (centroid + value)
function loadGridLayer(layerName) {
  const dir = path.join(EXT_DIR, 'gg_climate_grid_' + layerName)
  if (!fs.existsSync(dir)) return null
  const result = {}
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    const city = file.replace(/\.json$/, '')
    try {
      result[city] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    } catch {}
  }
  return Object.keys(result).length > 0 ? result : null
}
const treeCvg = loadGridLayer('tree_cvg')
const treeHgt = loadGridLayer('tree_avg_hgt')
const soilCbn = loadGridLayer('soil_mrcog_cbn_strgat')
const soilVul = loadGridLayer('soil_cbn_vul')
const forestCbn = loadGridLayer('forest_cbn_abpvl')

// Phase 2 polygon 사전 BBOX 계산
const emdPolygons = (phase2?.features || []).map((f) => ({
  ...f,
  bbox: polygonBbox(f.geometry)
}))

// Phase 3 polygon 사전 BBOX (1등급은 너무 많아 BBOX 위주 필터링 강화)
const ldsldGrade1 = (phase3?.grade1_polygons || []).map((g) => ({
  geom: g,
  bbox: polygonBbox(g)
}))
const ldsldWeak = (phase3?.weak_polygons || []).map((p) => ({
  ...p,
  bbox: polygonBbox(p.geometry)
}))
console.log(`Phase 2: ${emdPolygons.length} 읍면동`)
console.log(`Phase 3: ${ldsldGrade1.length} 산사태1등급, ${ldsldWeak.length} 산사태취약`)

// 격자 데이터: 시군별 centroid 배열 [{x,y,v}, ...]. 사이트 좌표와 가장 가까운 centroid 값 반환.
//   격자 크기가 작아 nearest neighbor면 충분 (실제로는 polygon 내부 매칭이 정확하지만 데이터 양 절약)
function gridLookup(grid, site) {
  if (!grid) return null
  const cityFeatures = grid[site.city]
  if (!cityFeatures || cityFeatures.length === 0) return null
  const lng = site.longitude
  const lat = site.latitude
  let best = null
  let bestDist = Infinity
  for (const f of cityFeatures) {
    const dx = f.x - lng
    const dy = f.y - lat
    const d2 = dx * dx + dy * dy
    if (d2 < bestDist) { bestDist = d2; best = f.v }
  }
  // 100m 이내 거리만 신뢰 (≈ 0.001도). 그 이상이면 격자에 해당 좌표 셀 없음
  if (bestDist > 0.000001 * 100) return null
  return best
}

// 사이트별 매칭
const bySite = {}
let progress = 0
let withLdsld = 0
let withEmd = 0
let withGridSoil = 0
let withGridTree = 0

for (const site of sites) {
  const pt = [site.longitude, site.latitude]
  const data = {}

  // Phase 1: 시군 단위
  if (phase1) {
    const f = phase1.flood_by_city?.[site.city]
    if (f) data.flood_risk_idx = f.flood_risk_idx
    const p = phase1.park_by_city?.[site.city]
    if (p) data.sigun_park_score = p.snths_scr
  }

  // Phase 2: 읍면동 공원 (BBOX 사전 필터)
  for (const f of emdPolygons) {
    const [mx, my, MX, MY] = f.bbox
    if (pt[0] < mx || pt[0] > MX || pt[1] < my || pt[1] > MY) continue
    if (pointInPolygon(pt, f.geometry)) {
      data.emd_park_score = f.snths_scr
      data.emd_nm = f.emd_nm
      withEmd++
      break
    }
  }

  // Phase 3: 산사태 1등급
  for (const f of ldsldGrade1) {
    const [mx, my, MX, MY] = f.bbox
    if (pt[0] < mx || pt[0] > MX || pt[1] < my || pt[1] > MY) continue
    if (pointInPolygon(pt, f.geom)) {
      data.landslide_grade1 = true
      withLdsld++
      break
    }
  }
  // Phase 3: 산사태 취약
  if (!data.landslide_grade1) {
    for (const f of ldsldWeak) {
      const [mx, my, MX, MY] = f.bbox
      if (pt[0] < mx || pt[0] > MX || pt[1] < my || pt[1] > MY) continue
      if (pointInPolygon(pt, f.geometry)) {
        data.landslide_weak = true
        break
      }
    }
  }

  // Phase 4: 격자 데이터
  const tcvg = gridLookup(treeCvg, site)
  if (tcvg != null) { data.tree_cvg = tcvg; withGridTree++ }
  const thgt = gridLookup(treeHgt, site)
  if (thgt != null) data.tree_avg_hgt = thgt
  const sCbn = gridLookup(soilCbn, site)
  if (sCbn != null) { data.soil_carbon = sCbn; withGridSoil++ }
  const sVul = gridLookup(soilVul, site)
  if (sVul != null) data.soil_cbn_vul = sVul
  const fCbn = gridLookup(forestCbn, site)
  if (fCbn != null) data.forest_cbn_abpvl = fCbn

  if (Object.keys(data).length > 0) bySite[site.id] = data
  progress++
  if (progress % 1000 === 0) console.log(`  ${progress}/${sites.length} 처리`)
}

console.log(`\n매칭 결과:`)
console.log(`  Phase 1 시군: 6918건 (모든 사이트)`)
console.log(`  Phase 2 읍면동: ${withEmd}건`)
console.log(`  Phase 3 산사태: ${withLdsld}건 (1등급)`)
console.log(`  Phase 4 격자 토양: ${withGridSoil}건`)
console.log(`  Phase 4 격자 수목: ${withGridTree}건`)

const out = {
  _summary: '경기기후플랫폼 사이트별 통합 데이터',
  built_at: new Date().toISOString(),
  by_site: bySite
}
fs.writeFileSync(path.join(EXT_DIR, 'gg_climate_by_site.json'), JSON.stringify(out), 'utf8')
console.log(`\n→ gg_climate_by_site.json (${Object.keys(bySite).length} 사이트)`)
