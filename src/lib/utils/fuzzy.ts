/**
 * Fuzzy subsequence scoring for the command palette.
 *
 * A query matches a label when the query is a case-insensitive subsequence
 * of the label. The score rewards word-boundary starts and consecutive
 * runs, penalizes gaps and (weakly) long labels, so e.g. "np" ranks
 * "New Project" above "Nonprofit". Returns `null` when there is no match.
 */

const SEPARATORS = /[\s\-_/\\.:()]/;

export function fuzzyScore(query: string, label: string): number | null {
  const q = query.toLowerCase().trim();
  const l = label.toLowerCase();
  if (q.length === 0) return 100; // empty query: neutral score for everything

  let qi = 0;
  let score = 0;
  let prev = -1;
  for (let li = 0; li < l.length && qi < q.length; li++) {
    if (l[li] !== q[qi]) continue;
    if (li === prev + 1) {
      score += 4; // consecutive run
    } else if (li === 0 || SEPARATORS.test(l[li - 1])) {
      score += 8; // starts the label or a word
    } else {
      score -= Math.min(li - prev - 1, 4); // gap penalty
    }
    prev = li;
    qi++;
  }
  if (qi < q.length) return null; // not a subsequence

  if (l.startsWith(q)) score += 12; // exact prefix is strongest
  return score - Math.floor(l.length / 8); // weak length tiebreaker
}

export interface FuzzyHit<T> {
  item: T;
  score: number;
}

/**
 * Filter + rank items by fuzzy score (best first). Items that do not
 * match are dropped; input order is the tiebreaker for equal scores.
 */
export function fuzzyFilter<T>(
  query: string,
  items: T[],
  labelOf: (item: T) => string,
): FuzzyHit<T>[] {
  const hits: FuzzyHit<T>[] = [];
  for (const item of items) {
    const score = fuzzyScore(query, labelOf(item));
    if (score !== null) hits.push({ item, score });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits;
}
