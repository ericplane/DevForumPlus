/** Bound automatic analysis, including unusually long single-line pastes. */
export function exceedsAnalysisLimit(source: string, maxLines = 1_200): boolean {
  if (source.length > 60_000) return true;
  let lines = 1;
  for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) {
    if (++lines > maxLines) return true;
  }
  return false;
}
