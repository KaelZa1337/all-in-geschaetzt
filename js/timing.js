// Zeitplan der Aufdeck-Show. Host (Wartezeit) und Oberfläche (Animation) nutzen dieselben Werte.
export const GUESS_STEP = 1000;
export const LEAD_IN = 900;
export const DRUM = 2800;
export const RESULT = 11000;

export function revealPlan(result) {
  if (result.kind !== 'showdown') return { drumAt: 0, answerAt: 600, total: 11000 };
  const drumAt = LEAD_IN + result.order.length * GUESS_STEP + 400;
  const answerAt = drumAt + DRUM;
  return { drumAt, answerAt, total: answerAt + RESULT };
}
