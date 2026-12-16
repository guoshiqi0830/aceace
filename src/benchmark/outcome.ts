// A final committed result wins over cancellation. Other failures must remain visible.
export function outcome(completed: number, planned: number, reason?: string) {
  const full = completed === planned
  if (full && (!reason || reason === "complete" || reason === "interrupted"))
    return { status: "complete", label: "Complete", exitCode: 0 } as const
  if (!full && (reason === "interrupted" || reason === "request-limit" || reason === "token-limit"))
    return { status: reason, label: "Partial", exitCode: 2 } as const
  return { status: reason && reason !== "complete" ? reason : "incomplete", label: "Failed", exitCode: 1 } as const
}

export function wasCancelled(error: unknown, signal: AbortSignal) {
  return signal.aborted && (error === signal.reason || error instanceof Error && error.name === "AbortError")
}
