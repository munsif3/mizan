import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  Bytes,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import type { Firestore } from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { restoredSettlements } from "../src/domain/settlements";
import type { AppData, Settlement, Transaction } from "../src/domain/types";
import { FirestoreHouseholdRepository } from "../src/household/firestoreRepository";
import { CLOUD_HOUSEHOLD_SCHEMA_VERSION } from "../src/household/types";
import { emptyData } from "../src/storage/schema";

const PROJECT_ID = "demo-mizan";
const HOUSEHOLD_ID = "hh_rules123";
const INVITE_CODE = `${HOUSEHOLD_ID}_invite123`;
const META_PATH = `households/${HOUSEHOLD_ID}/meta/current`;

let environment: RulesTestEnvironment;

function householdMeta() {
  return {
    id: HOUSEHOLD_ID,
    name: "Rules household",
    ownerUid: "owner",
    membersByUid: {
      owner: {
        role: "owner",
        displayName: "Owner",
        email: "owner@example.com",
        joinedAt: "2026-07-15T00:00:00.000Z",
      },
    },
    inviteCode: INVITE_CODE,
    createdAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
  };
}

function signedIn(uid: string, displayName: string, email: string) {
  return environment.authenticatedContext(uid, {
    name: displayName,
    email,
    email_verified: true,
  }).firestore();
}

// Bound to the constant the client actually writes, so bumping the cloud schema
// without widening firestore.rules fails here instead of in the deployed app.
function cloudSettings(updatedBy: string, schemaVersion: number = CLOUD_HOUSEHOLD_SCHEMA_VERSION) {
  return {
    schemaVersion,
    targetSaveRate: 25,
    currency: "LKR",
    locale: "en-LK",
    fxRates: {},
    showSettlementOnBalance: true,
    updatedAt: "2026-07-15T00:02:00.000Z",
    updatedBy,
  };
}

function transactionDoc(id: string) {
  return { id, amount: 10 };
}

function settlementDoc(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    householdId: HOUSEHOLD_ID,
    month: "2026-07",
    fromMemberId: "owner",
    toMemberId: "member",
    amount: 10,
    settledAt: "2026-07-31T16:00:00.000Z",
    settledByUid: "owner",
    ...overrides,
  };
}

function manifest(updatedBy: string, versionToken = "token_1") {
  return {
    schemaVersion: 1,
    activeRevision: "rev_1",
    versionToken,
    updatedAt: "2026-07-15T00:02:00.000Z",
    updatedBy,
  };
}

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"),
    },
  });
});

beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), META_PATH), householdMeta());
  });
});

afterAll(async () => {
  await environment.cleanup();
});

describe("Firestore household authorization", () => {
  it("keeps metadata and financial snapshots private to household members", async () => {
    const outsider = environment.authenticatedContext("outsider").firestore();
    const owner = environment.authenticatedContext("owner").firestore();

    await assertFails(getDoc(doc(outsider, META_PATH)));
    await assertFails(getDoc(doc(outsider, `households/${HOUSEHOLD_ID}/snapshots/rev_1`)));
    await assertFails(getDoc(doc(outsider, `households/${HOUSEHOLD_ID}/snapshots/rev_1/efficiencyPlans/plan_1`)));
    await assertSucceeds(getDoc(doc(owner, META_PATH)));
    await assertSucceeds(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1`), cloudSettings("owner")));
    await assertSucceeds(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/transactions/txn_1`), transactionDoc("txn_1")));
    await assertSucceeds(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/efficiencyPlans/plan_1`), { id: "plan_1", action: "reduce" }));
  });

  it("keeps monthly close progress per user and allows resumable partial answers", async () => {
    const owner = environment.authenticatedContext("owner").firestore();
    const outsider = environment.authenticatedContext("outsider").firestore();
    const record = {
      id: "monthly_close_owner_2031-03",
      householdId: HOUSEHOLD_ID,
      uid: "owner",
      month: "2031-03",
      closedAt: "",
      stepsCompleted: ["catch-up"],
      sortedCount: 4,
    };
    const path = `households/${HOUSEHOLD_ID}/monthlyCloses/${record.id}`;

    await assertSucceeds(setDoc(doc(owner, path), record));
    await assertSucceeds(getDoc(doc(owner, path)));
    await assertSucceeds(getDocs(query(
      collection(owner, `households/${HOUSEHOLD_ID}/monthlyCloses`),
      where("uid", "==", "owner"),
    )));
    await assertFails(getDoc(doc(outsider, path)));
    await assertFails(setDoc(doc(outsider, `households/${HOUSEHOLD_ID}/monthlyCloses/theirs`), { ...record, id: "theirs", uid: "outsider" }));
    for (const invalid of [
      { uid: "someone-else" },
      { injected: true },
      { month: "2031-13" },
      { month: "2031-W12" },
      { stepsCompleted: ["skip"] },
      { sortedCount: -1 },
      { householdId: "other" },
    ]) {
      await assertFails(setDoc(doc(owner, path), { ...record, ...invalid }));
    }
    await assertFails(deleteDoc(doc(owner, path)));

    await assertSucceeds(setDoc(doc(owner, path), {
      ...record,
      closedAt: "2031-04-06T16:00:00.000Z",
      stepsCompleted: ["catch-up", "sort", "read", "decide"],
      committedPlanId: "plan_1",
    }));
  });

  it("does not let one member read or overwrite another member's close", async () => {
    const path = `households/${HOUSEHOLD_ID}/monthlyCloses/theirs`;
    const theirs = {
      id: "theirs", householdId: HOUSEHOLD_ID, uid: "partner", month: "2031-03", closedAt: "", stepsCompleted: [], sortedCount: 0,
    };
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), path), theirs);
    });
    const owner = environment.authenticatedContext("owner").firestore();
    await assertFails(getDoc(doc(owner, path)));
    await assertFails(setDoc(doc(owner, path), { ...theirs, uid: "owner" }));
  });

  it("keeps earlier weekly records readable to their author and frozen", async () => {
    const path = `households/${HOUSEHOLD_ID}/weeklyCloses/old`;
    const old = { id: "old", householdId: HOUSEHOLD_ID, uid: "owner", weekIso: "2031-W12", closedAt: "", stepsCompleted: [], sortedCount: 0 };
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), path), old);
    });
    const owner = environment.authenticatedContext("owner").firestore();
    await assertSucceeds(getDoc(doc(owner, path)));
    await assertFails(updateDoc(doc(owner, path), { sortedCount: 1 }));
    await assertFails(deleteDoc(doc(owner, path)));
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/weeklyCloses/new`), { ...old, id: "new" }));
  });

  it("keeps settlements append-only and bound to the recording user", async () => {
    const owner = environment.authenticatedContext("owner").firestore();
    const outsider = environment.authenticatedContext("outsider").firestore();
    const path = `households/${HOUSEHOLD_ID}/settlements/settlement_1`;
    const record = settlementDoc("settlement_1");

    await assertSucceeds(setDoc(doc(owner, path), record));
    await assertSucceeds(getDoc(doc(owner, path)));
    await assertFails(getDoc(doc(outsider, path)));
    await assertFails(updateDoc(doc(owner, path), { amount: 5 }));
    await assertFails(deleteDoc(doc(owner, path)));
    await assertFails(setDoc(doc(owner, path), record));
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settlements/bad_uid`), settlementDoc("bad_uid", { settledByUid: "someone-else" })));
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settlements/injected`), settlementDoc("injected", { injected: true })));
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settlements/zero`), settlementDoc("zero", { amount: 0 })));

    const snapshotPath = `households/${HOUSEHOLD_ID}/snapshots/rev_1/settlements/snapshot_settlement`;
    await assertSucceeds(setDoc(doc(owner, snapshotPath), settlementDoc("snapshot_settlement", { __order: 1 })));
    await assertFails(updateDoc(doc(owner, snapshotPath), { amount: 6 }));
  });

  it("lets a full rewrite carry over somebody else's settlements, but only exact copies", async () => {
    const at = (revision: string, id: string) => `households/${HOUSEHOLD_ID}/snapshots/${revision}/settlements/${id}`;
    const theirs = (index: number, overrides: Record<string, unknown> = {}) =>
      settlementDoc(`theirs_${index}`, { settledByUid: "partner", __order: 1_000 + index, ...overrides });
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), `households/${HOUSEHOLD_ID}/snapshotManifest/current`), manifest("owner"));
      for (let index = 0; index < 8; index += 1) await setDoc(doc(context.firestore(), at("rev_1", `theirs_${index}`)), theirs(index));
    });
    const owner = environment.authenticatedContext("owner").firestore();
    const outsider = environment.authenticatedContext("outsider").firestore();

    await assertFails(setDoc(doc(owner, at("rev_2", "theirs_0")), theirs(0, { amount: 11 })));
    await assertFails(setDoc(doc(owner, at("rev_2", "theirs_0")), theirs(0, { settledByUid: "somebody" })));
    await assertFails(setDoc(doc(owner, at("rev_2", "theirs_9")), theirs(9)));
    await assertFails(setDoc(doc(owner, at("rev_1", "theirs_9")), theirs(9)));
    await assertFails(setDoc(doc(outsider, at("rev_2", "theirs_0")), theirs(0)));

    // As many as the client puts in one batch.
    const batch = writeBatch(owner);
    for (let index = 0; index < 8; index += 1) batch.set(doc(owner, at("rev_2", `theirs_${index}`)), theirs(index, { __order: index }));
    await assertSucceeds(batch.commit());
  });

  it("permits only the invite-proven user to add itself as a regular member", async () => {
    const joiner = signedIn("joiner", "Joiner", "joiner@example.com");
    const batch = writeBatch(joiner);
    batch.set(doc(joiner, `households/${HOUSEHOLD_ID}/joinRequests/joiner`), {
      uid: "joiner",
      inviteCode: INVITE_CODE,
      createdAt: serverTimestamp(),
    });
    batch.update(doc(joiner, META_PATH), {
      "membersByUid.joiner": {
        role: "member",
        displayName: "Joiner",
        email: "joiner@example.com",
        joinedAt: "2026-07-15T00:01:00.000Z",
      },
      updatedAt: "2026-07-15T00:01:00.000Z",
    });

    await assertSucceeds(batch.commit());
    await assertSucceeds(getDoc(doc(joiner, META_PATH)));
    await assertSucceeds(setDoc(doc(joiner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/transactions/txn_1`), transactionDoc("txn_1")));
    await assertSucceeds(setDoc(doc(joiner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/efficiencyPlans/plan_1`), { id: "plan_1", action: "keep" }));
  });

  it("rejects a wrong invite, privilege escalation, and metadata tampering", async () => {
    const attacker = signedIn("attacker", "Attacker", "attacker@example.com");
    const wrongInvite = writeBatch(attacker);
    wrongInvite.set(doc(attacker, `households/${HOUSEHOLD_ID}/joinRequests/attacker`), {
      uid: "attacker",
      inviteCode: `${HOUSEHOLD_ID}_wrong`,
      createdAt: serverTimestamp(),
    });
    wrongInvite.update(doc(attacker, META_PATH), {
      "membersByUid.attacker": {
        role: "member",
        displayName: "Attacker",
        email: "attacker@example.com",
        joinedAt: "2026-07-15T00:01:00.000Z",
      },
      updatedAt: "2026-07-15T00:01:00.000Z",
    });
    await assertFails(wrongInvite.commit());

    const escalation = writeBatch(attacker);
    escalation.set(doc(attacker, `households/${HOUSEHOLD_ID}/joinRequests/attacker`), {
      uid: "attacker",
      inviteCode: INVITE_CODE,
      createdAt: serverTimestamp(),
    });
    escalation.update(doc(attacker, META_PATH), {
      "membersByUid.attacker": {
        role: "owner",
        displayName: "Attacker",
        email: "attacker@example.com",
        joinedAt: "2026-07-15T00:01:00.000Z",
      },
      updatedAt: "2026-07-15T00:01:00.000Z",
    });
    await assertFails(escalation.commit());
    await assertFails(updateDoc(doc(attacker, META_PATH), { name: "Hijacked" }));
  });

  it("binds self-join identity to verified auth claims and rejects existing-member self-overwrites", async () => {
    const joiner = signedIn("joiner", "Joiner", "joiner@example.com");
    const spoofedJoin = writeBatch(joiner);
    spoofedJoin.set(doc(joiner, `households/${HOUSEHOLD_ID}/joinRequests/joiner`), {
      uid: "joiner",
      inviteCode: INVITE_CODE,
      createdAt: serverTimestamp(),
    });
    spoofedJoin.update(doc(joiner, META_PATH), {
      "membersByUid.joiner": {
        role: "member",
        displayName: "Victim",
        email: "victim@example.com",
        joinedAt: "2026-07-15T00:01:00.000Z",
      },
      updatedAt: "2026-07-15T00:01:00.000Z",
    });
    await assertFails(spoofedJoin.commit());

    const owner = signedIn("owner", "Owner", "owner@example.com");
    const selfDemotion = writeBatch(owner);
    selfDemotion.set(doc(owner, `households/${HOUSEHOLD_ID}/joinRequests/owner`), {
      uid: "owner",
      inviteCode: INVITE_CODE,
      createdAt: serverTimestamp(),
    });
    selfDemotion.update(doc(owner, META_PATH), {
      "membersByUid.owner": {
        role: "member",
        displayName: "Owner",
        email: "owner@example.com",
        joinedAt: "2026-07-15T00:00:00.000Z",
      },
      updatedAt: "2026-07-15T00:01:00.000Z",
    });
    await assertFails(selfDemotion.commit());
  });

  it("allows a verified creator to make only its own matching discovery link", async () => {
    const creator = signedIn("creator", "Creator", "creator@example.com");
    const newHouseholdId = "hh_created123";
    const createdAt = "2026-07-15T00:00:00.000Z";
    const batch = writeBatch(creator);
    batch.set(doc(creator, `households/${newHouseholdId}/meta/current`), {
      id: newHouseholdId,
      name: "Created household",
      ownerUid: "creator",
      membersByUid: {
        creator: {
          role: "owner",
          displayName: "Creator",
          email: "creator@example.com",
          joinedAt: createdAt,
        },
      },
      inviteCode: `${newHouseholdId}_invite123`,
      createdAt,
      updatedAt: createdAt,
    });
    batch.set(doc(creator, `users/creator/households/${newHouseholdId}`), {
      householdId: newHouseholdId,
      name: "Created household",
      role: "owner",
      joinedAt: createdAt,
      updatedAt: createdAt,
    });
    await assertSucceeds(batch.commit());

    const owner = environment.authenticatedContext("owner").firestore();
    await assertFails(setDoc(doc(owner, `users/victim/households/${HOUSEHOLD_ID}`), {
      householdId: HOUSEHOLD_ID,
      name: "Rules household",
      role: "member",
      joinedAt: createdAt,
      updatedAt: createdAt,
    }));
  });

  it("lets an owner promote a recovery owner and transfer primary ownership", async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const meta = householdMeta();
      await setDoc(doc(context.firestore(), META_PATH), {
        ...meta,
        membersByUid: {
          ...meta.membersByUid,
          member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
        },
      });
      await setDoc(doc(context.firestore(), `users/member/households/${HOUSEHOLD_ID}`), { householdId: HOUSEHOLD_ID, role: "member" });
    });
    const owner = environment.authenticatedContext("owner").firestore();
    const outsider = environment.authenticatedContext("outsider").firestore();

    const promotion = writeBatch(owner);
    promotion.update(doc(owner, META_PATH), {
      "membersByUid.member.role": "owner",
      ownerUid: "member",
      updatedAt: "2026-07-15T00:02:00.000Z",
    });
    promotion.set(doc(owner, `users/member/households/${HOUSEHOLD_ID}`), {
      householdId: HOUSEHOLD_ID,
      name: "Rules household",
      role: "owner",
      joinedAt: "2026-07-15T00:01:00.000Z",
      updatedAt: "2026-07-15T00:02:00.000Z",
    });
    await assertSucceeds(promotion.commit());
    await assertFails(updateDoc(doc(outsider, META_PATH), { name: "Hijacked" }));
  });

  it("lets a non-primary user leave without changing budget data", async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const meta = householdMeta();
      await setDoc(doc(context.firestore(), META_PATH), {
        ...meta,
        membersByUid: {
          ...meta.membersByUid,
          member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
        },
      });
      await setDoc(doc(context.firestore(), `users/member/households/${HOUSEHOLD_ID}`), { householdId: HOUSEHOLD_ID, role: "member" });
    });
    const member = environment.authenticatedContext("member").firestore();
    const batch = writeBatch(member);
    batch.update(doc(member, META_PATH), {
      "membersByUid.member": deleteField(),
      updatedAt: "2026-07-15T00:03:00.000Z",
    });
    batch.delete(doc(member, `users/member/households/${HOUSEHOLD_ID}`));
    await assertSucceeds(batch.commit());
    await assertFails(getDoc(doc(member, META_PATH)));

    const owner = environment.authenticatedContext("owner").firestore();
    await assertFails(updateDoc(doc(owner, META_PATH), {
      "membersByUid.owner": deleteField(),
      updatedAt: "2026-07-15T00:04:00.000Z",
    }));
  });

  it("lets an owner revoke access and delete the target discovery link", async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const meta = householdMeta();
      await setDoc(doc(context.firestore(), META_PATH), {
        ...meta,
        membersByUid: {
          ...meta.membersByUid,
          member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
        },
      });
      await setDoc(doc(context.firestore(), `users/member/households/${HOUSEHOLD_ID}`), { householdId: HOUSEHOLD_ID, role: "member" });
    });
    const owner = environment.authenticatedContext("owner").firestore();
    const batch = writeBatch(owner);
    batch.update(doc(owner, META_PATH), {
      "membersByUid.member": deleteField(),
      inviteCode: `${HOUSEHOLD_ID}_rotated`,
      updatedAt: "2026-07-15T00:05:00.000Z",
    });
    batch.delete(doc(owner, `users/member/households/${HOUSEHOLD_ID}`));
    await assertSucceeds(batch.commit());

    const member = environment.authenticatedContext("member").firestore();
    await assertFails(getDoc(doc(member, META_PATH)));
    const deletedLink = await assertSucceeds(getDoc(doc(member, `users/member/households/${HOUSEHOLD_ID}`)));
    expect(deletedLink.exists()).toBe(false);
  });

  it("pins the snapshot manifest shape and stamps the writer as author", async () => {
    const owner = environment.authenticatedContext("owner").firestore();
    const manifestRef = doc(owner, `households/${HOUSEHOLD_ID}/snapshotManifest/current`);
    const wellFormed = manifest("owner");

    await assertSucceeds(setDoc(manifestRef, wellFormed));
    // Forged author.
    await assertFails(setDoc(manifestRef, { ...wellFormed, updatedBy: "someone-else" }));
    // Wrong manifest version.
    await assertFails(setDoc(manifestRef, { ...wellFormed, schemaVersion: 2 }));
    // Empty compare-and-swap token.
    await assertFails(setDoc(manifestRef, { ...wellFormed, versionToken: "" }));
    // Unexpected extra field.
    await assertFails(setDoc(manifestRef, { ...wellFormed, injected: true }));
    // The optional list of recent saves, bounded so the marker itself stays small.
    const change = { from: "token_0", to: "token_1", docs: ["transactions/txn_1"] };
    await assertSucceeds(setDoc(manifestRef, { ...wellFormed, changes: [change] }));
    await assertFails(setDoc(manifestRef, { ...wellFormed, changes: "transactions/txn_1" }));
    await assertFails(setDoc(manifestRef, { ...wellFormed, changes: Array.from({ length: 81 }, () => change) }));
  });

  it("lets two members save through the app and pick up only each other's changes", async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const meta = householdMeta();
      await setDoc(doc(context.firestore(), META_PATH), {
        ...meta,
        membersByUid: {
          ...meta.membersByUid,
          member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
        },
      });
    });
    const repositoryFor = (uid: string) => new FirestoreHouseholdRepository(
      environment.authenticatedContext(uid).firestore() as unknown as Firestore, HOUSEHOLD_ID, uid,
    );
    const row = (id: string, date: string): Transaction => ({
      id, date, description: `ROW ${id}`, amount: 100, category: "uncategorized", beneficiary: { type: "unassigned" },
      account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense",
    });
    const start = emptyData();
    start.transactions = Array.from({ length: 600 }, (_, index) => row(`t${index}`, "2026-06-15"));
    start.merchantRules = { SHOP: { category: "food" } as AppData["merchantRules"][string] };

    const owner = repositoryFor("owner");
    const member = repositoryFor("member");
    await owner.save(start);
    let theirs = await member.load();
    expect(theirs.transactions).toHaveLength(600);
    const stop = member.subscribe((data) => { theirs = data; }, (message) => { throw new Error(message); }, { skipInitial: true });

    const next: AppData = {
      ...start,
      transactions: [row("early", "2026-01-02"), ...start.transactions.filter((item) => item.id !== "t5")]
        .map((item) => (item.id === "t9" ? { ...item, category: "food" as const } : item)),
    };
    await owner.save(next);
    await vi.waitFor(() => expect(theirs.transactions[0]?.id).toBe("early"), { timeout: 5_000 });
    expect(theirs.transactions.map((item) => item.id)).toEqual(next.transactions.map((item) => item.id));
    expect(theirs.transactions.find((item) => item.id === "t9")?.category).toBe("food");

    await member.save({ ...theirs, merchantRules: { ...theirs.merchantRules, CAFE: { category: "food" } as AppData["merchantRules"][string] } });
    await expect(owner.save(start)).rejects.toThrow(/changed on another device/);
    const settled = await owner.load();
    expect(Object.keys(settled.merchantRules).sort()).toEqual(["CAFE", "SHOP"]);
    expect(settled).toEqual(await repositoryFor("owner").load());
    stop();

    // A save the server refuses must not be remembered as saved.
    const access = (role: string) => environment.withSecurityRulesDisabled((context) =>
      updateDoc(doc(context.firestore(), META_PATH), { "membersByUid.member.role": role }));
    const latest = await member.load();
    const edited = { ...latest, transactions: latest.transactions.filter((item) => item.id !== "t7") };
    await access("paused");
    await expect(member.save(edited)).rejects.toThrow();
    await access("member");
    expect((await repositoryFor("owner").load()).transactions.some((item) => item.id === "t7")).toBe(true);
    await member.save(edited);
    expect((await repositoryFor("owner").load()).transactions).toEqual(edited.transactions);
  });

  it.each([10, 600])("restores a backup of %i rows with somebody else's settlement, after a reset and into another household", async (count) => {
    const NEW_HOME = "hh_other123";
    const meta = householdMeta();
    const membersByUid = {
      ...meta.membersByUid,
      member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
    };
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), META_PATH), { ...meta, membersByUid });
      await setDoc(doc(context.firestore(), `households/${NEW_HOME}/meta/current`), { ...meta, id: NEW_HOME, inviteCode: `${NEW_HOME}_invite123` });
    });
    const repositoryFor = (uid: string, household = HOUSEHOLD_ID) => new FirestoreHouseholdRepository(
      environment.authenticatedContext(uid).firestore() as unknown as Firestore, household, uid,
    );
    const start = emptyData();
    start.transactions = Array.from({ length: count }, (_, index): Transaction => ({
      id: `t${index}`, date: "2026-06-15", description: `ROW ${index}`, amount: 100, category: "uncategorized", beneficiary: { type: "unassigned" },
      account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense",
    }));
    start.merchantRules = { SHOP: { category: "food" } as AppData["merchantRules"][string] };
    await repositoryFor("owner").save(start);
    const member = repositoryFor("member");
    // One edit can touch every row, and then writes the other person's records out again.
    const seen = await member.load();
    await member.save({ ...seen, transactions: seen.transactions.map((item) => ({ ...item, note: "checked" })) }, seen);
    const theirs = settlementDoc("s_member", { settledByUid: "member" }) as unknown as Settlement;
    await member.appendSettlement(theirs);

    const owner = repositoryFor("owner");
    const backup = await owner.load();
    const restore = async (repository: FirestoreHouseholdRepository, current: AppData, household = HOUSEHOLD_ID) => {
      const settlements = restoredSettlements(backup.settlements, current.settlements, household, "owner");
      await repository.save({ ...backup, settlements });
      const restored = await repositoryFor("owner", household).load();
      expect(restored.transactions).toHaveLength(count);
      expect(Object.keys(restored.merchantRules)).toEqual(["SHOP"]);
      return restored.settlements;
    };
    // While the household still holds it, it stays in the name of whoever recorded it.
    expect(await restore(owner, backup)).toEqual([theirs]);
    await owner.save(emptyData());
    expect((await repositoryFor("owner").load()).settlements).toEqual([]);
    expect(await restore(owner, emptyData())).toEqual([{ ...theirs, settledByUid: "owner" }]);

    const elsewhere = repositoryFor("owner", NEW_HOME);
    await elsewhere.save(emptyData());
    expect(await restore(elsewhere, emptyData(), NEW_HOME)).toEqual([{ ...theirs, householdId: NEW_HOME, settledByUid: "owner" }]);
  });

  it("keeps the packed copy to members, stamped by its writer, and opens the app from it", async () => {
    const owner = environment.authenticatedContext("owner").firestore();
    const stranger = environment.authenticatedContext("stranger").firestore();
    const path = (part: string) => `households/${HOUSEHOLD_ID}/snapshots/rev_1/pack/${part}`;
    const part = { version: "v1", part: 0, parts: 1, data: Bytes.fromUint8Array(new Uint8Array([1, 2, 3])), updatedAt: "2026-12-29T00:00:00.000Z", updatedBy: "owner" };

    await assertSucceeds(setDoc(doc(owner, path("0")), part));
    await assertSucceeds(getDocs(collection(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/pack`)));
    await assertFails(getDocs(collection(stranger, `households/${HOUSEHOLD_ID}/snapshots/rev_1/pack`)));
    await assertFails(getDoc(doc(stranger, path("0"))));
    await assertFails(setDoc(doc(stranger, path("0")), { ...part, updatedBy: "stranger" }));
    await assertFails(deleteDoc(doc(stranger, path("0"))));
    await assertFails(setDoc(doc(owner, path("0")), { ...part, updatedBy: "someone-else" }));
    await assertFails(setDoc(doc(owner, path("1")), part));
    await assertFails(setDoc(doc(owner, path("0")), { ...part, note: "extra" }));
    await assertFails(setDoc(doc(owner, path("0")), { ...part, data: "text" }));
    await assertFails(setDoc(doc(owner, path("0")), { ...part, data: Bytes.fromUint8Array(new Uint8Array(900_001)) }));
    await assertSucceeds(deleteDoc(doc(owner, path("0"))));

    const open = () => new FirestoreHouseholdRepository(
      environment.authenticatedContext("owner").firestore() as unknown as Firestore, HOUSEHOLD_ID, "owner",
    );
    const start = emptyData();
    start.transactions = Array.from({ length: 600 }, (_, index): Transaction => ({
      id: `t${index}`, date: "2026-06-15", description: `CAF\u00c9 ${index}`, amount: 100 + index / 100, category: "uncategorized",
      beneficiary: { type: "unassigned" }, account: "TEST 0001", note: "", source: "imported", direction: "debit", kind: "expense",
    }));
    const first = open();
    await first.save(start);
    const revision = (await getDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshotManifest/current`))).data()!.activeRevision as string;
    const packed = collection(owner, `households/${HOUSEHOLD_ID}/snapshots/${revision}/pack`);
    await vi.waitFor(async () => expect((await getDocs(packed)).size).toBe(1), { timeout: 5_000 });

    // Take a row away behind the app's back: only a device that opened from the packed copy still has it.
    await environment.withSecurityRulesDisabled((context) =>
      deleteDoc(doc(context.firestore(), `households/${HOUSEHOLD_ID}/snapshots/${revision}/transactions/t3`)));
    const edited = await open().load();
    expect(edited.transactions).toHaveLength(600);
    expect(edited.transactions[7]).toEqual(start.transactions[7]);
  });

  it("rejects poison-pill schema versions and oversized documents", async () => {
    const owner = environment.authenticatedContext("owner").firestore();

    // A future version would lock every current client out of the household.
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settings/current`), cloudSettings("owner", 99)));
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1`), cloudSettings("owner", 99)));
    // Within range stays allowed.
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settings/current`), { ...cloudSettings("owner"), showSettlementOnBalance: "no" }));
    await assertSucceeds(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/settings/current`), cloudSettings("owner")));

    const stuffed = { id: "txn_big", ...Object.fromEntries(Array.from({ length: 128 }, (_, index) => [`k${index}`, index])) };
    await assertFails(setDoc(doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/transactions/txn_big`), stuffed));
  });

  it("requires active-revision deletes to advance the manifest and never permits manifest deletion", async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const meta = householdMeta();
      await setDoc(doc(context.firestore(), META_PATH), {
        ...meta,
        membersByUid: {
          ...meta.membersByUid,
          member: { role: "member", displayName: "Member", email: "member@example.com", joinedAt: "2026-07-15T00:01:00.000Z" },
        },
      });
    });
    const owner = environment.authenticatedContext("owner").firestore();
    const manifestRef = doc(owner, `households/${HOUSEHOLD_ID}/snapshotManifest/current`);
    const txnRef = doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1/transactions/txn_1`);
    const rootRef = doc(owner, `households/${HOUSEHOLD_ID}/snapshots/rev_1`);
    await assertSucceeds(setDoc(manifestRef, manifest("owner")));
    await assertSucceeds(setDoc(rootRef, cloudSettings("owner")));
    await assertSucceeds(setDoc(txnRef, transactionDoc("txn_1")));

    const member = environment.authenticatedContext("member").firestore();
    await assertFails(deleteDoc(doc(member, txnRef.path)));
    await assertFails(deleteDoc(doc(member, rootRef.path)));
    await assertFails(deleteDoc(doc(member, manifestRef.path)));
    await assertFails(deleteDoc(manifestRef));

    const deltaSave = writeBatch(member);
    deltaSave.delete(doc(member, txnRef.path));
    deltaSave.set(doc(member, manifestRef.path), manifest("member", "token_2"));
    await assertSucceeds(deltaSave.commit());
  });

  it("allows profile access only to the profile owner", async () => {
    const owner = environment.authenticatedContext("owner").firestore();
    const outsider = environment.authenticatedContext("outsider").firestore();
    const profile = doc(owner, "users/owner/profile/current");

    await assertSucceeds(setDoc(profile, { privacy: true }));
    await assertSucceeds(getDoc(profile));
    await assertFails(getDoc(doc(outsider, "users/owner/profile/current")));
  });
});
