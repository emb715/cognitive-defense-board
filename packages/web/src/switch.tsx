/** An on/off switch: a labelled button with role="switch", easy to see and to hit. */
export function Switch({ on, onChange, label, note }: { on: boolean; onChange: (on: boolean) => void; label: string; note?: string }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
      <span className="switch-text">
        <strong>{label}</strong>
        {note && <span className="panel-note">{note}</span>}
      </span>
    </button>
  )
}
