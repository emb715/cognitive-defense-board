import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import { useContext, useState } from 'react'
import type { CitationInfo } from './api.ts'
import { previewProps } from './cite-preview.tsx'
import { CommentBadge, NodeActionsContext } from './nodes.tsx'

/** `dimmed`: off the current stop of a guided tour; the label is drawn apart from the edge, so it dims itself. */
export type CitedEdgeData = { evidence: string[]; dimmed?: boolean }
export type CitedEdge = Edge<CitedEdgeData, 'cited'>

/**
 * An arrow that claims a connection (an import, shared commits, a data flow) and shows what backs
 * it: the label, a count of its sources, and the sources themselves once opened. Same rule as a
 * card: a claim on the board links its evidence.
 */
export function CitedEdgeView({ id, data, label, markerEnd, style, selected, ...pos }: EdgeProps<CitedEdge>) {
  const actions = useContext(NodeActionsContext)
  const [open, setOpen] = useState(false)
  const [path, x, y] = getBezierPath(pos)
  const cited = (data?.evidence ?? []).map(e => actions?.citations[e]).filter((c): c is CitationInfo => Boolean(c))
  const shown = open || selected
  const commented = (actions?.comments[id] ?? 0) > 0
  if (!label && cited.length === 0 && !commented && !selected) return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      <EdgeLabelRenderer>
        <div className="edge-label nodrag nopan" data-selected={selected || undefined} data-dimmed={data?.dimmed || undefined} data-open={(shown && cited.length > 0) || undefined} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
          <span className="edge-label-text">
            {label}
            {cited.length > 0 && (
              <button className="cite" aria-expanded={shown} title={shown ? 'Hide the sources' : 'Show what backs this arrow'} onClick={() => setOpen(o => !o)}>
                {cited.length} source{cited.length === 1 ? '' : 's'}
              </button>
            )}
            <CommentBadge id={id} selected={selected} />
          </span>
          {shown && cited.length > 0 && (
            <span className="cite-set">
              {cited.slice(0, 6).map((c, i) => (
                <button key={i} className="cite" {...previewProps(c)} onClick={() => actions?.openCitation(c)}>
                  {c.label}
                </button>
              ))}
              {cited.length > 6 && <span className="cite" data-more title={`${cited.length - 6} more`}>+{cited.length - 6}</span>}
            </span>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

export const edgeTypes = { cited: CitedEdgeView }
