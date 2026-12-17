/**
 * shoredating.js — Strandlinjedatering: NÄR låg stranden vid en plats?
 *
 * En arkeologisk metod med ett tydligt antagande: lämningar som hällristningar
 * och stenåldersboplatser gjordes ofta vid dåtidens strand. Om modellen vet när
 * stranden passerade platsen kan man jämföra med lämningstypens datering.
 *
 * Sökning (sparsamt med data — varje SGU-svar är ~100–200 kB):
 *  1. Grovt bakåt från idag i tusenårssteg tills platsen inte längre är land.
 *  2. Halvering mellan sista "land" och första "vatten/is" ner till 100 år.
 * Det hittar den SENASTE gången stranden passerade (landhöjningen). Äldre
 * passager (t.ex. Littorinahavets höjning i söder) rapporteras inte.
 *
 * Osäkerhet: dateringen bakom modellen ±500 år, strandzonen ±50 m — svaret
 * är därför alltid "osäkert" och ges som ett spann.
 */

import { TIME_UNCERTAINTY_YEARS } from './time.js';

const MAX_BP = 13500;
const COARSE = 1000;

/**
 * @param {(bp:number)=>Promise<string>} statusAt  'land'|'water'|'ice'|'uncertain'|'no_data'|'error'
 * @returns {Promise<{kind:'crossing', bp:number, from:number, to:number, queries:number}
 *   | {kind:'never_shore', reason:'ice'|'land', queries:number}
 *   | {kind:'unknown', queries:number}>}
 */
export async function findShoreCrossing(statusAt) {
  let queries = 0;
  const memo = new Map();
  const at = async (bp) => {
    if (!memo.has(bp)) {
      queries++;
      memo.set(bp, await statusAt(bp));
    }
    return memo.get(bp);
  };

  // 1. Grovt bakåt.
  let younger = 0; // senaste kända "land"
  let older = null; // första kända "inte land"
  let olderStatus = null;
  for (let bp = 0; bp <= MAX_BP; bp = bp === 13000 ? MAX_BP : bp + COARSE) {
    const st = await at(bp);
    if (st === 'error' || st === 'no_data') return { kind: 'unknown', queries };
    if (st === 'uncertain') return result(bp);
    if (st === 'land') {
      younger = bp;
      if (bp === MAX_BP) break;
      continue;
    }
    older = bp;
    olderStatus = st;
    break;
  }
  if (older == null) return { kind: 'never_shore', reason: 'land', queries };
  if (olderStatus === 'ice') {
    // Is direkt efter land i grovsteget: platsen kan ha legat ovanför högsta
    // kustlinjen. Kolla med halvering om det fanns vatten däremellan.
    const hit = await bisect(younger, older);
    if (hit.status === 'ice') return { kind: 'never_shore', reason: 'ice', queries };
    return result(hit.bp);
  }
  // Vatten (hav/sjö) längre bak: halvera fram till strandpassagen.
  return result((await bisect(younger, older)).bp);

  async function bisect(lo, hi) {
    // lo = land (yngre), hi = inte land (äldre)
    let hiStatus = await at(hi);
    while (hi - lo > 100) {
      const mid = Math.round((lo + hi) / 2 / 100) * 100;
      if (mid === lo || mid === hi) break;
      const st = await at(mid);
      if (st === 'uncertain') return { bp: mid, status: st };
      if (st === 'land') lo = mid;
      else if (st === 'error' || st === 'no_data') break;
      else {
        hi = mid;
        hiStatus = st;
      }
    }
    return { bp: Math.round((lo + hi) / 2 / 100) * 100, status: hiStatus };
  }

  function result(bp) {
    return {
      kind: 'crossing',
      bp,
      from: Math.min(MAX_BP, bp + TIME_UNCERTAINTY_YEARS),
      to: Math.max(0, bp - TIME_UNCERTAINTY_YEARS),
      queries,
    };
  }
}

/**
 * Stämmer strandpassagen med lämningstypens typiska datering?
 * @returns {'match'|'shore_earlier'|'shore_later'|null}
 */
export function compareWithType(crossing, type) {
  if (!crossing || crossing.kind !== 'crossing' || type.from == null) return null;
  // Överlappar spannen? (BP: större = äldre)
  if (crossing.to <= type.from && crossing.from >= type.to) return 'match';
  return crossing.to > type.from ? 'shore_earlier' : 'shore_later';
}
