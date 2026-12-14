import { useMemo, useState } from 'react'

const LABELS = {
  notes: 'Notes', tasks: 'Tasks', journal: 'Journal entries', journeys: 'Journeys',
  ideaBoxes: 'Idea Boxes', canvasNodes: 'Canvas items', captures: 'Quick captures'
}

export default function TrashModal({ onClose, trash = {}, onRestore, onEmptyTrash, onPermanentlyDelete, formatDate }) {
  const [busy, setBusy] = useState('')
  const groups = useMemo(() => Object.entries(trash).filter(([, items]) => Array.isArray(items) && items.length), [trash])
  const total = groups.reduce((sum, [, items]) => sum + items.length, 0)
  const restore = async (type, id) => {
    const key = `${type}:${id}`
    setBusy(key)
    try { await onRestore?.(type, id) } finally { setBusy('') }
  }
  return <div className="stats-modal-overlay" onClick={onClose}>
    <section className="stats-modal" onClick={event => event.stopPropagation()} style={{ maxWidth: 760, width: 'min(760px, 94vw)' }}>
      <header className="stats-modal-header">
        <div className="stats-modal-title">♲ &nbsp;Trash <span style={{ color: 'var(--text-tertiary)', fontSize: 12, fontWeight: 600 }}>({total})</span></div>
        <button className="stats-modal-close" onClick={onClose} aria-label="Close">×</button>
      </header>
      <div className="stats-modal-content">
        {!total ? <div style={{ textAlign: 'center', padding: 42, color: 'var(--text-muted)' }}><div style={{ fontSize: 42, marginBottom: 12 }}>♲</div><strong style={{ color: 'var(--text-primary)' }}>Trash is empty</strong><p style={{ fontSize: 13 }}>Deleted items will stay here for up to 30 days, ready to restore.</p></div> : <>
          <p style={{ color: 'var(--text-tertiary)', fontSize: 12, margin: '0 0 18px' }}>Restore puts an item back with its saved details. Permanently deleting cannot be undone.</p>
          {groups.map(([type, items]) => <section className="stats-section" key={type}>
            <div className="stats-section-title">{LABELS[type] || type} ({items.length})</div>
            <div className="stats-section-divider" />
            {items.map(item => <article key={item.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--glass-border)' }}>
              <div style={{ minWidth: 0, flex: 1 }}><strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>{item.title || item.name || item.text || LABELS[type] || 'Untitled item'}</strong><small style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>Deleted {item.deletedAt ? (formatDate ? formatDate(item.deletedAt) : new Date(item.deletedAt).toLocaleDateString()) : 'recently'}</small></div>
              <div style={{ display: 'flex', gap: 7, flexShrink: 0 }}><button className="btn btn-ghost" disabled={busy === `${type}:${item.id}`} onClick={() => restore(type, item.id)}>{busy === `${type}:${item.id}` ? 'Restoring…' : '↶ Restore'}</button><button className="btn btn-ghost" style={{ color: 'var(--danger, #d66)' }} onClick={() => { if (confirm('Permanently delete this item? This cannot be undone.')) onPermanentlyDelete?.(type, item.id) }}>Delete forever</button></div>
            </article>)}
            <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 9 }}><button className="btn btn-ghost" style={{ color: 'var(--danger, #d66)', fontSize: 12 }} onClick={() => { if (confirm(`Permanently delete all ${LABELS[type] || type} in Trash?`)) onEmptyTrash?.(type) }}>Empty {LABELS[type] || type}</button></div>
          </section>)}
          <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 18 }}><button className="btn btn-ghost" style={{ color: 'var(--danger, #d66)' }} onClick={() => { if (confirm('Permanently delete everything in Trash? This cannot be undone.')) groups.forEach(([type]) => onEmptyTrash?.(type)) }}>Empty all Trash</button></div>
        </>}
      </div>
    </section>
  </div>
}
