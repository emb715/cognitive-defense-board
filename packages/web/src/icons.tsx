const PATHS = {
  pointer: 'M5 3l13 7-6 1.5L9 18z',
  area: 'M4 4h4M12 4h4M20 4v4M20 12v4M20 20h-4M12 20H8M4 20v-4M4 12V8',
  pen: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
  note: 'M5 4h14v11l-5 5H5zM14 20v-5h5',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  copy: 'M8 8h11v11H8zM5 16V5h11',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  undo: 'M9 7L5 11l4 4M5 11h10a5 5 0 0 1 0 10h-2',
  redo: 'M15 7l4 4-4 4M19 11H9a5 5 0 0 0 0 10h2',
  boards: 'M4 5h7v6H4zM13 5h7v14h-7zM4 13h7v6H4z',
  sparkle: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  inbox: 'M4 13l3-8h10l3 8v6H4zM4 13h5l1 3h4l1-3h5',
  chevron: 'M7 10l5 5 5-5',
  diagram: 'M3 4h7v5H3zM14 15h7v5h-7zM6.5 9v5.5a2 2 0 0 0 2 2H14M3 15h5v5H3z',
  comment: 'M5 5h14v10H10l-5 4z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-1-.8-1.3-.8-2.2 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3zM7.5 12h.01M9.5 7.5h.01M14.5 7.5h.01'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
