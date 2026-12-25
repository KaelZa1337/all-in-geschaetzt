// Alle Zeiten in Millisekunden. Host (Uhr) und Oberfläche (Animation) nutzen dieselben Werte.
export const GUESS_TIME = 20000;
export const BOSS_TIME = 10000;
export const CALL_TIME = 8000;
export const REVEAL_TIME = 15000;

/** Aufdeck-Show: erst die Schätzungen nacheinander, dann Trommelwirbel, dann die Lösung. */
export function revealPlan(result) {
  if (result.kind !== 'showdown') return { lead: 0, step: 0, drumAt: 0, answerAt: 500, total: REVEAL_TIME };
  const n = result.order.length;
  const lead = 300; const step = Math.min(450, 1800 / n);
  const drumAt = Math.round(lead + n * step);
  return { lead, step, drumAt, answerAt: drumAt + 1100, total: REVEAL_TIME };
}
