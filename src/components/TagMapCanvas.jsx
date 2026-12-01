import { useCallback, useEffect, useRef, useState } from 'react'
import { forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY } from 'd3-force'
import { ZoomIn, ZoomOut, Maximize2 } from 'lucide-react'
import { tagNeighbors, nodeRadius, linkWidth, alwaysLabeledTags, fitView, clampZoom, ageBucket, formatSavedAgo } from '../utils/tagMap'

// Canvas drawing of the tag graph (issue #224). Canvas rather than SVG or a graph
// component: the CSP (style-src 'self') blocks injected styles, and canvas copes with
// thousands of lines. d3-force only computes positions; hit-testing, labels, pan and
// zoom are done here. Colors come from the theme's CSS variables and are re-read
// whenever <html data-theme> changes. Each circle is filled with its age tint (issue
// #225, `ageColors` from the page, which also draws the legend), so selection and hover
// show as outlines rather than fills.

const COLOR_VARS = {
  link: '--color-border-strong',
  linkActive: '--color-primary',
  selectRing: '--color-primary-strong',
  node: '--color-tag-bg',
  favorite: '--color-marigold',
  text: '--color-text',
  halo: '--color-panel',
}

const readColors = (element) => {
  const style = getComputedStyle(element)
  const colors = {}
  for (const [key, variable] of Object.entries(COLOR_VARS)) {
    colors[key] = style.getPropertyValue(variable).trim() || '#888'
  }
  colors.font = style.getPropertyValue('--font-sans').trim() || 'sans-serif'
  return colors
}

const LABEL_SIZE = 12
// Below this on-screen radius a circle's name is hidden unless it is always labeled.
const LABEL_MIN_SCREEN_RADIUS = 14
// Taps and clicks find circles at least this big on screen, however far out the map is zoomed.
const MIN_HIT_RADIUS = 12
const DRAG_THRESHOLD = 4
const ZOOM_STEP = 1.4

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

// Canvas pixel (CSS px from the top-left) -> map coordinates under the current view.
const toWorld = (st, point) => ({
  x: (point.x - st.width / 2 - st.view.x) / st.view.k,
  y: (point.y - st.height / 2 - st.view.y) / st.view.k,
})

export default function TagMapCanvas({ graph, favorites, ageColors, selected, onSelect, centerRequest, reducedMotion }) {
  const stageRef = useRef(null)
  const canvasRef = useRef(null)
  const [tooltip, setTooltip] = useState(null)
  // With reduced motion the first layout settles off screen; say so instead of a blank map.
  const [arranging, setArranging] = useState(reducedMotion)
  // Everything the drawing and pointer code mutates lives here, outside React state,
  // so a simulation tick or a pointer move never re-renders the page.
  // centerOn is defined after startLoop (it needs animateView); the loop reaches it here.
  const centerOnRef = useRef(null)
  const stateRef = useRef({
    nodes: [],
    links: [],
    nodeById: new Map(),
    neighbors: new Map(),
    labeled: new Set(),
    signature: null,
    sim: null,
    view: { x: 0, y: 0, k: 1 },
    autoFit: true,
    width: 0,
    height: 0,
    dpr: 1,
    colors: null,
    selected: null,
    favorites: new Set(),
    ageColors: [],
    hover: null,
    // A tag picked from outside the canvas while the layout is still settling; the map
    // centers on it again once the layout is done.
    pendingCenter: null,
    reducedMotion: false,
    pointers: new Map(),
    press: null,
    pinch: null,
    loopFrame: 0,
    drawFrame: 0,
    viewFrame: 0,
  })

  const draw = useCallback(() => {
    const st = stateRef.current
    const canvas = canvasRef.current
    if (!canvas || !st.colors || !st.width || !st.height) return
    const ctx = canvas.getContext('2d')
    const { width: w, height: h, dpr, view, colors } = st
    const sel = st.selected && st.nodeById.has(st.selected) ? st.selected : null
    const near = sel ? st.neighbors.get(sel) || new Map() : null
    const dimmed = (node) => sel && node.id !== sel && !near.has(node.id)

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    ctx.translate(w / 2 + view.x, h / 2 + view.y)
    ctx.scale(view.k, view.k)

    ctx.lineCap = 'round'
    const minLine = 1 / view.k
    for (const link of st.links) {
      const a = link.source
      const b = link.target
      if (!Number.isFinite(a.x) || !Number.isFinite(b.x)) continue
      // A selected tag shows all of its own lines, highlighted.
      const active = sel && (a.id === sel || b.id === sel)
      ctx.globalAlpha = sel ? (active ? 0.95 : 0.1) : 0.5
      ctx.strokeStyle = active ? colors.linkActive : colors.link
      ctx.lineWidth = Math.max(minLine, linkWidth(link.weight))
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }

    const now = Date.now()
    for (const node of st.nodes) {
      if (!Number.isFinite(node.x)) continue
      const isSelected = node.id === sel
      const isNear = Boolean(near?.has(node.id))
      const isHover = node.id === st.hover
      ctx.globalAlpha = dimmed(node) && !isHover ? 0.22 : 1
      ctx.beginPath()
      ctx.arc(node.x, node.y, node.r, 0, Math.PI * 2)
      ctx.fillStyle = st.ageColors[ageBucket(node.lastSavedAt, now)] || colors.node
      ctx.fill()
      // The fill is the age tint, so the selected tag, its neighbors and the hovered
      // circle are marked by a text-colored outline; the rest get a thin panel-colored
      // edge that keeps touching circles apart.
      const marked = isSelected || isHover || isNear
      ctx.lineWidth = (isSelected ? 3.5 : isHover ? 2.5 : isNear ? 1.5 : 1.25) / view.k
      ctx.strokeStyle = marked ? colors.text : colors.halo
      ctx.stroke()
      const favorite = st.favorites.has(node.id)
      if (favorite) {
        ctx.beginPath()
        ctx.arc(node.x, node.y, node.r + 3.5 / view.k, 0, Math.PI * 2)
        ctx.lineWidth = 2 / view.k
        ctx.strokeStyle = colors.favorite
        ctx.stroke()
      }
      if (isSelected) {
        // A ring of its own, outside any favorite ring, so the selected tag can't be
        // mistaken for one of its outlined neighbors.
        ctx.beginPath()
        ctx.arc(node.x, node.y, node.r + (favorite ? 8 : 5) / view.k, 0, Math.PI * 2)
        ctx.lineWidth = 2.5 / view.k
        ctx.strokeStyle = colors.selectRing
        ctx.stroke()
      }
    }
    ctx.restore()

    // Names are drawn in screen space so they stay a readable size at any zoom.
    ctx.globalAlpha = 1
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    for (const node of st.nodes) {
      if (!Number.isFinite(node.x)) continue
      const isSelected = node.id === sel
      const isNear = Boolean(near?.has(node.id))
      const isHover = node.id === st.hover
      const screenRadius = node.r * view.k
      const show = isSelected || isNear || isHover ||
        (!dimmed(node) && (st.labeled.has(node.id) || screenRadius >= LABEL_MIN_SCREEN_RADIUS))
      if (!show) continue
      const x = w / 2 + view.x + node.x * view.k
      const y = h / 2 + view.y + node.y * view.k + screenRadius + 3
      if (x < -200 || x > w + 200 || y < -40 || y > h + 40) continue
      ctx.font = `${isSelected ? 700 : 500} ${LABEL_SIZE}px ${colors.font}`
      ctx.strokeStyle = colors.halo
      ctx.lineWidth = 3
      ctx.strokeText(node.name, x, y)
      ctx.fillStyle = colors.text
      ctx.fillText(node.name, x, y)
    }
  }, [])

  const requestDraw = useCallback(() => {
    const st = stateRef.current
    if (st.drawFrame) return
    st.drawFrame = requestAnimationFrame(() => {
      st.drawFrame = 0
      draw()
    })
  }, [draw])

  const applyFit = useCallback((blend = 1) => {
    const st = stateRef.current
    const target = fitView(st.nodes, st.width, st.height)
    const { view } = st
    view.x += (target.x - view.x) * blend
    view.y += (target.y - view.y) * blend
    view.k += (target.k - view.k) * blend
  }, [])

  // Runs the layout in small slices per animation frame so a large library never
  // freezes the tab. With reduced motion the slices are drawn only once settled.
  const startLoop = useCallback(() => {
    const st = stateRef.current
    if (st.loopFrame || !st.sim) return
    const step = () => {
      st.loopFrame = 0
      const sim = st.sim
      if (!sim) return
      const reduced = st.reducedMotion
      const started = performance.now()
      const budget = reduced ? 40 : 12
      let ticks = 0
      while (sim.alpha() >= sim.alphaMin() && performance.now() - started < budget && (reduced || ticks < 3)) {
        sim.tick()
        ticks += 1
      }
      const done = sim.alpha() < sim.alphaMin()
      if (!reduced || done) {
        if (st.autoFit && !st.press && !st.pinch) applyFit(reduced || done ? 1 : 0.2)
        draw()
      }
      if (done) {
        setArranging(false)
        if (st.pendingCenter) {
          const name = st.pendingCenter
          st.pendingCenter = null
          centerOnRef.current?.(name)
        }
      } else st.loopFrame = requestAnimationFrame(step)
    }
    st.loopFrame = requestAnimationFrame(step)
  }, [applyFit, draw])

  const animateView = useCallback((target) => {
    const st = stateRef.current
    cancelAnimationFrame(st.viewFrame)
    st.viewFrame = 0
    if (st.reducedMotion) {
      Object.assign(st.view, target)
      requestDraw()
      return
    }
    const from = { ...st.view }
    const started = performance.now()
    const duration = 350
    const frame = () => {
      const t = Math.min(1, (performance.now() - started) / duration)
      const e = easeInOut(t)
      st.view.x = from.x + (target.x - from.x) * e
      st.view.y = from.y + (target.y - from.y) * e
      st.view.k = from.k + (target.k - from.k) * e
      draw()
      st.viewFrame = t < 1 ? requestAnimationFrame(frame) : 0
    }
    st.viewFrame = requestAnimationFrame(frame)
  }, [draw, requestDraw])

  useEffect(() => {
    const st = stateRef.current
    st.selected = selected
    st.favorites = favorites
    st.ageColors = ageColors
    st.reducedMotion = reducedMotion
    requestDraw()
  }, [selected, favorites, ageColors, reducedMotion, requestDraw])

  // Build or rebuild the layout when the graph changes.
  useEffect(() => {
    const st = stateRef.current
    if (graph.signature === st.signature) {
      // Same tags, counts and lines (a background refresh): keep the layout as it is.
      for (const next of graph.nodes) {
        const node = st.nodeById.get(next.id)
        if (node) node.lastSavedAt = next.lastSavedAt
      }
      // Resume a layout that an unmount cleanup interrupted before it settled.
      if (st.sim && st.sim.alpha() >= st.sim.alphaMin()) startLoop()
      requestDraw()
      return
    }
    // A drag holds the old node object; end it rather than steer a detached circle.
    if (st.press?.node) st.press = null
    const rebuilding = st.nodes.length > 0
    const previous = st.nodeById
    const neighbors = tagNeighbors(graph.links)
    const nodes = graph.nodes.map((source) => {
      const node = { ...source, r: nodeRadius(source.count) }
      const old = previous.get(source.id)
      if (old && Number.isFinite(old.x)) {
        node.x = old.x
        node.y = old.y
      }
      return node
    })
    const nodeById = new Map(nodes.map((node) => [node.id, node]))
    if (rebuilding) {
      // Within a visit, new tags start beside the tags they share bookmarks with, so the
      // circles already on screen don't jump.
      nodes.forEach((node, index) => {
        if (Number.isFinite(node.x)) return
        const placed = [...(neighbors.get(node.id)?.keys() || [])]
          .map((id) => nodeById.get(id))
          .filter((other) => other && Number.isFinite(other.x))
        if (!placed.length) return
        const cx = placed.reduce((sum, other) => sum + other.x, 0) / placed.length
        const cy = placed.reduce((sum, other) => sum + other.y, 0) / placed.length
        node.x = cx + Math.cos(index) * (node.r + 24)
        node.y = cy + Math.sin(index) * (node.r + 24)
      })
    }

    st.sim?.stop()
    cancelAnimationFrame(st.loopFrame)
    st.loopFrame = 0
    st.nodes = nodes
    st.nodeById = nodeById
    st.neighbors = neighbors
    st.labeled = alwaysLabeledTags(nodes)
    st.links = graph.links.map((link) => ({ ...link }))
    st.signature = graph.signature
    // d3-force places unpositioned nodes on a fixed spiral and seeds its own random
    // source, and the node order is fixed by buildTagGraph, so the same library always
    // settles into the same layout.
    st.sim = forceSimulation(nodes)
      .force('link', forceLink(st.links).id((node) => node.id).distance((link) => 36 + link.source.r + link.target.r))
      .force('charge', forceManyBody().strength((node) => -40 - node.r * 6).distanceMax(700))
      .force('collide', forceCollide((node) => node.r + 4).strength(0.8))
      // A gentle pull to the middle keeps lone tags and separate clusters on screen.
      .force('x', forceX(0).strength(0.05))
      .force('y', forceY(0).strength(0.05))
      .alpha(rebuilding ? 0.3 : 1)
      .stop()
    startLoop()
  }, [graph, requestDraw, startLoop])

  // Size the canvas to its box (and the screen's pixel ratio), and follow theme changes.
  useEffect(() => {
    const st = stateRef.current
    const stage = stageRef.current
    const canvas = canvasRef.current
    st.colors = readColors(canvas)
    const resize = () => {
      const rect = stage.getBoundingClientRect()
      st.width = Math.max(1, Math.round(rect.width))
      st.height = Math.max(1, Math.round(rect.height))
      st.dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(st.width * st.dpr)
      canvas.height = Math.round(st.height * st.dpr)
      if (st.autoFit) applyFit()
      draw()
    }
    resize()
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(stage)
    const themeObserver = new MutationObserver(() => {
      st.colors = readColors(canvas)
      requestDraw()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    // Labels drawn before the web font loads use the fallback face; redraw once it's in.
    document.fonts?.ready.then(() => requestDraw())
    return () => {
      resizeObserver.disconnect()
      themeObserver.disconnect()
      st.sim?.stop()
      cancelAnimationFrame(st.loopFrame)
      cancelAnimationFrame(st.drawFrame)
      cancelAnimationFrame(st.viewFrame)
      st.loopFrame = 0
      st.drawFrame = 0
      st.viewFrame = 0
    }
  }, [applyFit, draw, requestDraw])

  // Move the map to a tag picked outside the canvas (a tag chip in the panel, or
  // "Surprise me"). With reduced motion animateView jumps instead of panning.
  const centerOn = useCallback((name) => {
    const st = stateRef.current
    const node = st.nodeById.get(name)
    if (!node || !Number.isFinite(node.x)) return
    st.autoFit = false
    const k = Math.max(st.view.k, 1)
    animateView({ x: -node.x * k, y: -node.y * k, k })
  }, [animateView])
  useEffect(() => { centerOnRef.current = centerOn }, [centerOn])

  useEffect(() => {
    if (!centerRequest) return
    const st = stateRef.current
    // Still settling (behind "Arranging…" with reduced motion): the circle will move,
    // so center again once the layout is done.
    st.pendingCenter = st.sim && st.sim.alpha() >= st.sim.alphaMin() ? centerRequest.name : null
    centerOn(centerRequest.name)
  }, [centerRequest, centerOn])

  const pointerPosition = (event) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const hitTest = (point) => {
    const st = stateRef.current
    const world = toWorld(st, point)
    let best = null
    let bestGap = Infinity
    // Smaller circles are drawn last (on top), so check them first.
    for (let index = st.nodes.length - 1; index >= 0; index -= 1) {
      const node = st.nodes[index]
      if (!Number.isFinite(node.x)) continue
      const distance = Math.hypot(node.x - world.x, node.y - world.y)
      const reach = Math.max(node.r, MIN_HIT_RADIUS / st.view.k)
      if (distance <= reach && distance - node.r < bestGap) {
        best = node
        bestGap = distance - node.r
      }
    }
    return best
  }

  // Zoom by `factor`, keeping the map point under `point` where it is.
  const zoomAt = useCallback((point, factor) => {
    const st = stateRef.current
    const world = toWorld(st, point)
    const k = clampZoom(st.view.k * factor)
    st.view.k = k
    st.view.x = point.x - st.width / 2 - world.x * k
    st.view.y = point.y - st.height / 2 - world.y * k
    st.autoFit = false
    st.pendingCenter = null
    requestDraw()
  }, [requestDraw])

  // Wheel zoom needs a non-passive listener so the page doesn't scroll underneath.
  useEffect(() => {
    const canvas = canvasRef.current
    const onWheel = (event) => {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const scale = event.deltaMode === 1 ? 0.05 : 0.0015
      zoomAt({ x: event.clientX - rect.left, y: event.clientY - rect.top }, Math.exp(-event.deltaY * scale))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  const setHover = (node, point) => {
    const st = stateRef.current
    const id = node?.id ?? null
    if (st.hover !== id) {
      st.hover = id
      canvasRef.current.style.cursor = node ? 'pointer' : ''
      requestDraw()
    }
    setTooltip(node ? { name: node.name, count: node.count, lastSavedAt: node.lastSavedAt, x: point.x, y: point.y } : null)
  }

  const releaseDrag = (press) => {
    const st = stateRef.current
    if (!press?.node) return
    press.node.fx = null
    press.node.fy = null
    if (!st.reducedMotion) st.sim?.alphaTarget(0)
  }

  const handlePointerDown = (event) => {
    const st = stateRef.current
    if (event.pointerType === 'mouse' && event.button !== 0) return
    canvasRef.current.setPointerCapture(event.pointerId)
    const point = pointerPosition(event)
    st.pointers.set(event.pointerId, point)
    cancelAnimationFrame(st.viewFrame)
    st.viewFrame = 0
    st.pendingCenter = null

    if (st.pointers.size === 2) {
      // Second finger: switch to pinch zoom around the midpoint.
      releaseDrag(st.press)
      st.press = null
      const [a, b] = [...st.pointers.values()]
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      st.pinch = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), k: st.view.k, world: toWorld(st, mid) }
      setTooltip(null)
      return
    }
    if (st.pointers.size > 2) return

    const node = hitTest(point)
    st.press = { id: event.pointerId, start: point, view: { ...st.view }, node, moved: false }
  }

  const handlePointerMove = (event) => {
    const st = stateRef.current
    const point = pointerPosition(event)
    if (!st.pointers.has(event.pointerId)) {
      if (event.pointerType === 'mouse') setHover(hitTest(point), point)
      return
    }
    st.pointers.set(event.pointerId, point)

    if (st.pinch && st.pointers.size >= 2) {
      const [a, b] = [...st.pointers.values()]
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const k = clampZoom(st.pinch.k * Math.hypot(a.x - b.x, a.y - b.y) / st.pinch.distance)
      st.view.k = k
      st.view.x = mid.x - st.width / 2 - st.pinch.world.x * k
      st.view.y = mid.y - st.height / 2 - st.pinch.world.y * k
      st.autoFit = false
      requestDraw()
      return
    }

    const press = st.press
    if (!press || press.id !== event.pointerId) return
    const dx = point.x - press.start.x
    const dy = point.y - press.start.y
    if (!press.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
      press.moved = true
      st.autoFit = false
      setTooltip(null)
      // Only a real drag reheats the layout; a plain click must not shift the map.
      if (press.node && !st.reducedMotion && st.sim) {
        st.sim.alphaTarget(0.3)
        if (st.sim.alpha() < 0.3) st.sim.alpha(0.3)
        startLoop()
      }
    }
    if (!press.moved) return
    if (press.node) {
      const world = toWorld(st, point)
      press.node.fx = world.x
      press.node.fy = world.y
      // With reduced motion the layout doesn't run, so only the dragged circle moves.
      if (st.reducedMotion) {
        press.node.x = world.x
        press.node.y = world.y
      }
    } else {
      st.view.x = press.view.x + dx
      st.view.y = press.view.y + dy
    }
    requestDraw()
  }

  const endPointer = (event, cancelled) => {
    const st = stateRef.current
    st.pointers.delete(event.pointerId)
    if (st.pinch && st.pointers.size === 1) {
      // One finger left after a pinch: let it pan from where it is now.
      const [[id, point]] = [...st.pointers.entries()]
      st.press = { id, start: point, view: { ...st.view }, node: null, moved: true }
    }
    if (st.pointers.size < 2) st.pinch = null
    const press = st.press
    if (!press || press.id !== event.pointerId) return
    st.press = null
    releaseDrag(press)
    if (!cancelled && !press.moved && press.node) onSelect(press.node.id)
  }

  const zoomBy = (factor) => {
    const st = stateRef.current
    zoomAt({ x: st.width / 2, y: st.height / 2 }, factor)
  }

  const fitAll = () => {
    const st = stateRef.current
    st.autoFit = true
    st.pendingCenter = null
    animateView(fitView(st.nodes, st.width, st.height))
  }

  const tagWord = graph.nodes.length === 1 ? 'tag' : 'tags'
  const lineWord = graph.links.length === 1 ? 'connection' : 'connections'

  return (
    <div className="tag-map-stage" ref={stageRef}>
      <canvas
        ref={canvasRef}
        className="tag-map-canvas"
        role="img"
        aria-label={`Map of ${graph.nodes.length} ${tagWord} and ${graph.links.length} ${lineWord}. Circles are tags, sized by bookmark count and tinted by how long since anything was saved to them; lines join tags used on the same bookmarks.`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => endPointer(event, false)}
        onPointerCancel={(event) => endPointer(event, true)}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') setHover(null) }}
      />
      {tooltip && (
        <div className="tag-map-tooltip" aria-hidden="true" style={{ left: tooltip.x, top: tooltip.y }}>
          <strong>{tooltip.name}</strong> · {tooltip.count} bookmark{tooltip.count === 1 ? '' : 's'}
          {Number.isFinite(tooltip.lastSavedAt) && <> · last {formatSavedAgo(new Date(tooltip.lastSavedAt).toISOString())}</>}
        </div>
      )}
      {arranging && <p className="tag-map-status" role="status">Arranging {graph.nodes.length} {tagWord}…</p>}
      <div className="tag-map-controls">
        <button type="button" className="tag-map-control" onClick={() => zoomBy(ZOOM_STEP)} aria-label="Zoom in" title="Zoom in">
          <ZoomIn size={18} aria-hidden="true" />
        </button>
        <button type="button" className="tag-map-control" onClick={() => zoomBy(1 / ZOOM_STEP)} aria-label="Zoom out" title="Zoom out">
          <ZoomOut size={18} aria-hidden="true" />
        </button>
        <button type="button" className="tag-map-control" onClick={fitAll} aria-label="Fit the whole map" title="Fit the whole map">
          <Maximize2 size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
