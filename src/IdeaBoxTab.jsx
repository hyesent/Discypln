import { useEffect, useMemo, useRef, useState } from 'react'
import { jsPDF } from 'jspdf'
import { Chart as ReactChart } from 'react-chartjs-2'
import 'chart.js/auto'
import { saveFile, getFile, deleteFilesByEntry } from './lib'
import { getUserErrorMessage } from './errorMessages'
import NotesTab from './NotesTab'
import './IdeaBox.css'

const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
const readLocal = (key, fallback = []) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback } catch { return fallback } }
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const dateAtNoon = value => new Date(`${value}T12:00:00`)
const addDays = (value, amount) => { const date = dateAtNoon(value); date.setDate(date.getDate() + amount); return localDate(date) }
const dayDiff = (start, end) => Math.round((dateAtNoon(end) - dateAtNoon(start)) / 86400000)
const niceDate = value => dateAtNoon(value).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const seedBox = (title, description) => ({ id: makeId(), title, description, pages: [{ id: makeId(), name: 'Overview', nodes: [], links: [] }], createdAt: new Date().toISOString() })
const palette = ['#f7e7ad', '#dcebdc', '#e3e7ff', '#f5dce8', '#dce7eb']

function ModalFrame({ title, description, onClose, onSubmit, submitLabel = 'Save', children, wide = false }) {
  return <div className="ib-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className={`ib-modal ${wide ? 'ib-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <header className="ib-modal-head"><div><span className="ib-eyebrow">IDEA BOX WORKSPACE</span><h2>{title}</h2>{description && <p>{description}</p>}</div><button type="button" className="ib-icon-button" aria-label="Close" onClick={onClose}>×</button></header>
      <form onSubmit={event => { event.preventDefault(); onSubmit() }} className="ib-modal-form">
        <div className="ib-modal-fields">{children}</div>
        <footer className="ib-modal-foot"><button type="button" className="ib-button ib-button-quiet" onClick={onClose}>Cancel</button><button type="submit" className="ib-button ib-button-primary">{submitLabel}</button></footer>
      </form>
    </section>
  </div>
}

function Field({ label, children, hint }) {
  return <label className="ib-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

function DepthNav({ items = [] }) {
  return <nav className="ib-depth-nav" aria-label="Navigation path">
    {items.map((item, index) => {
      const hops = items.length - index - 1
      return <button key={`${item.label}-${index}`} type="button" className={`ib-depth-pill ${item.current ? 'is-current' : ''}`} disabled={!item.onClick || item.current} onClick={item.onClick} aria-current={item.current ? 'page' : undefined}>
        {hops > 0 && <span className="ib-depth-arrows" aria-hidden="true">{'<'.repeat(hops)}</span>}
        <span>{item.label}</span>
      </button>
    })}
  </nav>
}

function parseFlowchart(source) {
  const lines = (source || '').split('\n').map(line => line.trim()).filter(line => line && !/^(flowchart|graph)\s+/i.test(line) && !line.startsWith('%%'))
  const nodes = new Map()
  const edges = []
  const parseNode = token => {
    const match = token.trim().match(/^([A-Za-z0-9_-]+)\s*(?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\}|\[\[([^\]]*)\]\])?$/)
    if (!match) return null
    const id = match[1]
    const label = match[2] ?? match[3] ?? match[4] ?? match[5] ?? id
    nodes.set(id, { id, label })
    return id
  }
  lines.forEach(line => {
    const segments = line.split(/\s*(?:-->|---|-.->|==>|--\|[^|]*\|>)\s*/).filter(Boolean)
    const ids = segments.map(parseNode).filter(Boolean)
    for (let index = 0; index < ids.length - 1; index += 1) edges.push({ from: ids[index], to: ids[index + 1] })
  })
  if (!nodes.size) return { nodes: [], edges: [], direction: 'TD' }
  const directionMatch = (source || '').match(/^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)/im)
  const direction = directionMatch?.[1] || 'TD'
  // Layer the graph with a bounded topological pass. Cycles remain visible
  // without causing the previous repeated-relaxation layout to grow forever.
  const adjacency = new Map([...nodes.keys()].map(id => [id, []]))
  const indegree = new Map([...nodes.keys()].map(id => [id, 0]))
  edges.forEach(edge => {
    adjacency.get(edge.from)?.push(edge.to)
    indegree.set(edge.to, (indegree.get(edge.to) || 0) + 1)
  })
  const levels = new Map([...nodes.keys()].map(id => [id, 0]))
  const queue = [...nodes.keys()].filter(id => indegree.get(id) === 0)
  const visited = new Set()
  while (queue.length) {
    const id = queue.shift()
    if (visited.has(id)) continue
    visited.add(id)
    ;(adjacency.get(id) || []).forEach(next => {
      levels.set(next, Math.max(levels.get(next) || 0, (levels.get(id) || 0) + 1))
      indegree.set(next, (indegree.get(next) || 0) - 1)
      if (indegree.get(next) === 0) queue.push(next)
    })
  }
  // Nodes inside a cycle stay on the nearest finite layer rather than expanding endlessly.
  const grouped = [...nodes.values()].map(node => ({ ...node, level: levels.get(node.id) || 0 }))
  const maxLevel = Math.max(...grouped.map(node => node.level))
  const groups = Array.from({ length: maxLevel + 1 }, (_, level) => grouped.filter(node => node.level === level))
  return { nodes: grouped, edges, direction, groups }
}

function MermaidPreview({ source }) {
  const diagram = useMemo(() => parseFlowchart(source), [source])
  if (!diagram.nodes.length) return <div className="ib-diagram-error">Write a Mermaid-style flowchart, for example: flowchart TD · A[Idea] --&gt; B[Research]</div>
  const horizontal = diagram.direction === 'LR' || diagram.direction === 'RL'
  const nodeW = 156, nodeH = 48, gapX = 48, gapY = 34
  const major = Math.max(...diagram.groups.map(group => group.length), 1)
  const width = horizontal ? (diagram.groups.length * (nodeW + gapX) + 30) : (major * (nodeW + gapX) + 30)
  const height = horizontal ? (major * (nodeH + gapY) + 30) : (diagram.groups.length * (nodeH + gapY) + 30)
  const positions = {}
  diagram.groups.forEach((group, level) => group.forEach((node, index) => {
    const centeredX = horizontal ? 15 + level * (nodeW + gapX) : 15 + (index + (major - group.length) / 2) * (nodeW + gapX)
    const centeredY = horizontal ? 15 + (index + (major - group.length) / 2) * (nodeH + gapY) : 15 + level * (nodeH + gapY)
    positions[node.id] = { x: centeredX, y: centeredY }
  }))
  return <div className="ib-mermaid-preview"><svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Rendered flowchart" className="ib-flowchart-svg">
    <defs><marker id="ib-flow-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0 0 L0 6 L7 3 z" fill="#6c8298" /></marker></defs>
    {diagram.edges.map((edge, index) => { const from = positions[edge.from], to = positions[edge.to]; if (!from || !to) return null; const x1 = from.x + nodeW / 2, y1 = from.y + nodeH / 2, x2 = to.x + nodeW / 2, y2 = to.y + nodeH / 2; return <path key={`${edge.from}-${edge.to}-${index}`} d={`M ${x1} ${y1} L ${x2} ${y2}`} markerEnd="url(#ib-flow-arrow)" /> })}
    {diagram.nodes.map(node => { const point = positions[node.id]; return <g key={node.id}><rect x={point.x} y={point.y} width={nodeW} height={nodeH} rx="10" /><text x={point.x + nodeW / 2} y={point.y + nodeH / 2 + 4} textAnchor="middle">{node.label.slice(0, 24)}</text></g> })}
  </svg></div>
}
function CanvasImageNode({ node }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let url = ''
    let active = true
    if (node.imageFileId) getFile(node.imageFileId).then(record => { if (active && record?.data) { url = URL.createObjectURL(record.data); setSrc(url) } })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [node.imageFileId])
  return <><span className="idea-node-type">IMAGE REFERENCE</span><div className="ib-image-round">{src ? <img src={src} alt={node.title || 'Idea reference'} /> : <span>◉</span>}</div><strong>{node.title}</strong>{node.body && <p>{node.body}</p>}</>
}

function ChartNode({ node }) {
  const labels = (node.chartLabels || 'Research,Design,Build,Review').split(',').map(value => value.trim()).filter(Boolean)
  const values = (node.chartValues || '4,7,5,8').split(',').map(value => Number(value.trim())).filter(Number.isFinite)
  const chartKind = node.chartKind || 'bar'
  const chartType = chartKind === 'area' ? 'line' : chartKind
  const circular = ['pie', 'doughnut', 'polarArea'].includes(chartKind)
  const data = { labels: labels.slice(0, values.length), datasets: [{ label: node.title || 'Series', data: values, borderWidth: 2, borderRadius: ['bar'].includes(chartKind) ? 7 : 0, tension: 0.35, fill: chartKind === 'area', backgroundColor: circular ? ['#6d9fbd', '#91b8a2', '#d9b879', '#b59acb', '#d58f9b', '#8fa8d5'] : 'rgba(91,153,190,.22)', borderColor: '#5b99be', pointBackgroundColor: '#5b99be' }] }
  const options = { responsive: true, maintainAspectRatio: true, plugins: { legend: { display: circular || chartKind === 'radar' } }, scales: circular ? {} : chartKind === 'radar' ? { r: { beginAtZero: true, ticks: { backdropColor: 'transparent', font: { size: 8 } } } } : { x: { ticks: { font: { size: 9 } } }, y: { beginAtZero: true, ticks: { font: { size: 9 } } } } }
  return <div className="ib-chart-node"><span className="ib-node-kicker">{chartKind.toUpperCase()} CHART</span><strong>{node.title}</strong><div className="ib-chart-wrap"><ReactChart type={chartType} data={data} options={options} /></div></div>
}

function CanvasWorkspace({ user, supabase, showToast, onBack, onNavigateDashboard, onNavigateIdeaBox, onCreateJourney, onOpenJourney, onBoxChange, onAddToTrash, initialElement, onElementPlaced, initialBoxId, initialBoxTitle }) {
  const storageKey = `discypln-idea-boxes-${user?.id || 'local'}`
  const normalizeBox = box => ({ ...box, id: String(box.id), pages: Array.isArray(box.pages) && box.pages.length ? box.pages.map(page => ({ ...page, nodes: Array.isArray(page.nodes) ? page.nodes : [], links: Array.isArray(page.links) ? page.links : [] })) : [{ id: makeId(), name: 'Overview', nodes: [], links: [] }] })
  const [boxes, setBoxes] = useState(() => { const saved = readLocal(storageKey); return Array.isArray(saved) ? saved.map(normalizeBox) : [] })
  const [boxesCloudReady, setBoxesCloudReady] = useState(() => !supabase || !user?.id)
  const [activeId, setActiveId] = useState(null)
  const [pageId, setPageId] = useState(null)
  const [connectMode, setConnectMode] = useState(false)
  const [connectionStart, setConnectionStart] = useState(null)
  const [selected, setSelected] = useState(null)
  const [drag, setDrag] = useState(null)
  const [modal, setModal] = useState(null)
  const [form, setForm] = useState({})
  const [notesOpen, setNotesOpen] = useState(false)
  const [targetNoteId, setTargetNoteId] = useState(null)
  const legacyNotesKey = `discypln-idea-hub-${user?.id || 'local'}-notes`
  const [legacyNotes] = useState(() => { const saved = readLocal(legacyNotesKey); return Array.isArray(saved) ? saved : [] })
  const [legacyMigrated, setLegacyMigrated] = useState(() => localStorage.getItem(`${legacyNotesKey}-migrated`) === 'true')
  const [importingLegacy, setImportingLegacy] = useState(false)
  const canvasRef = useRef(null)
  const placedElementRef = useRef(null)
  const importDataRef = useRef(null)
  const activeBox = boxes.find(box => box.id === activeId)
  const activePage = activeBox?.pages.find(page => page.id === pageId) || activeBox?.pages[0]
  const selectedNode = activePage?.nodes.find(node => node.id === selected) || null
  const patchForm = (name, value) => setForm(prev => ({ ...prev, [name]: value }))

  useEffect(() => {
    if (!supabase || !user?.id) { setBoxesCloudReady(true); return undefined }
    let cancelled = false
    const localBoxes = readLocal(storageKey, []).map(normalizeBox)
    const loadBoxes = async () => {
      const { data, error } = await supabase.from('idea_boxes').select('id,user_id,title,description,pages,created_at,updated_at').eq('user_id', user.id).order('updated_at', { ascending: false })
      if (cancelled) return
      if (error) {
        showToast?.(`Could not load your Idea Boxes. ${getUserErrorMessage(error, 'load')}`, 'error')
        setBoxesCloudReady(true)
        return
      }
      if (data?.length) {
        const loaded = data.map(row => normalizeBox({ id: row.id, title: row.title, description: row.description || '', pages: row.pages, createdAt: row.created_at, updatedAt: row.updated_at }))
        setBoxes(loaded)
        loaded.forEach(box => onBoxChange?.({ id: box.id, title: box.title }))
      } else {
        setBoxes(localBoxes)
        if (localBoxes.length) {
          const rows = localBoxes.map(box => ({ id: box.id, user_id: user.id, title: box.title, description: box.description || '', pages: box.pages, created_at: box.createdAt || new Date().toISOString(), updated_at: new Date().toISOString() }))
          const { error: migrateError } = await supabase.from('idea_boxes').upsert(rows, { onConflict: 'id' })
          if (cancelled) return
          if (migrateError) showToast?.(`Your existing Idea Boxes remain on this device, but could not be copied to your account: ${getUserErrorMessage(migrateError, 'save')}`, 'error')
          else showToast?.('Your existing Idea Boxes were added to your account.', 'success')
        }
      }
      if (!cancelled) setBoxesCloudReady(true)
    }
    loadBoxes()
    return () => { cancelled = true }
  }, [storageKey, user?.id, supabase])

  useEffect(() => {
    const handleRestore = event => {
      const { type, item } = event.detail || {}
      if (type === 'ideaBoxes' && item) setBoxes(prev => [...prev.filter(box => String(box.id) !== String(item.id)), item])
      if (type === 'canvasNodes' && item) setBoxes(prev => prev.map(box => box.id !== item.boxId ? box : ({ ...box, pages: box.pages.map(page => page.id !== item.pageId ? page : ({ ...page, nodes: [...page.nodes.filter(node => node.id !== item.node.id), item.node] })) })))
    }
    window.addEventListener('discypln:item-restored', handleRestore)
    return () => window.removeEventListener('discypln:item-restored', handleRestore)
  }, [])

  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(boxes))
    if (!boxesCloudReady || !supabase || !user?.id || !boxes.length) return undefined
    const rows = boxes.map(box => ({ id: String(box.id), user_id: user.id, title: box.title, description: box.description || '', pages: box.pages, created_at: box.createdAt || new Date().toISOString(), updated_at: new Date().toISOString() }))
    const timer = window.setTimeout(async () => {
      const { error } = await supabase.from('idea_boxes').upsert(rows, { onConflict: 'id' })
      if (error) showToast?.(`Your Idea Box changes could not be saved. ${getUserErrorMessage(error, 'save')}`, 'error')
    }, 550)
    return () => window.clearTimeout(timer)
  }, [boxes, storageKey, boxesCloudReady, supabase, user?.id])
  useEffect(() => { if (activeBox && !pageId) setPageId(activeBox.pages[0]?.id || null) }, [activeBox, pageId])
  useEffect(() => { if (!activeId && (initialBoxId || initialBoxTitle)) { const match = boxes.find(box => initialBoxId ? box.id === initialBoxId : box.title === initialBoxTitle); if (match) { setActiveId(match.id); setPageId(match.pages[0]?.id || null) } } }, [initialBoxId, initialBoxTitle, boxes, activeId])
  useEffect(() => {
    if (!activeBox || !supabase || !user?.id) return
    const hasLinkedNotes = activeBox.pages.some(page => (page.nodes || []).some(node => node.noteId))
    if (!hasLinkedNotes) return
    let cancelled = false
    supabase.from('notes').select('id,title,content').eq('user_id', user.id).eq('category', activeBox.title).then(({ data, error }) => {
      if (cancelled || error || !data?.length) return
      const noteMap = new Map(data.map(note => [String(note.id), note]))
      setBoxes(prev => prev.map(box => box.id !== activeBox.id ? box : ({ ...box, pages: box.pages.map(page => ({ ...page, nodes: page.nodes.map(node => { const note = node.noteId ? noteMap.get(String(node.noteId)) : null; return note ? { ...node, title: note.title, body: note.content || '' } : node }) })) })))
    })
    return () => { cancelled = true }
  }, [activeBox?.id, activeBox?.title, supabase, user?.id])
  const updateActiveBox = updater => setBoxes(prev => prev.map(box => box.id === activeId ? updater(box) : box))
  const updatePage = updater => updateActiveBox(box => ({ ...box, pages: box.pages.map(page => page.id === activePage?.id ? updater(page) : page) }))

  useEffect(() => {
    if (!initialElement || !activePage || placedElementRef.current === initialElement.id) return
    const node = { id: makeId(), type: 'card', title: initialElement.title || 'Captured reference', body: [initialElement.note, ...(initialElement.files || []).map(file => `Attachment: ${file.name}`)].filter(Boolean).join('\n\n'), x: 34, y: 30, color: '#dce7eb' }
    updatePage(page => ({ ...page, nodes: [...page.nodes, node] })); setSelected(node.id); placedElementRef.current = initialElement.id; onElementPlaced?.()
  }, [initialElement?.id, activePage?.id])

  const importLegacyNotes = async () => {
    if (!supabase || !user || !legacyNotes.length || importingLegacy) return
    setImportingLegacy(true)
    const rows = legacyNotes.map(note => ({ title: note.title || 'Untitled note', content: note.body || '', font_family: 'Inter', title_font: 'Inter', font_size: 16, category: activeBox.title, user_id: user.id, date: localDate(), metadata: { file_ids: [], audio_file_ids: [], code_blocks: [], favorite: false, archived: false } }))
    const { error } = await supabase.from('notes').insert(rows)
    setImportingLegacy(false)
    if (error) { showToast?.(`Earlier notes could not be imported. ${getUserErrorMessage(error, 'save')}`, 'error'); return }
    localStorage.setItem(`${legacyNotesKey}-migrated`, 'true'); setLegacyMigrated(true); showToast?.(`${rows.length} earlier note${rows.length === 1 ? '' : 's'} imported into ${activeBox.title}.`, 'success')
  }

  const placeNoteOnCanvas = note => {
    const existing = activeBox?.pages.some(page => page.nodes.some(node => String(node.noteId) === String(note.id)))
    if (existing) { setNotesOpen(false); showToast?.('This note is already linked to the canvas.', 'info'); return }
    const node = { id: makeId(), type: 'paper', title: note.title || 'Untitled note', body: note.content || '', noteId: note.id, x: 30 + Math.random() * 25, y: 24 + Math.random() * 30, color: '#fffef9' }
    updatePage(page => ({ ...page, nodes: [...page.nodes, node] })); setSelected(node.id); setNotesOpen(false); showToast?.('Note linked to the canvas', 'success')
  }
  const syncLinkedNote = note => updateActiveBox(box => ({ ...box, pages: box.pages.map(page => ({ ...page, nodes: page.nodes.map(node => String(node.noteId) === String(note.id) ? { ...node, title: note.title, body: note.content || '' } : node) })) }))
  const openLinkedNote = noteId => { setTargetNoteId(noteId); setNotesOpen(true) }

  const startBoxModal = (box = null) => { setForm(box ? { title: box.title, description: box.description || '' } : { title: '', description: '' }); setModal({ type: 'box', editingId: box?.id || null }) }
  const startPageModal = (page = null) => { setForm({ name: page?.name || '' }); setModal({ type: 'page', editingId: page?.id || null }) }
  const startNodeModal = type => { setForm({ title: '', body: '', type, color: palette[Math.floor(Math.random() * palette.length)], chartKind: 'bar', chartLabels: 'Research,Design,Build,Review', chartValues: '4,7,5,8', mermaid: 'flowchart TD\n  A[Main idea] --> B[Research]\n  A --> C[Development]\n  B --> D[Findings]\n  C --> E[First version]' }); setModal({ type: 'node' }) }
  const editNode = node => { setForm({ ...node, mermaid: node.mermaid || node.body || '' }); setModal({ type: 'node', editingId: node.id }) }
  const submitModal = async () => {
    if (modal.type === 'box') {
      const nextTitle = form.title?.trim()
      if (!nextTitle) return
      const duplicate = boxes.some(box => box.id !== modal.editingId && box.title.trim().toLocaleLowerCase() === nextTitle.toLocaleLowerCase())
      if (duplicate) { showToast?.('An Idea Box with that name already exists. Choose a distinct name so its notes remain correctly grouped.', 'error'); return }
      if (modal.editingId) {
        const previousBox = boxes.find(box => box.id === modal.editingId)
        if (previousBox && previousBox.title !== nextTitle && supabase && user?.id) {
          const { error } = await supabase.from('notes').update({ category: nextTitle }).eq('user_id', user.id).eq('category', previousBox.title)
          if (error) { showToast?.(`The Idea Box could not be renamed because its notes could not be reassigned. ${getUserErrorMessage(error, 'save')}`, 'error'); return }
        }
        setBoxes(prev => prev.map(box => box.id === modal.editingId ? { ...box, title: nextTitle, description: form.description?.trim() || '' } : box))
        onBoxChange?.({ id: modal.editingId, title: nextTitle, description: form.description?.trim() || '' })
      } else { const box = seedBox(nextTitle, form.description?.trim() || ''); setBoxes(prev => [box, ...prev]); onBoxChange?.(box); setActiveId(box.id); setPageId(box.pages[0].id); setNotesOpen(false) }
    }
    if (modal.type === 'page') {
      if (!form.name?.trim()) return
      if (modal.editingId) updateActiveBox(box => ({ ...box, pages: box.pages.map(page => page.id === modal.editingId ? { ...page, name: form.name.trim() } : page) }))
      else { const page = { id: makeId(), name: form.name.trim(), nodes: [], links: [] }; updateActiveBox(box => ({ ...box, pages: [...box.pages, page] })); setPageId(page.id) }
    }
    if (modal.type === 'node') {
      if (!form.title?.trim()) return
      const body = form.type === 'diagram' ? (form.mermaid || '') : (form.body || '')
      const nodeId = modal.editingId || makeId()
      let imageFileId = form.imageFileId || ''
      let imageFileName = form.imageFileName || ''
      let imageFileType = form.imageFileType || ''
      let imageFileSize = Number(form.imageFileSize || 0)
      if (form.type === 'image' && form.imageFile) {
        imageFileId = await saveFile(form.imageFile, nodeId, 'idea-image')
        imageFileName = form.imageFile.name
        imageFileType = form.imageFile.type
        imageFileSize = form.imageFile.size
      }
      const node = { ...form, id: nodeId, imageFileId, imageFileName, imageFileType, imageFileSize, title: form.title.trim(), body, x: modal.editingId ? form.x : 8 + Math.random() * 43, y: modal.editingId ? form.y : 8 + Math.random() * 40 }
      delete node.imageFile
      if (modal.editingId) updatePage(page => ({ ...page, nodes: page.nodes.map(item => item.id === modal.editingId ? node : item) }))
      else updatePage(page => ({ ...page, nodes: [...page.nodes, node] }))
      setSelected(node.id)
    }
    if (modal.type === 'connection') {
      const link = { id: makeId(), from: modal.from, to: modal.to, label: form.label?.trim() || 'Related', kind: form.kind || 'related' }
      updatePage(page => ({ ...page, links: [...(page.links || []), link] }))
    }
    setModal(null)
  }

  const onNodePointerDown = (event, node) => {
    if (event.target.closest?.('button')) return
    if (connectMode) {
      event.stopPropagation()
      if (!connectionStart) setConnectionStart(node.id)
      else if (connectionStart !== node.id) { setForm({ label: '', kind: 'related' }); setModal({ type: 'connection', from: connectionStart, to: node.id }); setConnectionStart(null); setConnectMode(false) }
      return
    }
    event.stopPropagation(); setSelected(node.id)
    const rect = canvasRef.current.getBoundingClientRect()
    setDrag({ mode: 'move', id: node.id, offsetX: event.clientX - rect.left - rect.width * node.x / 100, offsetY: event.clientY - rect.top - rect.height * node.y / 100 })
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onNodeResizePointerDown = (event, node) => {
    event.preventDefault(); event.stopPropagation(); setSelected(node.id)
    const rect = event.currentTarget.parentElement.getBoundingClientRect()
    setDrag({ mode: 'resize', id: node.id, startX: event.clientX, startY: event.clientY, startWidth: rect.width, startHeight: rect.height })
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onCanvasPointerMove = event => {
    if (!drag || !canvasRef.current) return
    if (drag.mode === 'resize') {
      const width = Math.max(150, Math.min(520, drag.startWidth + event.clientX - drag.startX))
      const height = Math.max(90, Math.min(520, drag.startHeight + event.clientY - drag.startY))
      updatePage(page => ({ ...page, nodes: page.nodes.map(node => node.id === drag.id ? { ...node, width, height } : node) }))
      return
    }
    const rect = canvasRef.current.getBoundingClientRect()
    const x = Math.max(0, Math.min(96, ((event.clientX - rect.left - drag.offsetX) / rect.width) * 100))
    const y = Math.max(0, Math.min(94, ((event.clientY - rect.top - drag.offsetY) / rect.height) * 100))
    updatePage(page => ({ ...page, nodes: page.nodes.map(node => node.id === drag.id ? { ...node, x, y } : node) }))
  }

  const exportIdeaBoxData = () => {
    if (!activeBox) return
    const payload = {
      app: 'Discypln',
      format: 'idea-box',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      ideaBox: {
        ...activeBox,
        pages: activeBox.pages.map(page => ({
          ...page,
          nodes: (page.nodes || []).map(node => {
            const { imageFile, file, blob, ...metadata } = node
            return metadata
          }),
          links: page.links || [],
        })),
      },
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${activeBox.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'idea-box'}.json`
    anchor.click()
    URL.revokeObjectURL(url)
    showToast?.('Idea Box data exported. Referenced image and file binaries are not included.', 'success')
  }

  const importIdeaBoxData = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text())
      const source = parsed?.ideaBox || parsed
      if (!source || typeof source !== 'object' || !source.title || !Array.isArray(source.pages)) throw new Error('This file is not a valid Idea Box data export.')
      const imported = normalizeBox({
        ...source,
        id: makeId(),
        title: String(source.title).trim(),
        description: source.description || '',
        pages: source.pages.map(page => ({
          ...page,
          id: page.id || makeId(),
          nodes: Array.isArray(page.nodes) ? page.nodes.map(node => ({ ...node })) : [],
          links: Array.isArray(page.links) ? page.links.map(link => ({ ...link })) : [],
        })),
        createdAt: new Date().toISOString(),
      })
      if (!imported.title) throw new Error('The imported Idea Box needs a title.')
      setBoxes(prev => [imported, ...prev])
      setActiveId(imported.id)
      setPageId(imported.pages[0]?.id || null)
      setSelected(null)
      onBoxChange?.({ id: imported.id, title: imported.title })
      showToast?.('Idea Box data imported. Image references work where their original files are still available in local storage.', 'success')
    } catch (error) {
      showToast?.(getUserErrorMessage(error, 'upload'), 'error')
    }
  }

  const exportPdf = () => {
    if (!activeBox) return
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
    activeBox.pages.forEach((page, index) => {
      if (index) pdf.addPage()
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(22); pdf.text(activeBox.title, 42, 44)
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.text(`${page.name}  •  ${activeBox.description || 'Idea workspace'}`, 42, 64)
      const byId = Object.fromEntries(page.nodes.map(node => [node.id, node]))
      ;(page.links || []).forEach(link => { const a = byId[link.from], b = byId[link.to]; if (a && b) { pdf.setDrawColor(100); pdf.line(42 + a.x * 5.4, 100 + a.y * 3.2, 42 + b.x * 5.4, 100 + b.y * 3.2); if (link.label) pdf.text(link.label, (84 + (a.x + b.x) * 2.7), (200 + (a.y + b.y) * 1.6)) } })
      page.nodes.forEach(node => {
        const x = 42 + node.x * 5.4, y = 100 + node.y * 3.2
        pdf.setFillColor(246, 243, 230)
        if (node.type === 'bubble') pdf.circle(x + 58, y + 28, 34, 'F')
        else pdf.roundedRect(x, y, node.type === 'chart' || node.type === 'diagram' ? 170 : 145, 82, 7, 7, 'F')
        pdf.setTextColor(30); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.text(node.title.slice(0, 34), x + 8, y + 19)
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.text(pdf.splitTextToSize(node.body || node.mermaid || '', 130).slice(0, 4), x + 8, y + 35)
      })
    })
    pdf.save(`${activeBox.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-idea-box.pdf`)
  }

  if (!activeBox) return <section className="idea-home ib-home">
    <DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', onClick: onNavigateIdeaBox }, { label: 'All Ideas', current: true }]} />
    <div className="idea-heading"><div><span className="idea-kicker">THINK · CONNECT · DEVELOP</span><h1>Idea Box</h1><p>A visual workspace for thoughts that deserve room to grow.</p></div><button className="idea-primary" onClick={startBoxModal}>＋ New idea box</button></div>
    {boxes.length ? <div className="idea-box-grid">{boxes.map(box => <button className="idea-box-card" key={box.id} onClick={() => { setActiveId(box.id); setPageId(box.pages[0]?.id); setNotesOpen(false) }}><span className="idea-card-art">✳</span><strong>{box.title}</strong><small>{box.description || 'No description yet'}</small><em>{box.pages.length} page{box.pages.length === 1 ? '' : 's'}</em></button>)}</div> : <div className="idea-empty"><div className="idea-empty-art"><span>✳</span><i/><b/><u/></div><h2>Give an idea some space.</h2><p>Create a workspace, collect thoughts, draw connections and shape the concept as it evolves.</p><button className="idea-primary" onClick={startBoxModal}>Create your first Idea Box</button></div>}
    {modal?.type === 'box' && <ModalFrame title={modal.editingId ? 'Edit Idea Box' : 'Create an Idea Box'} description="Give this workspace a name. Its name will also organize the notes created inside it." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel={modal.editingId ? 'Save changes' : 'Create Idea Box'}><Field label="Idea Box name"><input autoFocus required value={form.title || ''} onChange={event => patchForm('title', event.target.value)} placeholder="e.g. Build a new product" /></Field><Field label="Description" hint="A short explanation of what you want to develop."><textarea rows="3" value={form.description || ''} onChange={event => patchForm('description', event.target.value)} placeholder="What is this workspace about?" /></Field></ModalFrame>}
  </section>

  if (notesOpen) return <section className="ib-notes-view"><DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', onClick: onBack }, { label: 'All Ideas', onClick: () => { setNotesOpen(false); setActiveId(null) } }, { label: activeBox.title, onClick: () => setNotesOpen(false) }, { label: 'Notes', current: true }]} /><div className="ib-notes-bar"><div><strong>{activeBox.title}</strong><span>Notes automatically belong to this Idea Box</span></div></div>{legacyNotes.length > 0 && !legacyMigrated && <div className="ib-legacy-import"><div><strong>Earlier Idea Box notes found</strong><p>{legacyNotes.length} note{legacyNotes.length === 1 ? '' : 's'} from the previous editor can be moved into the full Notes system and assigned to this Idea Box.</p></div><button className="ib-button ib-button-primary" disabled={importingLegacy || !supabase} onClick={importLegacyNotes}>{importingLegacy ? 'Importing…' : 'Import earlier notes'}</button></div>}<NotesTab user={user} supabase={supabase} showToast={showToast} onNavigateDashboard={onNavigateDashboard} scopeCategory={activeBox.title} embedded initialNoteId={targetNoteId} onInitialNoteOpened={() => setTargetNoteId(null)} onPlaceNote={placeNoteOnCanvas} onNoteSaved={syncLinkedNote} /></section>

  return <section className="idea-workspace ib-workspace">
    <DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', onClick: onBack }, { label: 'All Ideas', onClick: () => { setActiveId(null); setSelected(null) } }, { label: activeBox.title, current: true }]} />
    <header className="idea-workspace-head"><div><h1>{activeBox.title}</h1><p>{activeBox.description || 'Your idea, in progress.'}</p></div><div className="idea-head-actions"><button onClick={() => startBoxModal(activeBox)}>Edit details</button><button onClick={async () => { if (!confirm(`Move “${activeBox.title}” to Trash? Its pages and canvas items will be preserved.`)) return; onAddToTrash?.('ideaBoxes', activeBox); setBoxes(prev => prev.filter(box => box.id !== activeBox.id)); setActiveId(null); setSelected(null); onBack?.(); if (supabase && user?.id) await supabase.from('idea_boxes').delete().eq('id', activeBox.id).eq('user_id', user.id) }}>Move to Trash</button><button onClick={() => setNotesOpen(true)}>Notes ↗</button><button onClick={() => onCreateJourney?.(activeBox)}>Journey ↗</button><button onClick={exportIdeaBoxData}>Export data</button><button onClick={() => importDataRef.current?.click()}>Import data</button><input ref={importDataRef} type="file" accept="application/json,.json" hidden onChange={importIdeaBoxData} /><button onClick={exportPdf}>Export PDF</button><button className="idea-primary" onClick={startPageModal}>＋ Page</button></div></header>
    <div className="idea-toolbar idea-pagebar"><div className="idea-pages">{activeBox.pages.map(page => <span className="ib-page-tab" key={page.id}><button className={activePage?.id === page.id ? 'active' : ''} onClick={() => { setPageId(page.id); setSelected(null) }}>{page.name}</button><button className="ib-page-rename" title={`Rename ${page.name}`} onClick={() => startPageModal(page)}>✎</button></span>)}</div></div>
    <div className="ib-tool-hint">{connectMode ? (connectionStart ? 'Choose the second element to create a labelled relationship.' : 'Select the first element to connect.') : 'Select a tool, then add it to the canvas. Drag elements to arrange them; double-click to edit.'}</div>
    <div className="ib-workspace-layout">
      <aside className="idea-tool-rail" aria-label="Canvas tools">
        <span className="idea-rail-label">CREATE</span>
        <button onClick={() => startNodeModal('paper')}><b>▤</b><span>Paper</span></button>
        <button onClick={() => startNodeModal('bubble')}><b>◉</b><span>Idea</span></button>
        <button onClick={() => startNodeModal('card')}><b>▱</b><span>Card</span></button>
        <button onClick={() => startNodeModal('image')}><b>▧</b><span>Image</span></button>
        <button onClick={() => startNodeModal('diagram')}><b>⌘</b><span>Flowchart</span></button>
        <button onClick={() => startNodeModal('ascii')}><b>‹/›</b><span>ASCII</span></button>
        <button onClick={() => startNodeModal('chart')}><b>▥</b><span>Chart</span></button>
        <span className="idea-rail-divider" />
        <button className={connectMode ? 'active' : ''} onClick={() => { setConnectMode(value => !value); setConnectionStart(null) }}><b>↗</b><span>Connect</span></button>
      </aside>
      <div className="ib-canvas-column">
        <div className="idea-canvas-wrap"><div className="idea-canvas ib-canvas" ref={canvasRef} onPointerMove={onCanvasPointerMove} onPointerUp={() => setDrag(null)} onPointerLeave={() => setDrag(null)}>
      <svg className="idea-links" viewBox="0 0 1000 650" preserveAspectRatio="none">{(activePage?.links || []).map(link => { const a = activePage.nodes.find(node => node.id === link.from), b = activePage.nodes.find(node => node.id === link.to); return a && b ? <g key={link.id}><line x1={a.x * 10} y1={a.y * 6.5} x2={b.x * 10} y2={b.y * 6.5} markerEnd="url(#ib-arrow)"/><text x={(a.x + b.x) * 5} y={(a.y + b.y) * 3.25 - 5}>{link.label || ''}</text></g> : null })}<defs><marker id="ib-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="#74869a" /></marker></defs></svg>
      {!activePage?.nodes.length && <div className="idea-canvas-hint"><span>✳</span><strong>Start with a thought.</strong><small>Arrange papers, bubbles, diagrams and charts. Connect the pieces as the idea grows.</small></div>}
      {activePage?.nodes.map(node => <article key={node.id} className={`idea-node idea-node-${node.type} ${selected === node.id ? 'selected' : ''} ${connectionStart === node.id ? 'connect-origin' : ''}`} style={{ left: `${node.x}%`, top: `${node.y}%`, width: node.width ? `${node.width}px` : undefined, maxWidth: node.width ? `${node.width}px` : undefined, height: node.height ? `${node.height}px` : undefined, minHeight: node.height ? `${node.height}px` : undefined, '--node-color': node.color }} onPointerDown={event => onNodePointerDown(event, node)} onDoubleClick={() => node.noteId ? openLinkedNote(node.noteId) : node.journeyId ? onOpenJourney?.(node.journeyId) : editNode(node)}>
        {node.type === 'journeyLink' ? <><span className="idea-node-type">CONNECTED JOURNEY</span><strong>{node.title}</strong><p>{node.body}</p><button className="ib-node-open" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onOpenJourney?.(node.journeyId) }}>Open journey →</button></> : node.type === 'diagram' ? <><span className="idea-node-type">MERMAID FLOWCHART</span><strong>{node.title}</strong><MermaidPreview source={node.mermaid || node.body} /></> : node.type === 'ascii' ? <><span className="idea-node-type">ASCII DIAGRAM</span><strong>{node.title}</strong><pre className="ib-ascii-view">{node.body}</pre></> : node.type === 'chart' ? <ChartNode node={node} /> : node.type === 'image' ? <CanvasImageNode node={node} /> : <><span className="idea-node-type">{node.type === 'paper' ? 'NOTE' : node.type === 'bubble' ? 'IDEA' : 'CARD'}</span><strong>{node.title}</strong>{node.body && <p className={node.type === 'paper' ? 'ib-paper-copy' : ''}>{node.body}</p>}{node.noteId && <button className="ib-node-open" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); openLinkedNote(node.noteId) }}>Open full note →</button>}</>}
        <div className="ib-node-actions" onPointerDown={event => event.stopPropagation()}>
          {!node.noteId && !node.journeyId && <button className="ib-node-edit" aria-label={`Edit ${node.title}`} title="Edit" onClick={() => editNode(node)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16.5-.8 4.3 4.3-.8L19.8 7.7a2.1 2.1 0 0 0-3-3L4 16.5Z"/><path d="m14.8 6.7 2.9 2.9"/></svg><span>Edit</span></button>}
          <button className="ib-node-delete" aria-label={`Move ${node.title || 'element'} to Trash`} title="Move to Trash" onClick={() => { onAddToTrash?.('canvasNodes', { id: node.id, title: node.title || 'Canvas element', node, boxId: activeBox.id, boxTitle: activeBox.title, pageId: activePage.id, pageName: activePage.name }); updatePage(page => ({ ...page, nodes: page.nodes.filter(item => item.id !== node.id), links: (page.links || []).filter(link => link.from !== node.id && link.to !== node.id) })); if (selected === node.id) setSelected(null) }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5"/></svg><span>Trash</span></button>
          <button className="ib-node-resize" aria-label={`Resize ${node.title || 'canvas item'}`} title="Resize" onPointerDown={event => onNodeResizePointerDown(event, node)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20 20 4M11 4h9v9"/></svg><span>Resize</span></button>
        </div>
      </article>)}
    </div></div>
        <footer className="idea-workspace-foot"><span>{activePage?.nodes.length || 0} elements · {(activePage?.links || []).length} connections</span><span>{connectMode ? 'Connect mode active' : 'Canvas ready · Drag to arrange'}</span></footer>
      </div>
      <aside className="idea-inspector" aria-label="Element inspector">
        <div className="idea-inspector-head"><div><span>WORKSPACE PANEL</span><strong>{selectedNode ? 'Selected element' : 'Canvas details'}</strong></div><span className="idea-inspector-count">{activePage?.nodes.length || 0}</span></div>
        {selectedNode ? (
          <div className="idea-inspector-content">
            <div className="idea-inspector-preview" style={{ '--inspector-node-color': selectedNode.color || '#dce7eb' }}>
              <span>{selectedNode.type === 'paper' ? '▤' : selectedNode.type === 'bubble' ? '◉' : selectedNode.type === 'chart' ? '▥' : selectedNode.type === 'diagram' ? '⌘' : selectedNode.type === 'image' ? '▧' : '▱'}</span>
              <div><strong>{selectedNode.title}</strong><small>{selectedNode.type === 'journeyLink' ? 'Connected journey' : `${selectedNode.type} element`}</small></div>
            </div>
            {selectedNode.body && <p className="idea-inspector-copy">{selectedNode.body.slice(0, 170)}{selectedNode.body.length > 170 ? '…' : ''}</p>}
            <div className="idea-inspector-meta"><span>POSITION</span><div><b>X {Math.round(selectedNode.x)}</b><b>Y {Math.round(selectedNode.y)}</b></div></div>
            <div className="idea-inspector-actions">
              <button className="idea-inspector-edit" onClick={() => selectedNode.noteId ? openLinkedNote(selectedNode.noteId) : selectedNode.journeyId ? onOpenJourney?.(selectedNode.journeyId) : editNode(selectedNode)}>{selectedNode.noteId || selectedNode.journeyId ? 'Open linked item' : 'Edit element'}</button>
              <button className="idea-inspector-delete" onClick={() => { onAddToTrash?.('canvasNodes', { id: selectedNode.id, title: selectedNode.title || 'Canvas element', node: selectedNode, boxId: activeBox.id, boxTitle: activeBox.title, pageId: activePage.id, pageName: activePage.name }); updatePage(page => ({ ...page, nodes: page.nodes.filter(item => item.id !== selectedNode.id), links: (page.links || []).filter(link => link.from !== selectedNode.id && link.to !== selectedNode.id) })); setSelected(null) }}>Move to Trash</button>
            </div>
          </div>
        ) : (
          <div className="idea-inspector-empty"><span>✳</span><strong>Nothing selected</strong><p>Choose an element on the canvas to see its details and quick actions here.</p></div>
        )}
        <div className="idea-inspector-summary"><span>PAGE</span><strong>{activePage?.name || 'Overview'}</strong><small>{(activePage?.links || []).length} connected relationships</small></div>
      </aside>
    </div>

    {modal?.type === 'page' && <ModalFrame title={modal.editingId ? 'Rename canvas page' : 'Add a canvas page'} description="Give this page a name that describes the part of the idea it will hold." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel={modal.editingId ? 'Save name' : 'Add page'}><Field label="Page name"><input autoFocus required value={form.name || ''} onChange={event => patchForm('name', event.target.value)} placeholder="e.g. Research, Concepts, Launch" /></Field></ModalFrame>}
    {modal?.type === 'node' && <ModalFrame title={modal.editingId ? 'Edit canvas element' : `Add ${form.type === 'paper' ? 'paper note' : form.type === 'bubble' ? 'idea bubble' : form.type === 'diagram' ? 'diagram' : form.type === 'ascii' ? 'ASCII diagram' : form.type === 'chart' ? 'chart' : form.type === 'image' ? 'circular image reference' : 'card'}`} description="Shape the content here, then arrange it freely on the canvas." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel={modal.editingId ? 'Save changes' : 'Add to canvas'} wide={form.type === 'diagram'}>
      <Field label="Title"><input autoFocus required value={form.title || ''} onChange={event => patchForm('title', event.target.value)} placeholder="Give this element a name" /></Field>
      {form.type === 'diagram' ? <><Field label="Mermaid flowchart source" hint="Example: flowchart TD on the first line, then A[Idea] --> B[Research]."><textarea className="ib-code-input" rows="9" value={form.mermaid || ''} onChange={event => patchForm('mermaid', event.target.value)} spellCheck="false" /></Field><div className="ib-modal-preview"><span>LIVE PREVIEW</span><MermaidPreview source={form.mermaid || ''} /></div></> : form.type === 'ascii' ? <Field label="ASCII diagram" hint="Use a monospaced layout. Spaces and line breaks are preserved."><textarea className="ib-code-input" rows="9" value={form.body || ''} onChange={event => patchForm('body', event.target.value)} spellCheck="false" placeholder={"Main idea\n  |\n  +-- Research\n  +-- Build"} /></Field> : form.type === 'image' ? <><Field label="Choose image" hint={form.imageFileId ? 'An image is already saved. Choose another file to replace it.' : 'The image is saved with this canvas element.'}><input type="file" accept="image/*" onChange={event => patchForm('imageFile', event.target.files?.[0] || null)} /></Field><Field label="Description"><textarea rows="3" value={form.body || ''} onChange={event => patchForm('body', event.target.value)} /></Field></> : form.type === 'chart' ? <><Field label="Chart type"><select value={form.chartKind || 'bar'} onChange={event => patchForm('chartKind', event.target.value)}><option value="bar">Bar chart</option><option value="line">Line chart</option><option value="area">Area chart</option><option value="pie">Pie chart</option><option value="doughnut">Doughnut chart</option><option value="polarArea">Polar area chart</option><option value="radar">Radar chart</option></select></Field><Field label="Labels" hint="Comma-separated categories."><input value={form.chartLabels || ''} onChange={event => patchForm('chartLabels', event.target.value)} /></Field><Field label="Values" hint="Comma-separated numbers, in the same order as the labels."><input value={form.chartValues || ''} onChange={event => patchForm('chartValues', event.target.value)} /></Field></> : <Field label={form.type === 'paper' ? 'Note text' : 'Description'}><textarea rows="5" value={form.body || ''} onChange={event => patchForm('body', event.target.value)} placeholder="Add the details that belong on this element..." /></Field>}
      {['paper', 'card', 'bubble'].includes(form.type) && <Field label="Paper colour"><select value={form.color || palette[0]} onChange={event => patchForm('color', event.target.value)}>{palette.map(color => <option key={color} value={color}>{color}</option>)}</select></Field>}
    </ModalFrame>}
    {modal?.type === 'connection' && <ModalFrame title="Label this connection" description="Describe why these two elements are related." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel="Create connection"><Field label="Relationship"><select value={form.kind || 'related'} onChange={event => patchForm('kind', event.target.value)}><option value="related">Related to</option><option value="supports">Supports</option><option value="leads-to">Leads to</option><option value="depends-on">Depends on</option><option value="contradicts">Contradicts</option><option value="part-of">Part of</option></select></Field><Field label="Connection label"><input autoFocus value={form.label || ''} onChange={event => patchForm('label', event.target.value)} placeholder="e.g. research informs this" /></Field></ModalFrame>}
  </section>
}

const normalizeJourney = journey => {
  const source = journey && typeof journey === 'object' ? journey : {}
  const start = source.start || localDate()
  const sourceMilestones = Array.isArray(source.milestones) ? source.milestones : []
  const sourceTasks = Array.isArray(source.tasks) ? source.tasks : []
  const sourceJournals = source.journals && typeof source.journals === 'object' ? source.journals : {}
  const milestones = sourceMilestones.map(milestone => ({ ...milestone, date: milestone.date || addDays(start, Math.max(0, Number(milestone.day || 1) - 1)), parentId: milestone.parentId || null, description: milestone.description || '' }))
  const tasks = sourceTasks.map(task => ({ ...task, date: task.date || addDays(start, Math.max(0, Number(task.createdDay || 1) - 1)), time: task.time || '09:00', milestoneId: task.milestoneId || null, doneDates: (Array.isArray(task.doneDates) ? task.doneDates : []).map(value => /^\d+$/.test(String(value)) ? addDays(start, Number(value) - 1) : value) }))
  const journals = Object.fromEntries(Object.entries(sourceJournals).map(([key, value]) => [key.match(/^\d+$/) ? addDays(start, Number(key) - 1) : key, typeof value === 'string' ? { text: value, attachments: [], fileIds: [] } : { text: value?.text || '', attachments: Array.isArray(value?.attachments) ? value.attachments : [], fileIds: Array.isArray(value?.fileIds) ? value.fileIds : [] }]))
  return { ...source, start, end: source.end || '', milestones, tasks, journals }
}

function milestoneTree(milestones, parentId = null) {
  return milestones.filter(milestone => (milestone.parentId || null) === parentId)
}

function milestoneDescendants(milestones, rootId) {
  const ids = new Set([rootId])
  let changed = true
  while (changed) {
    changed = false
    milestones.forEach(milestone => {
      if (milestone.parentId && ids.has(milestone.parentId) && !ids.has(milestone.id)) {
        ids.add(milestone.id)
        changed = true
      }
    })
  }
  return ids
}

function todayPlaceholder() { return localDate() }

const journeyFromRow = row => {
  const start = row.starting_date || (row.created_at ? String(row.created_at).slice(0, 10) : localDate())
  const createdAt = row.created_at || new Date().toISOString()
  const description = row.description || ''
  return normalizeJourney({
    id: String(row.id),
    title: row.name,
    description,
    original: { title: row.name, plan: description, createdAt },
    activePlan: row.active_plan ?? description,
    start,
    end: row.finishing_date || '',
    milestones: row.milestones || [],
    journals: row.journals || {},
    ideaBoxId: row.idea_box_id || '',
    ideaBoxName: row.idea_box_name || '',
    createdAt,
    tasks: [],
  })
}

const journeyToRow = (journey, userId) => ({
  id: String(journey.id),
  user_id: userId,
  name: journey.title,
  description: journey.original?.plan || journey.description || '',
  created_at: journey.createdAt || journey.original?.createdAt || new Date().toISOString(),
  starting_date: journey.start || null,
  finishing_date: journey.end || null,
  milestones: journey.milestones || [],
  active_plan: journey.activePlan || '',
  journals: journey.journals || {},
  idea_box_id: journey.ideaBoxId || null,
  idea_box_name: journey.ideaBoxName || null,
})

function IdeaBoxTab({ user, supabase, showToast, onAddToTrash, onNavigateDashboard }) {
  const key = `discypln-idea-hub-${user?.id || 'local'}`
  const [journeys, setJourneys] = useState(() => { const saved = readLocal(`${key}-journeys`); return Array.isArray(saved) ? saved.map(normalizeJourney) : [] })
  const [journeysCloudReady, setJourneysCloudReady] = useState(() => !supabase || !user?.id)
  const [journeyTasks, setJourneyTasks] = useState([])
  const [captures, setCaptures] = useState(() => { const saved = readLocal(`${key}-captures`); return Array.isArray(saved) ? saved : [] })
  const [section, setSection] = useState('home')
  const [journeyId, setJourneyId] = useState(null)
  const [requestedBoxTitle, setRequestedBoxTitle] = useState('')
  const [requestedBoxId, setRequestedBoxId] = useState('')
  const canvasStorageKey = `discypln-idea-boxes-${user?.id || 'local'}`
  const [ideaBoxOptions, setIdeaBoxOptions] = useState(() => { const saved = readLocal(canvasStorageKey); return Array.isArray(saved) ? saved.map(box => ({ id: box.id, title: box.title })).filter(box => box.id && box.title) : [] })
  const [pendingCapture, setPendingCapture] = useState(null)
  const [journalOpenDate, setJournalOpenDate] = useState(todayPlaceholder())
  const [clockNow, setClockNow] = useState(() => new Date())
  const [modal, setModal] = useState(null)
  const [form, setForm] = useState({})
  const [taskForm, setTaskForm] = useState({ content: '', category: 'custom', due_date: todayPlaceholder(), time: '', difficulty: 'medium', estimated_minutes: 30, category_tag: 'general', weekday: 'monday' })
  const [captureTitle, setCaptureTitle] = useState('')
  const [captureNote, setCaptureNote] = useState('')
  const [captureFiles, setCaptureFiles] = useState([])
  const fileRef = useRef(null)
  const cameraRef = useRef(null)
  const activeJourney = journeys.find(journey => journey.id === journeyId)
  const today = localDate(clockNow)
  useEffect(() => { const timer = window.setInterval(() => setClockNow(new Date()), 60000); return () => window.clearInterval(timer) }, [])
  const patchForm = (name, value) => setForm(prev => ({ ...prev, [name]: value }))

  useEffect(() => {
    if (!supabase || !user?.id) { setJourneysCloudReady(true); return undefined }
    let cancelled = false
    const localJourneys = readLocal(`${key}-journeys`, []).map(normalizeJourney)
    const loadJourneys = async () => {
      const { data, error } = await supabase.from('journeys').select('*').eq('user_id', user.id).order('created_at', { ascending: false })
      if (cancelled) return
      if (error) {
        showToast?.(`Could not load your Journeys. ${getUserErrorMessage(error, 'load')}`, 'error')
        setJourneysCloudReady(true)
        return
      }
      if (data?.length) {
        setJourneys(data.map(journeyFromRow))
      } else {
        setJourneys(localJourneys)
        if (localJourneys.length) {
          const rows = localJourneys.map(journey => journeyToRow(journey, user.id))
          const { error: migrationError } = await supabase.from('journeys').upsert(rows, { onConflict: 'id' })
          if (cancelled) return
          if (migrationError) showToast?.(`Existing Journeys remain on this device, but could not be copied to your account: ${getUserErrorMessage(migrationError, 'save')}`, 'error')
          else showToast?.('Your existing Journeys and milestones were added to your account.', 'success')

          // Older Journey tasks were stored only inside local Journey records.
          // Move them into the existing Tasks table once, using the same labels
          // that identify all future Journey tasks.
          const legacyTasks = localJourneys.flatMap(journey => (journey.tasks || []).map(task => ({ journey, task })))
          if (legacyTasks.length) {
            const { data: existingTasks, error: taskReadError } = await supabase.from('tasks').select('content,due_date,labels').eq('user_id', user.id)
            if (!taskReadError) {
              const signatures = new Set((existingTasks || []).map(task => `${task.content}|${task.due_date}|${(task.labels || []).join('|')}`))
              const rowsToInsert = legacyTasks.map(({ journey, task }) => {
                const dueDate = task.date || journey.start || localDate()
                const repeat = task.repeat || 'once'
                const category = repeat === 'daily' ? 'daily' : repeat === 'weekly' ? 'weekly' : 'custom'
                const labels = ['Journey', journey.title]
                return {
                  user_id: user.id,
                  content: task.title || 'Untitled task',
                  category,
                  type: category === 'custom' ? 'task' : 'habit',
                  weekday: category === 'weekly' ? new Date(`${dueDate}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase() : null,
                  time: task.time || null,
                  due_date: dueDate,
                  difficulty: 'medium',
                  estimated_minutes: 30,
                  category_tag: 'general',
                  labels,
                  done: (task.doneDates || []).includes(localDate()),
                  subtasks: [],
                  reset_count: 0,
                  last_completed_on: (task.doneDates || []).includes(localDate()) ? localDate() : null,
                  shift_minutes: 0,
                  shift_date: null,
                  active_started_at: null,
                  created_at: task.createdAt || new Date().toISOString(),
                }
              }).filter(row => {
                const signature = `${row.content}|${row.due_date}|${row.labels.join('|')}`
                if (signatures.has(signature)) return false
                signatures.add(signature)
                return true
              })
              if (rowsToInsert.length) {
                const { error: taskMigrationError } = await supabase.from('tasks').insert(rowsToInsert)
                if (taskMigrationError) showToast?.(`Some older Journey tasks could not be moved into Tasks: ${getUserErrorMessage(taskMigrationError, 'save')}`, 'error')
              }
            }
          }
        }
      }
      if (!cancelled) setJourneysCloudReady(true)
    }
    loadJourneys()
    return () => { cancelled = true }
  }, [key, user?.id, supabase])

  useEffect(() => {
    const handleRestore = event => {
      const { type, item } = event.detail || {}
      if (type === 'journeys' && item) setJourneys(prev => [...prev.filter(journey => String(journey.id) !== String(item.id)), normalizeJourney(item)])
      if (type === 'captures' && item) setCaptures(prev => [...prev.filter(capture => String(capture.id) !== String(item.id)), item])
    }
    window.addEventListener('discypln:item-restored', handleRestore)
    return () => window.removeEventListener('discypln:item-restored', handleRestore)
  }, [])

  useEffect(() => {
    localStorage.setItem(`${key}-journeys`, JSON.stringify(journeys))
    if (!journeysCloudReady || !supabase || !user?.id || !journeys.length) return undefined
    const rows = journeys.map(journey => journeyToRow(journey, user.id))
    const timer = window.setTimeout(async () => {
      const { error } = await supabase.from('journeys').upsert(rows, { onConflict: 'id' })
      if (error) showToast?.(`Your Journey changes could not be saved. ${getUserErrorMessage(error, 'save')}`, 'error')
    }, 500)
    return () => window.clearTimeout(timer)
  }, [key, journeys, journeysCloudReady, supabase, user?.id])
  useEffect(() => localStorage.setItem(`${key}-captures`, JSON.stringify(captures)), [key, captures])

  useEffect(() => {
    if (!supabase || !user?.id) { setJourneyTasks([]); return undefined }
    let cancelled = false
    supabase.from('tasks').select('*').eq('user_id', user.id).then(({ data, error }) => {
      if (cancelled) return
      if (error) { showToast?.(`Could not load Journey tasks. ${getUserErrorMessage(error, 'load')}`, 'error'); return }
      setJourneyTasks(data || [])
    })
    return () => { cancelled = true }
  }, [supabase, user?.id])

  const deleteJourney = async journey => {
    if (!journey || !confirm(`Move “${journey.title}” to Trash? Its timeline, milestones and daily journal will be preserved.`)) return
    onAddToTrash?.('journeys', journey)
    setJourneys(prev => prev.filter(item => item.id !== journey.id))
    if (supabase && user?.id) {
      const { error } = await supabase.from('journeys').delete().eq('id', journey.id).eq('user_id', user.id)
      if (error) { showToast?.(`Journey could not be moved to Trash. ${getUserErrorMessage(error, 'delete')}`, 'error'); return }
    }
    if (journeyId === journey.id) { setJourneyId(null); setSection('home') }
    showToast?.('Journey moved to Trash', 'success')
  }
  const updateJourney = updater => setJourneys(prev => prev.map(journey => journey.id === journeyId ? updater(journey) : journey))
  const openJourneyCreate = (ideaBox = null) => { const box = ideaBox && typeof ideaBox === 'object' ? ideaBox : null; setForm({ title: '', plan: '', start: today, end: addDays(today, 13), ideaBoxId: box?.id || '', ideaBoxName: box?.title || (typeof ideaBox === 'string' ? ideaBox : '') }); setModal({ type: 'journey' }); setSection('home') }
  const handleIdeaBoxChange = box => setIdeaBoxOptions(prev => prev.some(item => item.id === box.id) ? prev.map(item => item.id === box.id ? { id: box.id, title: box.title } : item) : [...prev, { id: box.id, title: box.title }])
  const openJourneyById = id => { setJourneyId(id); setSection('journey') }
  const openJourneyBox = () => { const linkedBox = ideaBoxOptions.find(box => box.id === activeJourney?.ideaBoxId || box.title === activeJourney?.ideaBoxName); setRequestedBoxId(linkedBox?.id || activeJourney?.ideaBoxId || ''); setRequestedBoxTitle(activeJourney?.ideaBoxName || ''); setSection('canvas') }
  const openMilestoneCreate = (date = today, parentId = null, milestone = null) => { setForm(milestone ? { ...milestone } : { title: '', description: '', date, parentId: parentId || '' }); setModal({ type: 'milestone', editingId: milestone?.id || null }) }
  const openTaskCreate = () => { if (!activeJourney?.title) return; setTaskForm({ content: '', category: 'custom', due_date: today, time: '', difficulty: 'medium', estimated_minutes: 30, category_tag: 'general' }); setModal({ type: 'journey-task' }) }
  const saveJourneyTask = async () => {
    if (!taskForm.content.trim() || !user?.id || !supabase || !activeJourney) return
    const category = taskForm.category || 'custom'
    const type = category === 'custom' ? 'task' : 'habit'
    let dueDate = taskForm.due_date || today
    if (category === 'daily') dueDate = today
    if (category === 'weekly') { const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday']; const targetDay = Math.max(0, weekdays.indexOf(taskForm.weekday || 'monday')); const now = dateAtNoon(today); dueDate = addDays(today, (targetDay - now.getDay() + 7) % 7) }
    const payload = { user_id: user.id, content: taskForm.content.trim(), category, type, weekday: category === 'weekly' ? (taskForm.weekday || 'monday') : null, time: taskForm.time || null, due_date: dueDate, difficulty: taskForm.difficulty || 'medium', estimated_minutes: Math.max(5, Math.min(600, Number(taskForm.estimated_minutes) || 30)), category_tag: taskForm.category_tag || 'general', labels: ['Journey', activeJourney.title], done: false, subtasks: [], reset_count: 0, last_completed_on: null, shift_minutes: 0, shift_date: null, active_started_at: null, created_at: new Date().toISOString() }
    const { data, error } = await supabase.from('tasks').insert(payload).select('*').single()
    if (error) { showToast?.(`Could not add this Journey task. ${getUserErrorMessage(error, 'save')}`, 'error'); return }
    setJourneyTasks(prev => [data, ...prev])
    setModal(null)
    showToast?.('Task added to this Journey', 'success')
  }
  const saveJourneySettings = async () => {
    if (!activeJourney || !form.title?.trim() || !form.start || !form.end || form.end < form.start) return
    const previousTitle = activeJourney.title
    const nextTitle = form.title.trim()
    if (previousTitle !== nextTitle && supabase && user?.id) {
      const { data, error } = await supabase.from('tasks').select('id,labels').eq('user_id', user.id)
      if (error) { showToast?.(`Could not update the Journey task labels. ${getUserErrorMessage(error, 'save')}`, 'error'); return }
      const linked = (data || []).filter(task => Array.isArray(task.labels) && task.labels[0] === 'Journey' && task.labels[1] === previousTitle)
      for (const task of linked) {
        const labels = [...task.labels]
        labels[1] = nextTitle
        const { error: updateError } = await supabase.from('tasks').update({ labels }).eq('id', task.id).eq('user_id', user.id)
        if (updateError) { showToast?.(`Could not rename all Journey task labels: ${getUserErrorMessage(updateError, 'save')}`, 'error'); return }
      }
      setJourneyTasks(prev => prev.map(task => Array.isArray(task.labels) && task.labels[0] === 'Journey' && task.labels[1] === previousTitle ? { ...task, labels: [task.labels[0], nextTitle, ...task.labels.slice(2)] } : task))
    }
    updateJourney(journey => ({ ...journey, title: nextTitle, activePlan: form.plan || '', start: form.start, end: form.end }))
    setModal(null)
  }

  const submitModal = async () => {
    if (modal.type === 'journey') {
      if (!form.title?.trim() || !form.start || !form.end || form.end < form.start) return
      const id = makeId()
      const createdAt = new Date().toISOString()
      const journey = { id, title: form.title.trim(), description: form.plan || '', ideaBoxId: form.ideaBoxId || '', ideaBoxName: form.ideaBoxName || '', original: { title: form.title.trim(), plan: form.plan || '', createdAt }, activePlan: form.plan || '', start: form.start, end: form.end, milestones: [], tasks: [], journals: {}, createdAt }
      setJourneys(prev => [journey, ...prev]);
      if (journey.ideaBoxName) { const savedBoxes = readLocal(canvasStorageKey, []); const targetBox = savedBoxes.find(box => journey.ideaBoxId ? box.id === journey.ideaBoxId : box.title === journey.ideaBoxName); if (targetBox?.pages?.length) { targetBox.pages[0].nodes = [...(targetBox.pages[0].nodes || []), { id: makeId(), type: 'journeyLink', title: journey.title, body: `${journey.start} → ${journey.end}`, journeyId: id, x: 48, y: 49, color: '#dce7eb' }]; localStorage.setItem(canvasStorageKey, JSON.stringify(savedBoxes)) } }
      setJourneyId(id); setSection('journey')
    }
    if (modal.type === 'milestone') {
      if (!form.title?.trim() || !form.date) return
      updateJourney(journey => {
        const exists = modal.editingId
        const item = { id: modal.editingId || makeId(), title: form.title.trim(), description: form.description || '', date: form.date, parentId: form.parentId || null, done: exists ? Boolean(form.done) : false, createdAt: exists ? form.createdAt : new Date().toISOString() }
        return { ...journey, milestones: exists ? journey.milestones.map(milestone => milestone.id === modal.editingId ? item : milestone) : [...journey.milestones, item] }
      })
    }
    setModal(null)
  }

  const createCaptureFiles = files => setCaptureFiles(prev => [...prev, ...Array.from(files).map(file => ({ id: makeId(), name: file.name, type: file.type, size: file.size, file }))])
  const saveCapture = async () => {
    if (!captureTitle.trim() && !captureNote.trim() && !captureFiles.length) return
    const id = makeId()
    try {
      const fileIds = await Promise.all(captureFiles.map(item => saveFile(item.file, id, 'capture')))
      setCaptures(prev => [{ id, title: captureTitle.trim() || 'Quick capture', note: captureNote, files: captureFiles.map(({ id: fileLocalId, name, type, size }) => ({ id: fileLocalId, name, type, size })), fileIds, createdAt: new Date().toISOString() }, ...prev])
      setCaptureTitle(''); setCaptureNote(''); setCaptureFiles([]); setSection('home'); showToast?.('Captured for later', 'success')
    } catch { showToast?.('Could not save this capture. Try a smaller file.', 'error') }
  }
  const downloadFile = async (fileId, fallbackName) => {
    const record = await getFile(fileId)
    if (!record?.data) return
    const url = URL.createObjectURL(record.data); const anchor = document.createElement('a'); anchor.href = url; anchor.download = record.name || fallbackName || 'attachment'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1500)
  }

  const activeJourneyTasks = useMemo(() => activeJourney ? journeyTasks.filter(task => Array.isArray(task.labels) && task.labels.includes('Journey') && task.labels.includes(activeJourney.title)) : [], [journeyTasks, activeJourney?.id, activeJourney?.title])
  const taskOccurs = (task, date) => {
    const base = task.due_date || today
    if (date < base) return false
    if (task.category === 'daily') return true
    if (task.category === 'weekly') return dateAtNoon(date).toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase() === String(task.weekday || '').toLowerCase()
    return date === base
  }
  const taskStatus = (task, date) => {
    if (task.done) return 'done'
    const dueAt = new Date(`${date}T${task.time || '23:59'}:00`)
    if (date < today || (date === today && dueAt.getTime() < Date.now())) return 'missed'
    return 'upcoming'
  }
  const toggleJourneyTask = async (task, date) => {
    if (!supabase || !user?.id) return
    const nextDone = !task.done
    const now = new Date().toISOString()
    const { error } = await supabase.from('tasks').update({ done: nextDone, active_started_at: null, updated_at: now, ...(task.type === 'habit' ? { last_completed_on: nextDone ? date : null } : {}) }).eq('id', task.id).eq('user_id', user.id)
    if (error) { showToast?.(`Could not update the task. ${getUserErrorMessage(error, 'save')}`, 'error'); return }
    if (nextDone) {
      const { error: completionError } = await supabase.from('task_completions').upsert({ user_id: user.id, task_id: task.id, content: task.content, category: task.category, completed_on: date, minutes: 0, status: 'completed' }, { onConflict: 'task_id,completed_on' })
      if (completionError) showToast?.(`Task updated, but its completion record could not be saved: ${getUserErrorMessage(completionError, 'save')}`, 'error')
    } else {
      await supabase.from('task_completions').delete().eq('task_id', task.id).eq('completed_on', date)
    }
    setJourneyTasks(prev => prev.map(item => item.id === task.id ? { ...item, done: nextDone } : item))
  }
  const toggleMilestone = milestoneId => updateJourney(journey => ({ ...journey, milestones: journey.milestones.map(milestone => milestone.id === milestoneId ? { ...milestone, done: !milestone.done, completedAt: !milestone.done ? new Date().toISOString() : null } : milestone) }))

  const saveJournalText = (date, text) => updateJourney(journey => ({ ...journey, journals: { ...journey.journals, [date]: { ...(journey.journals[date] || {}), text } } }))
  const addJournalFiles = async (date, files) => {
    const entryId = `${journeyId}-journal-${date}`
    try {
      const uploaded = await Promise.all(Array.from(files).map(async file => ({ id: await saveFile(file, entryId, 'journey-journal'), name: file.name, type: file.type, size: file.size })))
      updateJourney(journey => ({ ...journey, journals: { ...journey.journals, [date]: { ...(journey.journals[date] || {}), text: journey.journals[date]?.text || '', attachments: [...(journey.journals[date]?.attachments || []), ...uploaded] } } }))
    } catch { showToast?.('Could not attach one or more files.', 'error') }
  }

  const journeyDateList = useMemo(() => {
    if (!activeJourney) return []
    let end = activeJourney.end
    if (!end) {
      const dates = [...activeJourney.milestones.map(item => item.date), ...activeJourneyTasks.map(item => item.due_date), today].filter(Boolean).sort()
      end = dates[dates.length - 1] || today
      if (end < addDays(activeJourney.start, 6)) end = addDays(activeJourney.start, 6)
    }
    const span = dayDiff(activeJourney.start, end)
    const count = Number.isFinite(span) ? Math.max(1, span + 1) : 1
    return Array.from({ length: count }, (_, index) => addDays(activeJourney.start, index))
  }, [activeJourney, activeJourneyTasks, today])

  const renderMilestone = (milestone, depth = 0, sameDayMilestones = activeJourney.milestones, dayDate = milestone.date) => {
    const children = milestoneTree(sameDayMilestones, milestone.id)
    const parent = milestone.parentId ? activeJourney.milestones.find(item => item.id === milestone.parentId) : null
    return <div className="ib-milestone-branch" key={milestone.id} style={{ '--branch-depth': depth }}>
      <div className={`ib-milestone-card ${milestone.done ? 'is-done' : ''}`}>
        <button className={`ib-status-dot ${milestone.done ? 'is-done' : ''}`} aria-label={milestone.done ? 'Mark milestone incomplete' : 'Complete milestone'} onClick={() => toggleMilestone(milestone.id)}>{milestone.done ? '✓' : ''}</button>
        <div className="ib-milestone-main"><strong>{milestone.title}</strong>{milestone.description && <p>{milestone.description}</p>}<small>{milestone.done ? 'Completed' : 'Milestone'}{parent && !sameDayMilestones.some(item => item.id === parent.id) ? ` · Branch of ${parent.title}` : ''}{children.length ? ` · ${children.length} sub-milestone${children.length === 1 ? '' : 's'}` : ''}</small></div>
        <div className="ib-item-actions"><button onClick={() => openMilestoneCreate(milestone.date, milestone.id)} title="Add a child milestone">＋ Child</button><button onClick={() => openMilestoneCreate(milestone.date, milestone.parentId, milestone)} title="Edit milestone">Edit</button></div>
      </div>
      {children.length > 0 && <div className="ib-milestone-children">{children.map(child => renderMilestone(child, depth + 1, sameDayMilestones, dayDate))}</div>}
    </div>
  }
  const renderDayTasks = date => activeJourneyTasks.filter(task => taskOccurs(task, date)).map(task => {
    const status = taskStatus(task, date)
    return <div className={`ib-task-row status-${status}`} key={`${task.id}-${date}`}><button className={`ib-task-status status-${status}`} aria-label={status === 'done' ? 'Mark task not done' : 'Complete task'} onClick={() => toggleJourneyTask(task, date)}>{status === 'done' ? '✓' : ''}</button><div className="ib-task-copy"><strong>{task.content}</strong><small>{task.time || 'No time set'} · {task.category === 'daily' ? 'Daily' : task.category === 'weekly' ? 'Weekly' : 'One-time'}{status === 'missed' ? ' · Missed' : status === 'done' ? ' · Done' : ' · Upcoming'}</small></div></div>
  })

  const renderDayJournal = date => {
    const journal = activeJourney.journals[date] || { text: '', attachments: [] }
    const current = date === today
    return <div className="ib-journal-card" key={`journal-${date}`}>
      <div className="ib-journal-head"><div><span>DAILY JOURNAL</span><strong>{current ? 'Today’s reflection' : niceDate(date)}</strong></div><button onClick={() => document.getElementById(`journal-files-${date}`)?.click()}>＋ Attach</button><input id={`journal-files-${date}`} hidden type="file" multiple onChange={event => { addJournalFiles(date, event.target.files); event.target.value = '' }} /></div>
      <textarea value={journal.text || ''} onChange={event => saveJournalText(date, event.target.value)} placeholder="Record what happened, what changed, and what you learned..." />
      {(journal.attachments || []).length > 0 && <div className="ib-journal-attachments">{journal.attachments.map(file => <button key={file.id} onClick={() => downloadFile(file.id, file.name)}>↳ {file.name}</button>)}</div>}
    </div>
  }

  if (section === 'canvas') return <div className="ih-canvas-shell"><CanvasWorkspace user={user} supabase={supabase} showToast={showToast} onAddToTrash={onAddToTrash} onNavigateDashboard={onNavigateDashboard} onNavigateIdeaBox={() => setSection('home')} onBack={() => setSection('home')} initialElement={pendingCapture} initialBoxId={requestedBoxId} initialBoxTitle={requestedBoxTitle} onBoxChange={handleIdeaBoxChange} onElementPlaced={() => setPendingCapture(null)} onCreateJourney={openJourneyCreate} onOpenJourney={openJourneyById} /></div>
  if (section === 'journey-create') return null
  if (section === 'journey' && activeJourney) {
    const completedMilestones = activeJourney.milestones.filter(milestone => milestone.done).length
    const completedTasks = activeJourneyTasks.filter(task => task.done).length
    const todayIndex = journeyDateList.indexOf(today)
    const dayFraction = clockNow.getHours() * 60 + clockNow.getMinutes()
    const dayProgress = Math.max(0, Math.min(100, dayFraction / 1440 * 100))
    return <section className="idea-home ih-page ib-journey-page">
      <DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', onClick: () => setSection('home') }, { label: 'Journeys', onClick: () => setSection('home') }, { label: activeJourney.title, current: true }]} /><div className="ib-journey-head"><div><span className="idea-kicker">THE WORK IN MOTION</span><h1>{activeJourney.title}</h1><p>{activeJourney.start} → {activeJourney.end || 'Open-ended journey'}</p></div><div className="ib-journey-actions">{activeJourney.ideaBoxName && <button className="ib-button ib-button-quiet" onClick={openJourneyBox}>Open {ideaBoxOptions.find(box => box.id === activeJourney.ideaBoxId)?.title || activeJourney.ideaBoxName}</button>}<button className="ib-button ib-button-quiet" onClick={() => { setForm({ title: activeJourney.title, plan: activeJourney.activePlan, start: activeJourney.start, end: activeJourney.end }); setModal({ type: 'journey-edit' }) }}>Journey settings</button><button className="ib-button ib-button-quiet" onClick={() => deleteJourney(activeJourney)}>Move to Trash</button><button className="ib-button ib-button-primary" onClick={() => openMilestoneCreate(today)}>＋ Milestone</button><button className="ib-button ib-button-primary" onClick={() => openTaskCreate()}>＋ Task</button></div></div>
      <div className="ib-journey-summary"><div><span>JOURNEY DAYS</span><strong>{journeyDateList.length}</strong><small>From first day to target date</small></div><div><span>MILESTONES</span><strong>{completedMilestones}<i> / {activeJourney.milestones.length}</i></strong><small>Completed checkpoints</small></div><div><span>TASK COMPLETIONS</span><strong>{completedTasks}</strong><small>Recorded task completions</small></div></div>
      <div className="ib-original-plan"><div><span>ORIGINAL PLAN · PRESERVED</span><small>{activeJourney.original?.createdAt ? new Date(activeJourney.original.createdAt).toLocaleDateString() : ''}</small></div><p>{activeJourney.original?.plan || 'No original plan text was added.'}</p><details><summary>Current working plan</summary><textarea value={activeJourney.activePlan || ''} onChange={event => updateJourney(journey => ({ ...journey, activePlan: event.target.value }))} placeholder="Update the working plan as the journey develops..." /></details></div>
      <div className="ib-timeline-heading"><div><span className="ib-eyebrow">YOUR FULL TIMELINE</span><h2>From start to finish</h2><p>Milestones, scheduled tasks and daily reflections stay on their actual dates.</p></div><button className="ib-button ib-button-quiet" onClick={() => openMilestoneCreate(addDays(activeJourney.start, Math.max(0, todayIndex)))}>Schedule milestone</button></div>
      <div className="ib-timeline" style={{ '--day-count': journeyDateList.length }}>
        {journeyDateList.map((date, index) => {
          const isToday = date === today
          const isPast = date < today
          const isFuture = date > today
          const milestonesForDay = activeJourney.milestones.filter(milestone => milestone.date === date)
          const dayMilestones = milestonesForDay.filter(milestone => !milestone.parentId || !milestonesForDay.some(parent => parent.id === milestone.parentId))
          const dayTasks = renderDayTasks(date)
          const journal = activeJourney.journals[date]
          const hasJournal = Boolean(journal?.text?.trim() || journal?.attachments?.length)
          return <article className={`ib-timeline-day ${isToday ? 'is-today' : ''} ${isPast ? 'is-past' : ''} ${isFuture ? 'is-future' : ''}`} key={date} style={{ '--day-progress': `${isPast ? 100 : isToday ? dayProgress : 0}%` }}>
            <div className="ib-day-rail"><span className="ib-day-marker">{isPast ? '✓' : index + 1}</span><span className="ib-day-fill" /></div>
            <div className="ib-day-content"><header className="ib-day-header"><div><span>{`DAY ${index + 1}`}{isToday && <b>NOW</b>}</span><h3>{niceDate(date)}</h3></div><div className="ib-day-meta">{isPast ? 'Past day' : isToday ? 'Today · in progress' : 'Upcoming'}<small>{date}</small></div></header>
              {dayMilestones.length > 0 && <div className="ib-day-milestones">{dayMilestones.map(milestone => renderMilestone(milestone, 0, milestonesForDay, date))}</div>}
              {dayTasks.length > 0 && <div className="ib-day-task-list">{dayTasks}</div>}
              {!dayMilestones.length && !dayTasks.length && <div className="ib-day-empty">No milestone or task scheduled. Space is kept open for this day.</div>}
              {(isToday || hasJournal || journalOpenDate === date) ? renderDayJournal(date) : <button className="ib-add-journal" onClick={() => setJournalOpenDate(date)}>＋ Add a journal entry for this day</button>}
              {isFuture && <button className="ib-add-day-task" onClick={() => openTaskCreate()}>＋ Add Journey task</button>}
            </div>
          </article>
        })}
      </div>
      {modal?.type === 'journey-task' && <ModalFrame title="Add a Journey task" description={`This task will be linked to ${activeJourney.title} and will appear in its timeline. You will stay in this Journey.`} onClose={() => setModal(null)} onSubmit={saveJourneyTask} submitLabel="Add task"><Field label="Task name"><input autoFocus required value={taskForm.content} onChange={event => setTaskForm(prev => ({ ...prev, content: event.target.value }))} placeholder="What needs to get done?" /></Field><Field label="Task type"><select value={taskForm.category} onChange={event => setTaskForm(prev => ({ ...prev, category: event.target.value }))}><option value="custom">One-time task</option><option value="daily">Daily habit</option><option value="weekly">Weekly habit</option></select></Field>{taskForm.category === 'weekly' && <Field label="Day of week"><select value={taskForm.weekday || 'monday'} onChange={event => setTaskForm(prev => ({ ...prev, weekday: event.target.value }))}>{['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map(day => <option key={day} value={day}>{day[0].toUpperCase()+day.slice(1)}</option>)}</select></Field>}<Field label="Due date"><input type="date" value={taskForm.due_date} onChange={event => setTaskForm(prev => ({ ...prev, due_date: event.target.value }))} /></Field><Field label="Time (optional)"><input type="time" value={taskForm.time} onChange={event => setTaskForm(prev => ({ ...prev, time: event.target.value }))} /></Field><div className="ib-date-grid"><Field label="Estimated minutes"><input type="number" min="5" max="600" value={taskForm.estimated_minutes} onChange={event => setTaskForm(prev => ({ ...prev, estimated_minutes: event.target.value }))} /></Field><Field label="Difficulty"><select value={taskForm.difficulty} onChange={event => setTaskForm(prev => ({ ...prev, difficulty: event.target.value }))}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></Field></div><Field label="Tag (optional)"><input value={taskForm.category_tag} onChange={event => setTaskForm(prev => ({ ...prev, category_tag: event.target.value }))} placeholder="general" /></Field></ModalFrame>}
      {modal?.type === 'journey-edit' && <ModalFrame title="Journey settings" description="Adjust the timeline dates. Existing milestone dates are preserved." onClose={() => setModal(null)} onSubmit={saveJourneySettings}><Field label="Journey name"><input required value={form.title || ''} onChange={event => patchForm('title', event.target.value)} /></Field><Field label="Start date"><input type="date" required value={form.start || ''} onChange={event => patchForm('start', event.target.value)} /></Field><Field label="Final date"><input type="date" min={form.start} required value={form.end || ''} onChange={event => patchForm('end', event.target.value)} /></Field><Field label="Working plan"><textarea rows="3" value={form.plan || ''} onChange={event => patchForm('plan', event.target.value)} /></Field></ModalFrame>}
      {modal?.type === 'milestone' && <ModalFrame title={modal.editingId ? 'Edit milestone' : 'Schedule milestone'} description="Choose the exact journey date. Add a parent to branch this milestone under another checkpoint." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel={modal.editingId ? 'Save milestone' : 'Add milestone'}><Field label="Milestone name"><input autoFocus required value={form.title || ''} onChange={event => patchForm('title', event.target.value)} placeholder="e.g. Complete the first prototype" /></Field><Field label="Scheduled day"><input type="date" required min={activeJourney.start} max={activeJourney.end || undefined} value={form.date || today} onChange={event => patchForm('date', event.target.value)} /></Field><Field label="Parent milestone"><select value={form.parentId || ''} onChange={event => patchForm('parentId', event.target.value)}><option value="">No parent · top-level milestone</option>{activeJourney.milestones.filter(milestone => !modal.editingId || !milestoneDescendants(activeJourney.milestones, modal.editingId).has(milestone.id)).map(milestone => <option key={milestone.id} value={milestone.id}>{milestone.title} · {milestone.date}</option>)}</select></Field><Field label="Description"><textarea rows="3" value={form.description || ''} onChange={event => patchForm('description', event.target.value)} placeholder="What does this checkpoint mean?" /></Field></ModalFrame>}
    </section>
  }
  if (section === 'capture-new') return <section className="idea-home ih-page"><DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', onClick: () => setSection('home') }, { label: 'Quick capture', current: true }]} /><div className="ih-subhead"><h1>Capture quick idea</h1><p>Save something now. Decide where it belongs later.</p></div><div className="ih-form-card"><label>Capture title<input value={captureTitle} onChange={event => setCaptureTitle(event.target.value)} placeholder="Give this capture a name (optional)" /></label><div className="ih-capture-buttons"><button onClick={() => fileRef.current?.click()}>＋ Attach image or file</button><button onClick={() => cameraRef.current?.click()}>Open camera</button><input ref={fileRef} type="file" multiple hidden onChange={event => { createCaptureFiles(event.target.files); event.target.value = '' }} /><input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={event => { createCaptureFiles(event.target.files); event.target.value = '' }} /></div><div className="ih-file-list">{captureFiles.map(file => <div key={file.id}><span>{file.type.startsWith('image/') ? 'Image' : 'File'}</span><strong>{file.name}</strong><button onClick={() => setCaptureFiles(prev => prev.filter(item => item.id !== file.id))}>Remove</button></div>)}</div><label>Optional note<textarea value={captureNote} onChange={event => setCaptureNote(event.target.value)} placeholder="A quick explanation, thought or reminder..." /></label><div className="ih-preserve-note">This capture stays in your inbox. It will not appear on a canvas unless you place it there.</div><button className="idea-primary" onClick={saveCapture} disabled={!captureTitle.trim() && !captureNote.trim() && !captureFiles.length}>Save capture</button></div></section>

  return <section className="idea-home ih-page ib-home-page">
    <DepthNav items={[{ label: 'Dashboard', onClick: onNavigateDashboard }, { label: 'Idea Box', current: true }]} />
    <header className="ib-landing-header"><div className="ib-landing-copy"><span className="idea-kicker">THINK · COLLECT · DEVELOP</span><h1>Idea Box</h1><p>A place to catch a thought, shape it visually, and turn it into something real.</p></div><button className="idea-primary" onClick={() => { setRequestedBoxId(''); setRequestedBoxTitle(''); setSection('canvas') }}><span>＋</span> Open ideas canvas</button></header>
    <div className="ib-landing-workspace">
      <button className="ib-feature-card" onClick={() => { setRequestedBoxId(''); setRequestedBoxTitle(''); setSection('canvas') }}><span className="ib-feature-art ib-art-canvas"><i /><b /><em /></span><span className="ib-feature-copy"><span className="ib-feature-overline">YOUR THINKING SPACE</span><strong>Build the bigger picture.</strong><small>Bring notes, sketches, diagrams, charts and references together on one flexible canvas. Move ideas around and connect what belongs together.</small><span className="ib-feature-link">Enter visual workspace <b>→</b></span></span><span className="ib-feature-corner">↗</span></button>
      <aside className="ib-landing-side"><div className="ib-capture-prompt"><span className="ib-side-icon">＋</span><div><small>QUICK CAPTURE</small><strong>Save it before it slips away.</strong><p>Keep a useful image, file or loose thought close at hand.</p></div><button onClick={() => setSection('capture-new')}>Capture something <b>→</b></button></div><div className="ib-side-note"><span className="ib-side-note-mark">↳</span><div><strong>From thought to progress</strong><p>Use a Journey when you’re ready to give an idea dates, milestones and daily reflections.</p></div></div></aside>
    </div>
    <div className="ib-section-head"><div><span className="ib-eyebrow">MAKE IT HAPPEN</span><h2>Journeys</h2><p>Track work from its first planned day through its final date.</p></div><button className="ib-button ib-button-primary" onClick={() => openJourneyCreate()}>＋ New journey</button></div>
    <div className="ih-journey-list">{journeys.length ? journeys.map(journey => <div className="ih-journey-card-wrap" key={journey.id}><button className="ih-journey-card" onClick={() => { setJourneyId(journey.id); setSection('journey') }}><span className="ih-journey-dot" /><div><strong>{journey.title}</strong><small>{journey.milestones.filter(milestone => milestone.done).length} of {journey.milestones.length} milestones · {journey.start} → {journey.end || 'Open-ended'}</small><span className="ih-journey-progress"><i style={{ width: `${journey.milestones.length ? Math.round(journey.milestones.filter(milestone => milestone.done).length / journey.milestones.length * 100) : 0}%` }} /></span></div><span>Open →</span></button><button className="ih-journey-delete" aria-label={`Move ${journey.title} to Trash`} onClick={() => deleteJourney(journey)}>×</button></div>) : <div className="ih-empty-inline"><span>↳</span><strong>No journeys yet.</strong><small>Create a journey with a start and final date. Every day will have a place on its timeline.</small></div>}</div>
    <div className="ib-section-head"><div><span className="ib-eyebrow">COLLECT NOW · SORT LATER</span><h2>Quick captures</h2><p>Your saved images, files and loose thoughts, separate from the canvas.</p></div><button className="ib-button ib-button-quiet" onClick={() => setSection('capture-new')}>＋ Capture</button></div>
    <div className="ih-capture-list">{captures.length ? captures.map(capture => <div className="ih-capture-item" key={capture.id}><div><strong>{capture.title}</strong><small>{capture.files.length} attachment{capture.files.length === 1 ? '' : 's'} · {capture.note || 'No note added'}</small>{capture.files.map((file, index) => <button className="ih-download-file" key={file.id} onClick={() => downloadFile(capture.fileIds?.[index], file.name)}>Get {file.name}</button>)}</div><div className="ih-capture-actions"><button onClick={() => { setPendingCapture(capture); setRequestedBoxId(''); setRequestedBoxTitle(''); setSection('canvas') }}>Place reference card on canvas</button><button onClick={() => { onAddToTrash?.('captures', capture); setCaptures(prev => prev.filter(item => item.id !== capture.id)); showToast?.('Capture moved to Trash', 'success') }}>Move to Trash</button></div></div>) : <div className="ih-empty-inline"><span>⌁</span><strong>Nothing captured yet.</strong><small>Keep useful references here until you know where they belong.</small></div>}</div>
    {modal?.type === 'journey' && <ModalFrame title="Create a journey" description="Set the beginning and final date. The timeline will include every day in between." onClose={() => setModal(null)} onSubmit={submitModal} submitLabel="Create journey"><Field label="Journey name"><input autoFocus required value={form.title || ''} onChange={event => patchForm('title', event.target.value)} placeholder="e.g. Launch the first version" /></Field><Field label="Starting plan"><textarea rows="4" value={form.plan || ''} onChange={event => patchForm('plan', event.target.value)} placeholder="What are you setting out to accomplish?" /></Field><div className="ib-date-grid"><Field label="Start date"><input type="date" required value={form.start || today} onChange={event => patchForm('start', event.target.value)} /></Field><Field label="Final date"><input type="date" required min={form.start || today} value={form.end || ''} onChange={event => patchForm('end', event.target.value)} /></Field></div><Field label="Related Idea Box"><select value={form.ideaBoxId || ''} onChange={event => { const box = ideaBoxOptions.find(item => item.id === event.target.value); patchForm('ideaBoxId', event.target.value); patchForm('ideaBoxName', box?.title || '') }}><option value="">No linked Idea Box</option>{form.ideaBoxId && !ideaBoxOptions.some(box => box.id === form.ideaBoxId) && <option value={form.ideaBoxId}>{form.ideaBoxName || 'Linked Idea Box'}</option>}{ideaBoxOptions.map(box => <option key={box.id} value={box.id}>{box.title}</option>)}</select></Field><div className="ih-preserve-note">The original plan is preserved as a snapshot. Your working plan and progress can change without rewriting it.</div></ModalFrame>}
  </section>
}

export default IdeaBoxTab
