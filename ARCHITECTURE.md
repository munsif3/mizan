# Mizan — Architecture

One deterministic system for a household's financial awareness.

## Product principles

1. **Four primary views, no more.** Balance, Sort, Ledger, and Trend are the primary navigation views.
   The Books, Catch up, and monthly close surfaces are pushed workflows from Balance; Settings and import tools
   remain modal or pushed surfaces. Every new feature must fit inside this boundary or it doesn't ship.
2. **Deterministic.** No AI and no hidden financial-data services beyond Firebase Auth and Firestore.
   The app requires Google sign-in before use. Categorization is a rules engine the user teaches
   by categorizing a merchant once; the rule applies forever after.
3. **The statement is the source of truth.** Bank statements and CSV exports are unlocked, parsed,
   and mapped entirely in the browser. Raw files and passwords never leave the device; accepted app
   data is persisted to the active Firestore household.
4. **Informed, not gamified.** Balance answers whether the household is on pace for the
   save-rate target, what needs attention, and what changed. It makes measurement age explicit and
   records a user-specific monthly close. There is no streak: a month nobody closed is not a failure to show.
5. **Core first, optional by activation.** The normal monthly path shows only the next financial
   action. Advanced capabilities such as holdings and efficiency planning stay out of Home and
   Settings until existing data makes them relevant or the user explicitly activates them.

## Engineering decisions (ADR summary)

| # | Decision | Why |
|---|----------|-----|
| 1 | Vite + React + TypeScript (strict), SPA, static build | No server needed — parsing, decryption, and math are all client-side. Static output deploys to any static host. |
| 2 | Pure domain layer (`src/domain`, `src/import`) with Vitest coverage; UI is a thin shell | Money math, rule matching, dedupe, statement parsing, decryption, and settlement are the parts that must never silently break. They are pure functions with tests. UI components contain no arithmetic. |
| 3 | WebCrypto instead of a CDN-loaded crypto library | Runtime CDN fetches are non-deterministic and offline-hostile. NTB's scheme (PBKDF2-SHA1, 15k iterations, 128-bit + AES-128-CBC) is natively supported by `crypto.subtle`. Equivalence is proven by a test that encrypts a fixture with crypto-js (dev dependency only) and decrypts it with our WebCrypto code. |
| 4 | Storage behind a repository seam (`src/storage`) with a versioned schema and migrator | Firestore household collections are the source of truth for all `AppData`. Browser `localStorage` is read only as a one-time legacy migration source and for non-financial convenience state. An opt-in encrypted copy is the one exception (ADR #63). |
| 5 | Rules engine instead of AI categorization | Deterministic matching: exact merchant match wins, else the *longest* matching substring rule (ties broken alphabetically). Unknown purpose or beneficiary lands in Review; confirming there creates a merchant-wide rule, while a ledger-only mixed-use override is locked to one row. |
| 6 | No personal figures or identities in source | The app ships empty and generic. On first run, onboarding collects members, currency, and incomes; real figures live only in stored data. Legacy member data migrates in (see schema note). |
| 7 | Splits stored on the transaction (`txn.split`), not a parallel map | One concept fewer; no orphaned split entries when a transaction is deleted. |
| 8 | `pdfjs-dist` bundled as a regular dependency (not CDN-loaded), for PDF statement support | PDF.js's `getDocument({ password })` opens password-protected PDFs directly. The worker ships as a local build asset (imported via Vite's `?url`), so statement parsing does not fetch a runtime CDN script. The "legacy" build is used so the same import works under both a real browser and Vitest/jsdom. |
| 9 | Per-bank statement parsers behind a small registry (`src/import/registry.ts`) | Each bank/format is a `StatementParser` plugin (`canHandle`, `parse`, its own password label) in its own file; the registry dispatches by file extension. Adding a bank means adding one file. When one bank has multiple formats sharing an extension, the plugin decrypts once and dispatches on a content marker (see `ntbHtml.ts`). |
| 10 | NTB statement tables are rendered client-side from embedded page data | Both NTB formats ship an empty `<tbody>` filled by a JS variable at load time. Parsers extract that variable directly (JSON via balanced-bracket scanning for the card statement; targeted per-key regexes for the savings/current statement) rather than `eval`/`Function` on statement content, which would be a code-injection surface. |
| 11 | `Transaction.direction` + `Transaction.kind` | `direction` is the raw bank sign, kept for display and dedupe. `kind` (movement type) — not `direction` — decides spend: `isSpend` is kind-based, so account hops, lending, repayments, investments, and plain credits stay out of every spend/save-rate figure. Income resolves from expected portions and monthly confirmations, not statement credits. |
| 12 | No generic/speculative HTML-table fallback parser | A generic heuristic risks *silently* parsing a wrong format into plausible-but-wrong transactions — worse for financial data than a loud "not a format Mizan recognizes yet" error. Each bank/format gets a parser verified against a real statement, or the import fails clearly. Generic CSV is the escape hatch, but it's explicit and user-mapped, never guessed silently. |
| 13 | Generic CSV import is a separate route, not a `StatementParser` | CSV needs an interactive column-mapping step (which columns, date order, sign convention), which doesn't fit the file-in / transactions-out parser contract. It lives in `src/import/csv.ts` + `src/import/csvMap.ts` with its own modal; mappings are remembered per layout signature in `settings.csvPresets`. |
| 14 | N-member household with independent beneficiaries | Members are a list in settings (`Member { id, name, color, portions }`), not a hardcoded pair. `CategoryKey` records purpose only; `SpendBeneficiary` separately records Household, one member, or Unassigned, so “what,” “for whom,” and paying account never overwrite one another. |
| 15 | Fair-split settlement, computed in `summary.ts` | Member beneficiary spend is that member's responsibility; Household beneficiary spend is divided equally. Paying-account ownership and confirmed contribution evidence determine who fronted it, so cross-paid personal costs are repaid directly. Fixed commitments stay forecast-only because they contain no payer evidence. |
| 16 | Currency/locale through one domain seam | `normalizeCurrency`, `resolveIncomeCurrency`, and `formatMoney` centralize ISO normalization, native-income resolution, conversion evidence, and locale-aware display. Income rows use their received currency while household totals remain in the household currency. No currency is assumed; onboarding requires one. |
| 17 | Movement `kind` as the single spend seam | Spend/non-spend is defined once in `SPEND_KINDS`/`isSpend` (`summary.ts`); every money sum, category total, review-queue entry, and member settlement inherits it. Migration defaults `kind` from `direction` (debit → `expense`, credit → `account_credit`), so v5 data carries forward with no math change. |
| 18 | Counterparties are tag-only | `money_lent` / `repayment_received` / `gift_or_handout` carry a `counterpartyId` label surfaced via the movement filter, but Mizan computes no per-person "who owes me" ledger — that would be a fourth screen (principle #1). |
| 19 | Custom categories via `custom:<id>` keys | User-defined buckets live in `settings.customCategories` and are resolved by `categoryInfo`/`categoryOptions` alongside fixed and personal keys, so the taxonomy stays one member-aware lookup. |
| 20 | Internal-transfer detection is a durable suggestion | `detectTransferCandidates` (`transfers.ts`) deterministically pairs same-amount debit/credit legs between registered household accounts across the entire stored ledger, including when the counterpart arrives in a later statement import. Descriptions rank ambiguous matches rather than blocking them. Confirmation stores a mutual transaction link; rejection stores the rejected counterpart, so neither decision is repeatedly suggested. No silent reclassification (principle #2). |
| 21 | Bank parsers load on demand | The everyday dashboard does not download PDF.js or bank-specific parsing code. The parser registry exposes lightweight descriptors and dynamically imports the selected implementation only after a statement file is chosen. |
| 22 | One household currency, explicit FX normalization | `Transaction.amount` is the household-currency ledger value. A bank row whose description explicitly states a foreign amount and rate (for example `USD 1900 @332`) is normalized to that converted value and keeps an audit note; already-converted rows keep their booked amount. This avoids silently presenting USD 1,900 as LKR 1,900 without turning Mizan into a multi-currency portfolio ledger. |
| 23 | Merchant defaults and one-row overrides are distinct | Review-queue decisions create merchant-wide purpose + beneficiary rules. A ledger edit is a `classificationLocked` one-row override, so later rule reapplication cannot silently replace an intentional mixed-use classification. |
| 24 | Household reset preserves the household shell | The active household owner can replace all `AppData` collections with `emptyData()` after typing `RESET`. Authentication, `meta/current`, invite/member access, the active-household selection, and privacy preference remain; onboarding starts again. The reset is serialized after queued saves so stale autosave data cannot repopulate the household. |
| 25 | Income portions resolve through one pure seam | Each member can have several expected deposits with currency, tax treatment, and an arrival window. `resolveMonthIncome` converts expectations, applies tax, prefers household-currency monthly receipts, and supplies Home and History so UI code performs no finance arithmetic. |
| 26 | Income reconciliation is a suggestion; the link is provenance | `detectIncomeCandidates` proposes an unlinked registered-account credit within an FX-aware tolerance and the portion's arrival window. Foreign-account credits match in their native currency. Confirmation retains the received amount/currency/rate for audit and stores `receipt.amount` in household currency; `transactionId` remains evidence, never a second income source. |
| 27 | Account identity is stable and keeps import provenance | Accounts have a stable id, currency, payer, and explicit beneficiary default (`owner`, `household`, or `review`). Funding owner is a real member, genuinely `joint`, or explicitly `unassigned`; unresolved imports are never mislabeled as joint/unknown. Transactions retain `rawAccount` plus `accountId`; later match rules and label edits can repair rows without losing source text. Account-derived beneficiaries carry provenance so only inferred or unresolved rows are recalculated. |
| 28 | Shared contributions are confirmed statement evidence | A `SharedContribution` links one member's outgoing transfer, the matching credit into another member's account, and explicit allocations across one or more partial loan-recovery debits. Transfer legs stay non-spend and every recovery remains a single spend source; settlement reallocates only the proven amount. Suggestions never create links silently. |
| 29 | Beneficiary precedence is explicit | A locked one-row override wins, then an explicit merchant beneficiary, then the registered account's beneficiary default, then Unassigned. Merchant rules may select `account_default`, so one merchant can stay personal to whichever member card paid while a household merchant overrides every account. |
| 30 | Transaction clearing preserves reusable household setup | The owner may delete every ledger row without rebuilding the household. Transaction-backed contribution records are removed and income-receipt statement links are detached, while accounts, card/bank matching, members, income confirmations, rules, fixed costs, efficiency decisions, categories, presets, settings, household access, and the invite remain. Like a full reset, the clear is serialized after queued saves so stale autosaves cannot restore deleted rows. |
| 31 | Recurring commitment type is separate from purpose and reconciles to evidence | A fixed commitment stores `kind: expense | loan_payment | investment_transfer` independently from `category`. It may also store a first/final month, contractual total, merchant matchers, and an asset link. Matching imported installments replace the planning row for that month instead of double-counting it. `varies` marks a bill whose amount moves, so `amount` is its usual figure and a payment between a quarter and three times that still settles it; a fixed-amount match always wins the row first. A fixed bill paid in the last three days of a month settles the next month when its own month already has a payment, and the ledger row keeps its date. A mixed insurance policy may carry an explicit investment allocation; only the evidenced remainder is spend. Contract/hold totals are metadata and never a second transaction. |
| 32 | One-off income is scheduled and protected by default | An income portion has a monthly or exact-month one-off schedule plus an ordinary/protected budget treatment. Confirmed bonuses count in income, savings, and save rate, while protected amounts do not expand target spend or daily allowance. A combined salary-and-bonus credit may evidence several atomically saved receipts; the credit remains provenance only and is never counted again. |
| 33 | Efficiency advice is derived; household decisions are stored | `computeEfficiencySnapshot` uses classified recorded spend, beneficiary-aware merchant groups, and completed-month medians to surface explainable opportunities. Only value/action plans and confirmed outcomes persist. Estimates and observed reductions remain counterfactual annotations and never change ledger spend, settlement, savings, or save rate. |
| 34 | One-member households collapse the beneficiary axis | With exactly one member every spend is that member's, so `beneficiaryForAccount` fills the account-default (lowest) tier with the sole member, keeping `account_default` provenance so it recalculates if a second member joins. `migrate` and `transitionMembers` backfill existing unlocked-unassigned spend through `applySoloBeneficiaryDefaults`; Home hides the settlement, member-statement, and funding-reconciliation panels and reduces the "who spent what" matrix to purpose x total; Transactions and the manual entry drop the "for whom" field and filters. Settlement already nets to zero for one member. Two-plus-member behavior is unchanged, and an explicit or locked classification always wins (ADR #29). |
| 35 | Financial participation is effective-dated and archival | `Member.lifecycle` records when participation starts, temporary away intervals, and a permanent left/deceased date. Shared responsibility resolves the participant set on each transaction date; income expectations and fixed-commitment review resolve by month. Permanent departure archives owned accounts from the same date. Transactions, receipts, classifications, and account ownership history are never rewritten. |
| 36 | Freshness is explicit per-account evidence | An active account may store a user-confirmed `coverage` date and audit fields. A period the statement prints is evidence and may confirm coverage (ADR #48). The latest parsed transaction is only a suggestion that needs a separate confirmation; it never stands in for a statement end. Home treats one missing or stale active account as a household freshness gap, while still allowing the monthly close to go ahead with that gap disclosed. |
| 37 | Firestore access is separate from budget identity | `HouseholdMeta.membersByUid` may link an auth user to a `memberId`, but leaving/revoking access does not remove that financial profile. Any owner role can manage recovery; `ownerUid` identifies the primary owner that must exist. Primary ownership must transfer before that user leaves or is revoked, and the UI warns when no second owner exists. |
| 38 | Holdings are assets, not expense categories | `AssetHolding` represents Cash, property, fixed deposits, shares/funds, insurance policies, retirement assets, gold, and other holdings. Investment-transfer transactions contribute cost basis and may link to a recurring commitment. Current value comes only from explicit dated valuations (with explicit FX conversion); Mizan never pretends contributed cash is the holding's current value. The legacy `investments` category key remains stable but is displayed as Investment fees & costs and is used only for actual spend. |
| 39 | Ledger-derived views share one revision index | `ledgerIndexFor` caches indexes by transaction-array revision and validates row references before reuse. Month, commitment, holding, account, and tolerance-safe amount/date lookups feed History, commitments, asset snapshots, and transfer suggestions without repeated whole-ledger scans, while row replacements cannot return stale results. |
| 40 | Review is tiered by what each decision changes | `isSpend` is kind-based and ignores `category` (ADR #17), so an uncategorized row already counts in spend, save rate, and the Home verdict — classifying it changes the breakdown, not the answer. An unassigned beneficiary is different: it changes settlement. `reviewTiers` splits the spend-sorted queue into `mustAsk` (settlement-critical, always asked), `worthAsking` (purpose gaps carrying 80% of *material* spend, floor 3 / ceiling 8), and `tail` (disclosed, never asked). The materiality floor is a fraction of the month's spend and is applied *before* the coverage walk, so answering the asked merchants shrinks the queue toward empty instead of re-targeting 80% of the leftovers forever. Derived only — no stored field, no schema change. |
| 41 | The review badge counts merchants, not rows | One decision teaches one merchant, so `reviewQueueCount` is the number of merchants still being asked about. Counting rows turned a dozen decisions into a three-digit badge for work that cannot change the verdict. `reviewMerchantKey` is shared by the queue, the badge, and the monthly close so they cannot drift, and the month's `unresolvedCount` ignores the tail so untouched crumbs never hold a month open. |
| 42 | A shipped starter dictionary pre-fills, never decides | `merchantSeeds.ts` is a static merchant→category table matched through `matchingKey`, the same longest-substring matcher household rules use (statement text carries branch suffixes — "KEELLS SUPER WATTALA" — and longest-wins lets "UBER EATS" outrank "UBER" without either knowing about the other). It only populates `ReviewItem.suggestedCategory` when the household's own rows suggest nothing, carries `suggestedCategorySource: "seed"` so the card says so out loud, and never writes a rule or touches a transaction. ADR #5 holds: the user still teaches each merchant once — the answer is just already filled in. |
| 43 | Freshness follows each account's statement rhythm | `Account.cadence` (`weekly`/`monthly`/`manual`, optional closing day) replaces a flat `staleAfterDays = 7`. A monthly-statement household was structurally "behind" from day 8 of every month — a false alarm it could do nothing about, which trains the household to ignore the signal. Coverage is now judged against the next expected statement plus a fetch grace. Absent cadence means monthly, so pre-v18 accounts behave correctly with no document rewrite; cadence is chosen, never inferred from history (ADR #36). `dataIsBehind` is the single definition, shared by Home and the efficiency engine so they cannot disagree. |
| 44 | The forecast is dated, never withheld | With no activity there is genuinely nothing to project and Home says so. Stale data is a different case: the number is computable, just based on older evidence. Hiding it behind "Paused" withheld the one figure that brings a drifting household back, exactly when it had drifted — and made catching up feel like a precondition rather than a reward. Home now always shows the projection plus its basis ("Based on activity through …"). Efficiency still withholds *recommendations*, because those are advice to act on rather than a status readout, but it gates on the askable review tiers only — the deliberately unclassified tail must not block trends forever. |
| 45 | An unrecognized statement falls back to mapping, not to a dead end | ADR #12 still holds — nothing is guessed silently — but "loud failure" was the *end* of the road for every bank without a verified parser. `pdfTable.ts` reconstructs a column matrix from positioned PDF text and hands it to the same interactive mapper the CSV route uses (ADR #13), so the user says what each column means and sees the parsed preview before anything is imported. Columns are found by counting how often each horizontal position is covered, not by merging spans: alignment is mixed (dates left, amounts right against a fixed edge) and merging is transitive, so one page-wide banner would otherwise bridge two real columns. The mapping is remembered in `settings.csvPresets` under a signature derived from the column geometry — no schema change — and is offered only after the verified parser fails on *format*, never on a wrong password. |
| 46 | Re-import dedupe preserves statement occurrence counts | Identical rows within one statement can be genuine purchases. `filterNew` imports only the count beyond existing occurrences of each date/merchant/amount/raw-account/direction signature and gives new colliding ids deterministic unused suffixes. Existing rows and ids are untouched. Multi-file imports merge observations by maximum occurrence count before the shared tail so overlapping or twice-selected statements do not inflate spend. No schema change. Without a bank reference, partial-day files containing separate identical purchases cannot be distinguished from overlap; they need a complete statement for that day. |
| 47 | Month completion requires account coverage evidence | Balance and The Books judge the selected calendar month separately from current account freshness. Each account active for any part of the month needs confirmed coverage through month end, or its last active day before archival. Manual accounts are disclosed but do not block; absent account registration is unknown, and current/future months remain in progress. An expected date is the cycle capable of covering the required edge plus the existing five-day fetch grace, labelled approximate; unknown schedules stay unknown. `statementDay` describes a closing day, never an inferred email arrival. Incomplete past months remain provisional without changing ledger totals. Efficiency baselines require household-complete months when accounts are registered; legacy unregistered data retains elapsed-month recorded-spend comparisons without claiming verified coverage. Exposure baselines require complete months for the affected account. Confirmed through-dates retain ADR #36's existing reviewed-through meaning; no new claim of continuous statement-period history is inferred. No schema change. |
| 48 | A stated statement period confirms coverage, with one-tap undo | Asking someone to retype a date the bank printed is work without information. Parsers return `ParsedStatement { transactions, sections }`, where a section is one account with its printed period and currency. `statementEvidence.ts` moves coverage forward only across days a statement states: a gap after the last confirmed day, an ambiguous account match, or a contradicting currency goes to review instead. Overlaps never move coverage back. A payment due date is never read as a period. Undo restores the previous coverage of exactly the accounts this sitting moved and leaves transactions alone. Periods stay in memory for the sitting and are not stored. |
| 49 | Foreign rows wait for the household's own rate | When a statement section is in another currency and prints no household-currency value, its rows and its coverage are held until someone gives a rate. Importing them at face value would put dollars into a rupee ledger; guessing a rate would invent evidence. Dedupe compares the original amount, so re-importing the same file at another rate adds nothing. |
| 50 | One batch may need several passwords | Statements in one household can be locked with different people's details. The import dialog accepts more than one password per format, tries each against each file, and names only the files that stayed locked. Files that opened are not read again on retry. Passwords live in component state until the dialog closes and never reach transactions, settings, notices, or storage. |
| 51 | The close is monthly, and happens in one sitting | Statements arrive monthly, so a weekly routine mostly has nothing new and teaches people to skip it. `monthlyCloseState` picks one month and one stage: upload, questions, read, or closed. It waits quietly until the last account's statement is due rather than asking once per bank, and looks back one extra month only when that month has just become ready. Older months are never nagged about. The questions are the `mustAsk` and `worthAsking` tiers, fixed when the sitting starts so answering one never promotes another. A month may be closed while provisional, and keeps saying so. |
| 52 | Balance asks for one thing | The answer comes first (the scales), then one next step. The accounted-for bar and per-account completeness sit in one closed disclosure, and the ranked backlog lives in The Books. `settings.showSettlementOnBalance` lets a household that does not settle up keep that card off Balance; settlement math is unchanged and stays in The Books. |
| 53 | The Android app is Mizan itself plus one thing a browser cannot do | `android/` opens the published Mizan in a system WebView and adds a reader for bank text messages. There is no second set of screens, no second ledger and no second sign-in. The page talks to the phone through one origin-bound message channel (`src/platform/phone.ts`, `PageBridge.kt`); in an ordinary browser that channel is absent and nothing changes. Google refuses its sign-in page inside apps, so Android's account picker supplies an ID token and Firebase does the rest. |
| 54 | Bank texts are an early view, statements stay the record | Only the listed bank senders are queried. Texts are parsed on the phone in `android/core`, which hands the page amounts, dates, merchants and account endings, never message text. One-time codes, declines, reminders and advertising never become entries; anything else unreadable is counted and shown. A bank can mask one account number two ways (three digits in one kind of text, four in another); the shorter ending is the longer one unless it fits two, or every balance would look like money that moved unannounced (`withKnownEndings`). An account marked as not ours, whose texts a reused number still receives, is dropped on the phone before anything is counted; the mark stays on that phone. Text figures sit beside the recorded figures and are never added to them. Texts enter the ledger only when someone presses "Use its bank texts" for an account with no statement, or says where a withdrawal went; the row carries a `text_` id and its later statement twin is dropped (`withoutTextTwins`). |
| 55 | A balance that moves without a text is the alarm | Many texts state the balance afterwards. When two balances differ by more than the texts between them explain, `PhoneReport.kt` reports a missing movement. Texts arrive swapped, late, twice or several at once, so each is first joined to the one its balance follows on from exactly; the order with the fewest unexplained steps wins, and a stress test holds it to exactly the silent money. The largest one above the person's threshold leads Balance, and the phone raises a notification that hides the amount on the lock screen. A text sent twice counts once: two movements cannot leave the same balance unless that much came back in between. Texts sent together can each print the balance after all of them, so those are read as one step. A charge printed inside a transfer's text is its own movement. The answer ("I know this one" or "I don't") stays on that phone. A bank whose texts print no balance cannot be checked this way, and a movement it never texts about is found only on its statement. |
| 56 | Changing money is not spending it | Cash the household still holds is one cash holding per currency (`cash_<CUR>`), and its ledger rows carry `pocketAmount` (`cashPockets.ts`). The withdrawal that paid for it becomes a transfer; spending is recorded when someone counts what is left, at the average rate really paid, and a loss on changing back is spending too. Paid always equals spent plus returned plus left. Answered cash counts once in the forecast; it never sets the daily pace. Deleting or undoing a row corrects the pocket because nothing else is stored. Cash spending has no paying account, so it does not enter who-owes-whom. |
| 57 | An announced change takes back only itself | The message that announces a cash answer or added bank texts offers Undo for 30 seconds. It restores only the rows, holdings and account that action touched (`ledgerChange.ts`), so a cloud sync or an unrelated edit in between is safe. Starting an import ends the offer, because an import skips rows it already knows. "Undo last" in Sort is unchanged: it still restores a whole snapshot and is cleared by a remote change. |
| 58 | A full rewrite may copy somebody else's settlement | Settlements can only be created by the person recording them, but a save of more than 450 rows rewrites the household into a new revision, settlements included, so one member's settlement blocked the other's large saves. `firestore.rules` now accepts such a copy when it matches the active revision in every field but its order. Each copy costs a lookup and Firebase allows 20 per batch, so the client writes settlements eight at a time. |
| 59 | The look comes from the app icon, and the words decide the layout | Navy slab, gold beam, teal for saved, orange for promised; one typeface (Instrument Sans), panels told apart by colour instead of borders, and green, amber and red kept for meaning. All of it is tokens, in light and dark. Android enlarges text without telling media queries, and lengths in `em` keep their old size, so nothing relies on a breakpoint or a text-sized box to fit: rows wrap when their longest word no longer fits (`min-width: min-content`), and `check:styles` rejects heights set in `em`. Only the big display figures are capped to the screen width, through `--ql-text-scale`, which the app measures at start. The browser journey "fits every screen width" scales text the way Android does, up to its 200% maximum, from 320 to 1280 px and fails on anything off screen, cut off or past its box. A running month is labelled "on pace to save", because it is a forecast. |
| 60 | A refused security check is not a lost household | Firestore reports a failed App Check and a removed membership with the same words, so Mizan asks App Check which it was. When the device was refused, the household stays on screen, a red notice says changes are not being saved, and the button reloads the page: after one refusal the library stops asking for a day, but only in memory. Only a refusal by the household itself closes it. |
| 61 | An edit costs what it changed, not the size of the ledger | Firestore bills every document read and written, and its free tier is a daily allowance. The repository keeps the last confirmed copy in memory and compares a save against that; the version check in the same transaction proves the copy is still current. Stored positions are kept and new rows go between them, so an early row does not rewrite the later ones. The manifest names the documents of recent saves (`changes`, at most 80 saves and 600 documents), and another device fetches only those. When the list cannot vouch for every change, the device reads the whole revision as before. `syncPlan.ts` holds the rules; `householdSync.test.ts` counts the reads and writes. |
| 62 | Opening reads a packed copy, not every row | A cold open used to bill one read per document, so a year of statements could spend the free daily allowance in about twenty opens. Each revision now carries a gzip copy of its documents in `pack/{part}` (`snapshotPack.ts`), stamped with the save it was made from. Opening reads the manifest, the copy, the settings and the settlements, then applies the saves the manifest names since that stamp. The documents stay the truth: a copy that is missing, damaged, incomplete or older than the change list is ignored, every document is read as before, and a new copy is written. The copy is refreshed after a full read, a full rewrite, or once it trails by 150 documents or 40 saves, and only for households over 100 documents. Settlements are never taken from it, because a member could then rewrite evidence. The copy is sent outside the save queue and in a transaction, because a plain batch is retried for ever while offline or out of allowance; a refusal only costs reads. When Firestore refuses a save, Mizan says the change is only on this page, why, and when the allowance returns. |
| 63 | An offline copy, off by default, locked by the device | Firestore stays the only authority. A device may keep one encrypted copy of the household (`src/storage/deviceCopy.ts`): the last state the cloud confirmed, and the edits it has not. Firestore's own offline storage was rejected because it is plain text and its queued writes overwrite newer ones; SQLite was rejected because a ledger of this size is one 73 KB file that opens in milliseconds. The copy is AES-256-GCM under a random key. That key is sealed by Android Keystore and released once per fingerprint or PIN (`DeviceLock.kt`), or by a passkey's PRF output (Windows Hello), or by four generated words (64 bits, PBKDF2-SHA256, 600,000 rounds). Copy and key are both bound to the signed-in person, so parts cannot be swapped. The invite code is left out. Only one tab may hold a copy open. Mizan locks after ten minutes unused by reloading, erases the copy on sign-out, on lost access and when a lock is given up, and refuses to sign out while an edit exists only here. **Limits:** it protects a copy at rest, not a device already unlocked and compromised. Someone at an unlocked computer can delete the copy and use the saved Google sign-in, as they could before. Putting back an older copy is not detected; its edits are combined or questioned like any others. |
| 64 | Edits name the state they began from | Any `AppData` the repository handed out or saved is a token for a confirmed state. `save(data, basis)` refuses when `basis` is not the newest one, and `combine` puts the two sets of changes together record by record and setting by setting (`combineEdits.ts`). Two linked transfers count as one record. Only a record both sides changed is shown to the person, with both versions; everything else is already combined whichever they pick. An edit is unsent exactly while the page differs from its basis, so there is no queue to corrupt. Retries wait 30 seconds, doubling to 15 minutes, so a spent allowance is not spent on asking. Settlements and monthly closes are evidence, so they are written at once or refused, never queued. Rollback needs no migration: the cloud documents are unchanged and an older client simply ignores the copy. |
| 65 | The service worker stores whole versions | A version used to be cached one opened screen at a time, so an unopened screen was missing offline, and publishing broke tabs still open on the old one. The build now lists its files in `sw.js` (`scripts/offline-files.mjs`). A version is stored completely or not at all, files whose names carry a fingerprint are taken from the previous version, and that version is kept for open tabs. Stored files match whatever `Vary` says: a stored script that does not match leaves a blank page. App Check loads reCAPTCHA once and never tries again, so `securityScript.ts` repeats it, or a Mizan opened offline would stay offline. |
| 66 | No verdict while the missing answers could change it | `readPromise` (`promise.ts`) compares what was saved with what was promised, then asks whether the gaps are big enough to matter. Unsorted payments may turn out to be transfers, and pay that arrived for someone with no income set up is not counted, so both can only improve the month: "ahead" always holds, and "short" holds only while the best case is still short. In between, Balance, Trend and the monthly close say "Not known yet" and link to what is missing, and Trend leaves the month out of its average. A partner with no pay is never flagged unless money arrived for them. Every recorded total stays as it was. |
| 67 | A one-time undertaking stands apart from the promise | A custom category can be marked `apart`, for work on a house for example. Its spending stays in the ledger, The Books and who-owes-whom, but not in the forecast, the save rate, Trend or efficiency comparisons. A credit given for it carries the same category, so it is never offered as pay, and Balance and Trend show paid, given, and what the household paid itself. An older open tab does not know the mark and can drop it when it saves, so mark a category after every device has the new version. |
| 68 | Weeks without a text are one total, not one payment | When texts stop for a while, the next one shows the whole change since. `phoneQuestions` first looks for one ledger row of that size, then for the rows that add up to it to the cent: every row between the two texts, plus any mix of those dated on the two edge days. Nearer guesses are not accepted, because one round amount from another day can stand in for a missing payment. A gap longer than a week that still does not add up is worded as a total. The notification comes from the phone, which does not know the ledger, so it can still name such a gap. |

## Data model (schema v20)

```
AppData
├── schemaVersion: 20
├── transactions: Transaction[]   { id, date, description, amount, category, beneficiary, beneficiarySource?, classificationLocked?, account, accountId?, rawAccount?, note, source, direction, kind, counterpartyId?, holdingId?, commitmentId?, investmentAmount?, pocketAmount?, linkedTransferId?, rejectedTransferIds?, split? }
├── sharedContributions: SharedContribution[] { id, allocations: { expenseTransactionId, amount }[], transferDebitTransactionId, transferCreditTransactionId, contributorMemberId, amount }
├── settlements: Settlement[] { id, householdId, month, fromMemberId, toMemberId, amount, settledAt, settledByUid }
├── merchantRules: { CLEANED_MERCHANT: { category, beneficiary | account_default, kind, counterpartyId?, holdingId? } }
├── accounts: Account[]           { id, label, currency, owner, beneficiaryDefault, activeFrom?, inactiveFrom?, coverage?, cadence?, match[] }
├── fixedCosts: FixedCost[]       { id, label, amount, kind, category, beneficiary, from?, until?, totalAmount?, merchantMatch?, holdingId?, investmentAmount?, varies? }
├── assetHoldings: AssetHolding[] { id, label, type, currency, owner, status, institution?, linkedAccountId?, openedOn?, maturityOn?, valuations[] }
├── incomeReceipts: IncomeReceipt[] { id, month, memberId, portionId, amount, receivedAmount?, receivedCurrency?, fxRate?, currencyReview?, date?, transactionId?, label?, taxRate?, taxWithheld?, budgetTreatment? }
├── efficiencyPlans: EfficiencyPlan[] { id, subject, value, action, effort, state, baseline, targetMonthlySavings, targetMonth?, revisitAfterMonth?, outcome? }
└── settings:
    ├── members: Member[]         { id, name, color, lifecycle?: { activeFrom?, inactiveFrom?, inactiveReason?, awayPeriods[] }, portions: IncomePortion[] { schedule: monthly | one_off(YYYY-MM), budgetTreatment: ordinary | protected } }
    ├── fxRates: { [ISO currency]: householdCurrencyPerUnit }
    ├── targetSaveRate: number
    ├── showSettlementOnBalance: boolean   // default true
    ├── currency: string          // ISO 4217, e.g. "USD"
    ├── locale: string            // BCP 47, e.g. "en-US"
    ├── csvPresets: { [headerSignature]: CsvMapping }
    ├── counterparties: Counterparty[]     { id, name }
    └── customCategories: CustomCategory[] { id, label, color, apart? }
```

Schema v7 replaces the old scalar `Member.income` with `Member.portions: IncomePortion[]`.
Each portion stores the expected deposit, its currency, tax rate/treatment, schedule, budget treatment,
and an optional arrival-day window. One-offs exist only in their scheduled month; an overdue unconfirmed
one-off contributes zero rather than leaving a stale estimate in history. `AppData.incomeReceipts.amount` stores confirmed monthly actuals in the household
currency; foreign confirmations also retain the statement-native received amount/currency and the
rate used. Confirmations snapshot label, tax, and budget treatment so later source edits cannot rewrite
history. `settings.fxRates` converts foreign expected portions for projections and prefills confirmations.

- `category` is purpose only: a fixed key (`housing`, `food`, `utilities`, `transport`,
  `health`, `dining`, `lifestyle`, `family_support`, `investments`, `uncategorized`) or a
  user-defined key `custom:<id>` (resolved against `settings.customCategories`).
- `beneficiary` is `{ type: "household" }`, `{ type: "member", memberId }`, or
  `{ type: "unassigned" }`. The paying member remains derived from registered account ownership
  and confirmed contribution evidence; fixed commitments have no payer evidence.
- `beneficiarySource: "account_default"` marks only concrete beneficiaries inferred from an account policy.
  Account edits may recalculate those rows and unlocked Unassigned rows, but never overwrite an explicit
  Household/member classification. `owner` still means who funded the account; it does not itself mean who consumed the spend.
- `direction` is the raw bank-row sign, `"debit"` (money out) or `"credit"` (money in).
- `amount` is always the value used by the household-currency ledger. Recognizable explicit FX rows are converted from their stated original amount and rate; the original currency/rate remain in the description and audit note.
- `kind` (`MovementKind`) is what decides spend, not `direction`: `expense`,
  `gift_or_handout`, and `loan_payment` count as spend; `internal_transfer`,
  `money_lent`, `repayment_received`, `investment_transfer`, and `account_credit`
  do not (see `SPEND_KINDS` in `src/domain/movements.ts` and `isSpend` in `src/domain/summary.ts`).
- `counterpartyId` tags the other party on `money_lent` / `repayment_received` /
  `gift_or_handout`. Counterparties are a **label only** — Mizan tracks no running
  outstanding balance (deliberate: keeps to three screens).
- `holdingId` links investment evidence to an asset. `investmentAmount` is allowed only when
  policy evidence supports a mixed payment; the remaining amount is spend.
- `pocketAmount` is what a row put into (positive) or took out of (negative) the cash pocket named by
  `holdingId`, in that pocket's currency. `0` on a withdrawal records the answer "it was simply spent".
  It is dropped when the holding is missing, and rows carrying it are left alone by rules, commitments
  and transfer matching.
- `linkedTransferId` is the confirmed opposite statement leg. `rejectedTransferIds` prevents a
  dismissed candidate from returning after another import or reload.
- `Member.lifecycle` defaults to all-time active when absent. Away intervals and permanent inactivity
  are inclusive at `from`/`inactiveFrom`; `resumeOn` is the first participating day after an absence.
- `Account.coverage` is explicit evidence (`throughDate`, confirmer, confirmation timestamp, and source).
  It is independent of the latest transaction because an account may legitimately have no recent activity.
- `Account.cadence` is the statement rhythm (`weekly`, `monthly` with an optional closing `dueDay`, or
  `manual` for accounts with no statement at all). Absent means monthly. Coverage is stale only once the
  next expected statement is overdue past a fetch grace, so a monthly account stays current all month.

## Cloud household model (sync v13)

`AppData` remains the canonical in-app shape. Firestore publishes one active snapshot revision
through a small manifest; each revision keeps the same split-collection layout:

```
households/{householdId}/meta/current  HouseholdMeta
households/{householdId}/joinRequests/{uid}  Short-lived invite proof
households/{householdId}/snapshotManifest/current  { activeRevision, versionToken, ... }
households/{householdId}/snapshots/{revision}  CloudSettings
households/{householdId}/snapshots/{revision}/pack/{part}  Compressed copy for opening; never the authority
households/{householdId}/snapshots/{revision}/transactions/{transactionId}
households/{householdId}/snapshots/{revision}/sharedContributions/{contributionId}
households/{householdId}/snapshots/{revision}/settlements/{settlementId}
households/{householdId}/snapshots/{revision}/accounts/{accountId}
households/{householdId}/snapshots/{revision}/fixedCosts/{fixedCostId}
households/{householdId}/snapshots/{revision}/assetHoldings/{holdingId}
households/{householdId}/snapshots/{revision}/incomeReceipts/{receiptId}
households/{householdId}/snapshots/{revision}/efficiencyPlans/{planId}
households/{householdId}/snapshots/{revision}/members/{memberId}
households/{householdId}/snapshots/{revision}/customCategories/{categoryId}
households/{householdId}/snapshots/{revision}/counterparties/{counterpartyId}
households/{householdId}/snapshots/{revision}/merchantRules/{safeDocId(ruleKey)}
households/{householdId}/snapshots/{revision}/csvPresets/{safeDocId(layoutSignature)}
users/{uid}/households/{householdId}   UserHouseholdLink
users/{uid}/profile/current            UserProfile
households/{householdId}/monthlyCloses/{monthlyCloseId}  Per-user monthly-close progress
households/{householdId}/weeklyCloses/{weeklyCloseId}  Earlier weekly records: readable by their author, never written
```

Normal saves compare with the last confirmed copy and commit the changed documents, settings, and
manifest in one Firestore transaction. Large replacements stage a complete new revision in bounded batches and
publish it only after every batch succeeds, so readers never observe a half-written reset/import.
Every manifest write has a unique `versionToken`; the transaction rejects a stale client even when
two writes share a timestamp. The former root split collections remain read-only migration input
until the first revisioned save.

`changes` in the manifest is optional, so versions can be mixed: an older page ignores it and saves
without it, and a newer page then reloads the whole revision. Positions (`__order`) may be fractional
or negative; both versions sort by number. Going back to the older page therefore needs no data change.
The rules that accept `changes` must be published before the page that writes it. The same holds for
`pack`: an older page ignores the copy and leaves it behind, and a newer page brings it forward from
`changes` or reads every document when it cannot.

Firebase Auth identifies users; household membership controls Firestore access. Roles are `owner`
and `member`; both can read/write household data. Every owner role may manage household metadata,
while `ownerUid` remains the required primary owner. A metadata access entry may carry `memberId` to
link login identity to budget identity without coupling their deletion semantics. Firestore rules enforce
promotion, primary-owner continuity, self-leave, and owner-driven revocation.
`users/{uid}/profile/current` stores non-financial cross-device state such as active
household, privacy mode, last view, and filters.

`App.tsx` shows an authentication gate until Firebase Auth reports a signed-in Google user. After
sign-in, the user must create or join a household before onboarding or dashboard data can be edited.
If a legacy `mizan_v2` or `trackr_v1` browser payload is found, only an explicitly created new
household receives it. Joining or switching never overwrites an existing household, and the browser
financial keys are cleared only after the Firestore save succeeds.

**Migration.** `migrate()` normalizes any known shape into v20; unrelated junk degrades to empty
data, while a newer schema fails loudly so an older client cannot discard unknown fields. Legacy
data (schema v4, or a v1 "trackr" backup) seeds members from ids already present
and pins the previous currency. v5 → v6 adds movement kinds, v6 → v7 adds income portions, v7 → v8
adds stable account identity/currency, v8 → v9 adds shared contributions, v9 → v10 adds multi-expense
contribution allocations, and v10 → v11 repairs foreign-income receipt currency when the evidence is
decisive. v11 → v12 separates purpose from beneficiary across transactions, fixed commitments, and
merchant rules: a valid `personal:<memberId>` becomes `category: "uncategorized"` plus that member,
previously classified shared-purpose categories remain Household, and uncategorized/missing beneficiaries
remain Unassigned. Existing accounts start with `beneficiaryDefault: "review"`; choosing a policy fills only
unlocked Unassigned rows, while explicit Household/member history stays untouched. Split-cloud v4 hydrates
as pre-beneficiary data, v5 round-trips account policies, rule policies, and beneficiary provenance,
v12 → v13 defaults existing fixed commitments to `kind: "expense"`, v13 → v14 defaults income
portions to monthly/ordinary while conservatively snapshotting receipt metadata, v14 → v15 adds an
empty household-shared efficiency-plan list, and v15 → v16 adds optional member/account lifecycle plus
account coverage evidence with legacy members remaining all-time active. v16 → v17 adds asset holdings,
reconciled commitment metadata, explicit unresolved account ownership, and durable transfer decisions. Split-cloud v7 retains scheduled
income and protected-budget semantics; split-cloud v8 round-trips efficiency decisions in their own revisioned
collection, split-cloud v9 carries lifecycle and coverage fields, and split-cloud v10 carries holdings
and reconciled commitments in the revisioned snapshot. v17 → v18 adds optional `Account.cadence`; an
account without one is read as monthly, so no pre-v18 document is rewritten, and split-cloud v11
round-trips the chosen rhythm. The v18 → v19 migration also accepts append-only settlement evidence
and optional statement-arrival metadata. Cloud sync v11 → v12 carries settlements in the revisioned
snapshot; close progress is stored separately per authenticated user and does not alter AppData
or ledger math. v19 → v20 and split-cloud v12 → v13 add `showSettlementOnBalance`, on for every existing
household. The rules pin the settings document's fields and version, so **hosting and rules for v13 must be
deployed together**: an app tab still running v12 cannot save until it reloads.
The migrator preserves statement provenance, movement semantics, contribution evidence, and locked one-row
classifications. Fresh data with no member list triggers onboarding.

History uses confirmed receipts in the month where they were recorded. Monthly sources without receipts
use current expectations; scheduled one-offs use their estimate only before the arrival deadline and zero
after becoming overdue. History annotates one-off and protected amounts explicitly.

## Determinism guarantees

- Same statement/CSV + same ledger/rules/settings ⇒ identical import result. Re-importing
  a complete statement adds no rows; genuine repeats survive through occurrence-count dedupe
  by date|merchant|amount|raw-account|direction signature (ADR #46).
- Imported rows keep their content ids unless an id is already used; new occurrences receive
  deterministic unused suffixes. Existing stored ids and id-less legacy migration rules are unchanged.
- Rule application is order-independent (longest-match-wins, alphabetical tiebreak).
- Settlement is a pure function of the month's transactions and confirmed shared-contribution evidence; `settleUp` is deterministic.
- App access requires Firebase Auth. Financial data is written only to the active Firestore
  household; browser financial payloads are legacy migration inputs, not live storage. The opt-in
  encrypted copy (ADR #63) holds what the cloud last confirmed and edits on their way to it.
- Combining the same two sets of edits gives the same household on every device.

## Module map

```
src/
├── auth/            Firebase Auth wrapper + Google sign-in state
├── domain/          pure, tested: types, income, incomeMatch, categories, movements, assets, commitments, money, dates, rules, merchantSeeds, dedupe, accounts, transfers, contributions, summary, efficiency, accountCoverage, statementEvidence, monthlyClose, phoneTexts, cashPockets, ledgerChange
├── firebase/        Firebase client initialization from Vite env vars
├── household/       household metadata, invite helpers, Firestore repository, combining two people's edits
├── import/          pure-ish, tested: statement parser registry + CSV importer
│   ├── types.ts          StatementParser interface (canHandle, parse, password label)
│   ├── registry.ts       dispatches a statement file to the right parser by extension
│   ├── csv.ts            RFC-4180 CSV parser
│   ├── csvMap.ts         column mapping: inference, header signature, row -> Transaction
│   ├── pdfTable.ts       rebuilds a column matrix from positioned PDF text for unrecognized statements
│   ├── ntbCrypto.ts      generic AES-CBC/PBKDF2 WebCrypto helper
│   ├── ntbHtml.ts        NTB plugin: decrypts once, dispatches by content marker
│   ├── ntbAmexHtml.ts    NTB card statement parser
│   ├── ntbSavingsHtml.ts NTB savings/current statement parser (keeps credit rows)
│   ├── dfccPdf.ts        DFCC password-protected-PDF plugin
│   └── pdfText.ts        pdf.js wrapper: unlock + reconstruct text rows
├── platform/        diagnostics, error boundary, saving files, the device's own lock, and the Android app's message channel
├── security/        encryption and key derivation shared by backups and the offline copy
├── storage/         schema + migration (tested), repository seam, the encrypted offline copy, legacy local migration helpers
└── ui/              thin React components; no business math

android/
├── core/            pure Kotlin, tested: bank text formats, balances, missing movements, the report the page reads
└── app/             the WebView shell, permissions, notifications, sign-in, save and share
```

`tests/fixtures/phone-report.json` is the contract between the two halves: the Kotlin tests must produce it
and the TypeScript tests must read it.

## Adding a bank parser

A verified parser is still the best experience — zero configuration, and it can use bank-specific
structure a generic reader cannot. It is no longer the only way in: a PDF no parser recognizes falls
back to column mapping (ADR #45), so adding a parser is an optimization rather than a prerequisite.

Implement the `StatementParser` interface (`src/import/types.ts`): a `canHandle(file)` predicate, a
`parse(file, password)` that returns `{ transactions, sections }`, and password label/placeholder strings.
Give a section a `start`/`end` only when the statement prints a full period for that account; otherwise leave
it out and Mizan asks (ADR #48). Throw `StatementPasswordError` for a wrong password so only that file is retried. Add it
to the array in `src/import/registry.ts`. Verify it against a real statement with a test fixture
(see the existing `*.test.ts` files). If your bank offers a CSV export, the generic CSV importer may
already cover you — no code needed.

## Adding a bank text format

Add the sender names and patterns to `android/core/.../BankTextReader.kt` with a wholly made-up example in
`BankTextReaderTest.kt`. Never commit a real message, even with the name removed: amounts, places and times
identify people. A pattern that matches part of a message must reject the rest, so a promotion that mentions
an amount never becomes an entry. Anything that sounds like a transaction and matches no pattern must stay
`Unread`, so the page can say so: a movement skipped in silence is worse than a text that could not be read.

## Deferred persistence tranche

The simplicity reset deliberately leaves the Firestore save/read protocol unchanged. A separate,
reviewable persistence tranche may redesign revision manifests, stale-write recovery, and snapshot
read/write batching only after the Core + Optional UX has shipped and its browser journeys are stable.
That tranche must preserve Firestore as the sole authority for live financial data, keep schema v20
and split-cloud v13 readable throughout rollout, define rollback and mixed-client behavior, and pass
emulator-backed conflict, failed-save recovery, and reload-persistence tests before migration.
Its first parts, on the same document layout, are cheaper saves (ADR #61), cheaper opening (ADR #62) and
combining stale edits (ADR #64).
