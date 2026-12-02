import { useEffect, useState } from 'react'
import { api, type Job } from './api.ts'

/** Running work, the last thing each finished job said, and a Stop for anything still running. */
export function JobStrip({ jobs }: { jobs: Job[] }) {
  const [, tick] = useState(0)
  // Finished jobs fade out after a while; failures stay until the next one.
  useEffect(() => {
    const timer = window.setInterval(() => tick(t => t + 1), 5000)
    return () => window.clearInterval(timer)
  }, [])
  const now = Date.now()
  const shown = jobs.filter(j => j.state === 'running' || (j.endedAt && now - j.endedAt < (j.state === 'failed' ? 60_000 : 8_000))).slice(0, 5)
  if (shown.length === 0) return null
  return (
    <div className="job-strip" role="status" aria-live="polite">
      {shown.map(job => (
        <div key={job.id} className="job" data-state={job.state}>
          <div className="job-label">
            <strong>{job.label}</strong>
            {job.state === 'running' ? job.detail || 'Working…' : job.state === 'failed' ? job.error : job.state === 'stopped' ? 'Stopped.' : job.detail || 'Done.'}
          </div>
          {job.state === 'running' && (
            <button className="btn" data-size="sm" onClick={() => void api.stopJob(job.id)}>
              Stop
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
