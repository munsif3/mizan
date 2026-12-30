import type { DocumentData } from "firebase/firestore";
import type { AppData } from "../domain/types";
import {
  appDataFromDocs,
  householdDocs,
  ORDER_FIELD,
  sameRecord,
  SNAPSHOT_DATA_COLLECTIONS,
  type ConfirmedHousehold,
  type DataCollection,
  type HouseholdDocs,
} from "./householdDocs";
import { appDataToCloudCollections } from "./households";
import { sameDocument } from "../domain/mergeEdit";
import type { StoredDocs } from "./syncPlan";
import type { CloudSettings } from "./types";

/** One record two people changed differently, so only they can say which is right. */
export interface Clash {
  collection: DataCollection | "settings";
  id: string;
}

export interface CombinedEdits {
  /** Everyone's edits together, with our version of each clash. */
  ours: AppData;
  /** The same, with the other device's version of each clash. */
  theirs: AppData;
  clashes: Clash[];
}

const SETTING_FIELDS = ["targetSaveRate", "currency", "locale", "showSettlementOnBalance"] as const;

interface Choice<T> {
  ours: T | undefined;
  theirs: T | undefined;
  clash: boolean;
}

/** Whoever changed it wins; both only when they changed it to different things. Undefined means not there. */
function choose<T>(mine: T | undefined, before: T | undefined, latest: T | undefined): Choice<T> {
  if (sameDocument(latest, before)) return { ours: mine, theirs: mine, clash: false };
  if (sameDocument(mine, before) || sameDocument(mine, latest)) return { ours: latest, theirs: latest, clash: false };
  return { ours: mine, theirs: latest, clash: true };
}

function combineSettings(mine: CloudSettings, before: CloudSettings, latest: CloudSettings) {
  const ours = { ...latest, fxRates: {} as Record<string, number> };
  const theirs = { ...latest, fxRates: {} as Record<string, number> };
  const clashes: Clash[] = [];
  for (const field of SETTING_FIELDS) {
    const choice = choose<unknown>(mine[field], before[field], latest[field]);
    Object.assign(ours, { [field]: choice.ours });
    Object.assign(theirs, { [field]: choice.theirs });
    if (choice.clash) clashes.push({ collection: "settings", id: field });
  }
  const rates = [mine, before, latest].map((settings) => settings.fxRates ?? {});
  for (const currency of new Set(rates.flatMap((rate) => Object.keys(rate)))) {
    const choice = choose(rates[0]![currency], rates[1]![currency], rates[2]![currency]);
    if (choice.ours !== undefined) ours.fxRates[currency] = choice.ours;
    if (choice.theirs !== undefined) theirs.fxRates[currency] = choice.theirs;
    if (choice.clash) clashes.push({ collection: "settings", id: `${currency} rate` });
  }
  return { ours, theirs, clashes };
}

/** Two halves of a linked transfer must come from the same person, or one would point at a row that does not point back. */
function withLinkedRows(ids: Set<string>, sides: StoredDocs[], differs: (id: string) => boolean): Set<string> {
  const queue = [...ids];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    for (const side of sides) {
      const partner = side.get(id)?.linkedTransferId as string | undefined;
      if (!partner || ids.has(partner) || !differs(partner)) continue;
      ids.add(partner);
      queue.push(partner);
    }
  }
  return ids;
}

/**
 * Put an edit made on an older copy together with everything saved since.
 *
 * `basis` is the copy the edit started from as the page showed it, and `before`
 * the same copy as Firestore stored it. Both are needed: reading can tidy an old
 * record, and that must not look like something the person changed.
 */
export function combineEdits(
  mine: AppData,
  basis: AppData,
  before: ConfirmedHousehold,
  latest: ConfirmedHousehold,
): CombinedEdits {
  const mineCloud = appDataToCloudCollections(mine, "", "");
  const basisCloud = appDataToCloudCollections(basis, "", "");
  const mineDocs = householdDocs(mineCloud, before.docs);
  const basisDocs = householdDocs(basisCloud, before.docs);
  const settings = combineSettings(mineCloud.settings!, basisCloud.settings!, {
    ...latest.settings, showSettlementOnBalance: latest.settings.showSettlementOnBalance ?? basisCloud.settings!.showSettlementOnBalance,
  });
  const ours = {} as HouseholdDocs;
  const theirs = {} as HouseholdDocs;
  const clashes = [...settings.clashes];

  for (const name of SNAPSHOT_DATA_COLLECTIONS) {
    const [edited, shown, stored, saved] = [mineDocs[name], basisDocs[name], before.docs[name], latest.docs[name]];
    ours[name] = new Map(saved);
    theirs[name] = new Map(saved);
    const clashing = new Set<string>();
    for (const id of new Set([...stored.keys(), ...edited.keys()])) {
      const next = edited.get(id);
      const now = saved.get(id);
      if (sameRecord(next, shown.get(id)) && next?.[ORDER_FIELD] === shown.get(id)?.[ORDER_FIELD]) continue;
      if (sameRecord(now, stored.get(id))) {
        const moved = next?.[ORDER_FIELD] !== shown.get(id)?.[ORDER_FIELD];
        put(ours[name], id, next && now && !moved ? withOrderOf(next, now) : next);
        put(theirs[name], id, ours[name].get(id));
      } else if (!sameRecord(next, shown.get(id)) && !sameRecord(next, now)) {
        clashing.add(id);
      }
    }
    if (name === "transactions") {
      withLinkedRows(clashing, [edited, saved, stored], (id) => !sameRecord(edited.get(id), saved.get(id)));
    }
    for (const id of clashing) {
      put(ours[name], id, edited.get(id));
      put(theirs[name], id, saved.get(id));
      clashes.push({ collection: name, id });
    }
  }
  const combined = appDataFromDocs(settings.ours, ours);
  return { ours: combined, theirs: clashes.length ? appDataFromDocs(settings.theirs, theirs) : combined, clashes };
}

function put(docs: StoredDocs, id: string, value: DocumentData | undefined): void {
  if (value) docs.set(id, value);
  else docs.delete(id);
}

function withOrderOf(value: DocumentData, placed: DocumentData): DocumentData {
  return placed[ORDER_FIELD] === undefined ? value : { ...value, [ORDER_FIELD]: placed[ORDER_FIELD] };
}
