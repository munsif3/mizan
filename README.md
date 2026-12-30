# Mizan

A deterministic household finance app. Track spending across the people who share a budget, see who
owes whom, and judge every month against a savings target. Mizan requires Google sign-in and a
Firestore household before any financial data screen is available.

## Why it's different

- **Firestore source of truth.** Financial data is stored in the signed-in household's Firestore
  collections. A device keeps financial data only if someone turns on its encrypted offline copy.
  Otherwise browser storage holds non-financial convenience state and one-time legacy migration.
- **Deterministic.** Categorization is a rules engine you teach once, not a black box. The same input
  always produces the same result.
- **Multi-member settlement.** Add anyone who shares the budget. Mizan splits shared spending fairly
  and shows the minimal set of payments that settles everyone up.
- **Household continuity.** Effective-dated away, left, and deceased states change future income and
  shared responsibility without deleting a person's accounts, receipts, or transaction history.
- **Works solo, too.** A one-member household automatically drops settlement, the member split, and the
  "for whom" question, so an individual gets a clean single-person view without the shared-budget machinery.
- **Bring your own bank.** Import a plain CSV export from any bank with an interactive column mapper,
  use a built-in statement parser, or enter transactions by hand.
- **Household sync.** Sign in with Google to create or join a household so multiple people can share
  the same budget data.
- **Works without the internet, if you ask it to.** Turn it on per device in Settings -> Sync & backup.
  Mizan then opens and takes changes offline, and sends them when the cloud answers. When two people edited
  apart, their changes are combined; Mizan asks only about a record both of them changed.
- **Installable PWA.** Every screen is stored on the device and installs to your home screen.
- **One short sitting a month.** Upload the statements, answer a few questions, read one page. Mizan reads
  the period each supported statement prints and marks the account up to date, with one-tap undo. Balance
  leads with the single next step, and says plainly when there is nothing to do.
- **Explainable efficiency opportunities.** Mizan compares classified recorded spending with completed-month
  baselines, asks the household what is actually valuable, and tracks planned changes without altering ledger math.
- **Cash you changed for a trip.** Say how much foreign cash you got and what paid for it, then count what is
  left when you are back. Only what is gone counts as spending, at the rate you really paid.
- **An Android app that reads bank texts.** See the month before the statements arrive, and get asked about
  money that left an account without a text. Optional; everything else works in a browser.
- **No verdict without the evidence.** While a salary is missing or too much is unsorted, Mizan says "Not known
  yet" and names what to add, instead of telling you a month fell short.
- **One-time work kept apart.** Mark a category such as work on a house as apart from the promise. Mizan shows what
  it cost, what was given towards it, and what you paid yourself.
- **Assets without fake portfolio math.** Track Cash, property, FDs, shares/funds, policies, retirement
  assets, gold, and other holdings. Contributions are cost basis; only dated valuations become current value.

## Screens

- **Balance** - one next step, then what the month saved against its target. Who owes whom can be hidden
  in Settings; the working stays folded away until asked for.
- **Sort** - one-at-a-time review for teaching new merchants their purpose and beneficiary.
- **Ledger** - the full statement-backed ledger with filters and row editing.
- **Trend** - month-by-month save rate and movement.

The Books, Catch up, and monthly close workflows are pushed from Balance; Settings and import tools
remain modal or pushed surfaces rather than additional primary navigation.

## Prerequisites

- Node.js 22.13+ and npm 11.
- Java 21 for the local Firestore emulator.
- Firebase project with Authentication (Google provider) and Cloud Firestore enabled.

## Run

```bash
npm install
npx playwright install chromium
npm run dev        # http://localhost:5173
npm test           # domain, import, migration, and render test suites
npm run test:rules # Firestore authorization suite (requires Java; starts a local emulator)
npm run check      # typecheck, styles, tests, dead-code analysis, and production build
npm run verify     # check + Firestore rules + desktop/mobile browser journeys
npm run build      # typecheck + production build to dist/
```

The browser journeys start their own demo-only Auth and Firestore emulators and
run at desktop/mobile widths in both light and dark modes. They include
keyboard activation, axe checks, reload persistence, and screenshot attachments.

## Google Sign-In & Household Sync

Mizan requires Firebase config for normal app use. Create a Firebase web app with Authentication
(Google provider) and Cloud Firestore, then provide:

```bash
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_APP_ID=...
VITE_FIREBASE_APPCHECK_SITE_KEY=...
```

Production builds initialize Firebase App Check with a score-based reCAPTCHA
Enterprise key before Authentication or Firestore. For local development,
create and register a Firebase App Check debug token, then set
`VITE_FIREBASE_APPCHECK_DEBUG_TOKEN` only in your ignored `.env.local`; never
commit or ship that debug token.

After sign-in, create a household or join one with an invite code. If old browser-local Mizan data is
found, only creating a new household migrates it; joining or switching cannot overwrite an existing
household. The browser financial payload is cleared after the new household save succeeds.

## First Run

After signing in and creating or joining a Firestore household, Mizan walks you through onboarding:

1. **Add your name and monthly take-home** - this creates the first household member and income source.
2. **Pick your currency** - any ISO 4217 code; Mizan derives the display locale from the browser.
3. **Set a savings target** - member colour and the remaining setup defaults are assigned automatically.

You can add other household members and change these details later in Settings. Recurring commitments can reconcile imported monthly payments:
a fixed amount within 1%, or, with "The amount changes each time" ticked, anything from a quarter of the usual figure to three times it.
A fixed bill paid in the last three days of a month counts for the next one when this month already has its payment.
Matching also covers an investment or mixed insurance/investment allocation, without counting a contractual annual
hold as another payment. Assets & investments stores holdings and dated valuations separately from expense
classification. The account registry has one row per card/account, a clear "Paid from" assignment, and match text so
imported statements land on the right account automatically. Settlement
comes from resolved account owners. Member profiles are archived with an effective date rather than deleted once
they have financial history. A temporary absence excludes that person only during the recorded interval.

## Importing Transactions

Open Import and choose files. Everything is processed in your browser.

- **CSV** - an export from any bank. Mizan previews the file and lets you map columns. Your mapping is
  remembered per file layout, so repeat imports are one click.
- **Bank statement parsers** - bundled parsers for encrypted statements. Decryption uses your
  statement password and happens on-device.
- **Manual entry** - add one-off transactions by hand.

Previously imported occurrences are skipped automatically, while genuine identical purchases within a
statement are preserved. Selecting overlapping statements together does not add their shared rows twice.
Without bank reference numbers, partial-day files cannot reliably separate overlap from identical new
purchases; import a complete statement for that day. New merchants land in the review queue; pick a category once
and a rule is created and applied everywhere. After a statement or CSV import, Mizan offers an explicit
per-account coverage confirmation. The suggested date is the latest parsed transaction, so the user can
correct it to the actual statement end; importing activity never silently claims that every account is current.
Transfer suggestions compare the new rows with the full stored ledger, so a matching leg imported from
another statement later can still be confirmed as one internal transfer. Confirmed and rejected pairs persist.
When the sending bank adds a small fee to the amount, the pair is still offered if both banks printed the same
reference; the fee is left out of spending with the transfer. A charge the same merchant gave back in full on the
same account within 60 days is offered as a cancelled charge, so it stops counting as spending.

### Large withdrawals and foreign cash

A large cash withdrawal gets one question on Balance: changed to foreign cash, spent, or still in hand.
Foreign cash shows as a bar of what was spent, changed back and left. You can also start from the manual
entry form with "Changed money into another currency?".

## Android app

The app in `android/` is Mizan in a window of its own, plus permission to read bank text messages. It covers
the Sri Lankan banks listed in `Model.kt`; other banks need a format added (see `ARCHITECTURE.md`).

- Texts are read on the phone, and only those from the listed bank senders. Mizan takes the amount, date,
  merchant and account ending; the message itself goes nowhere.
- What a text says is an early view next to your recorded figures. It reaches your household only when you
  choose to add it, and the statement that arrives later does not add it twice.
- When a balance changes by LKR 4,000 or more and no text explains it, Mizan asks you about it. You can
  change that amount under your bank texts. It stays quiet when your statements already add up to the change.
  A bank whose texts leave out the balance cannot be checked this way.
- A reused phone number can still receive a stranger's bank texts. Mark that account as not yours under your
  bank texts, and the phone leaves it out of everything.

To build it, install JDK 17 or newer and the Android SDK, copy `android/mizan.properties.example` to
`android/mizan.properties`, and fill in the address of your published Mizan. Google sign-in also needs the app's package name and
signing fingerprint registered in the Firebase console, and the web client ID in the same file.

```bash
cd android
./gradlew :core:test :app:lintDebug    # reader tests and Android checks
./gradlew :app:assembleDebug           # opens the emulator-backed copy from `npm run dev:browser`
./gradlew :app:assembleRelease         # opens your published Mizan
```

Google Play restricts apps that read text messages, so this is meant for installing directly on your own phones.

## Household continuity and access

Financial participation and app access are separate controls. Mark a budget member temporarily away,
left, or deceased in Settings -> Household. Their historical rows remain unchanged; shared spending and
expected income follow the effective dates, owned accounts stop matching new transactions after a permanent
departure, and future personal fixed commitments are flagged for reassignment.

Settings -> Sync & backup links each signed-in user to the budget member they represent. Owners can add a
second recovery owner, transfer primary ownership, revoke access, or leave after transferring primary
ownership. Revoking or leaving removes Firestore access but never deletes the corresponding financial profile.
Keep at least two owners: if the sole owner becomes unavailable, the client cannot safely appoint a replacement.

## Data & Privacy

- All financial and financial-adjacent app data is stored in Firestore for signed-in household
  members: transactions, member lifecycle dates, income portions and monthly confirmations, FX rates,
  accounts and coverage confirmations, commitments, asset holdings and valuations, rules, categories, counterparties,
  CSV presets, shared efficiency decisions/outcomes, currency/locale, and target save rate.
- Efficiency recommendations are deterministic and derived from current household data. No financial data is sent
  to an AI or market-comparison service, and estimated or observed reductions never change actual savings figures.
- Browser storage may keep non-financial convenience state such as the last active household and
  privacy toggle; the user profile stores a cloud counterpart for cross-device continuity.
- The offline copy is off until someone turns it on for that device. It is encrypted with AES-256-GCM and
  opens only with the phone's fingerprint or PIN, with Windows Hello or its equivalent, or with four random
  words Mizan makes. The key is never stored beside it. Mizan locks after ten minutes unused, signing out
  erases the copy, and a changed copy does not open. It protects a lost or copied device, not one that is
  already unlocked and running something malicious.
- Raw statement files and passwords are not uploaded by Mizan.
- The Android app never uploads, stores or logs the wording of a text message. Answers about unexplained
  movements and the alert threshold stay on that phone and are left out of Android backups.
- Back up and restore via Settings -> Export encrypted backup / Import backup. New `.mizan` exports
  use PBKDF2-SHA-256 plus AES-256-GCM in the browser and require a 12+ character password. Import
  validates the file and previews record counts before asking to replace the active Firestore household;
  older plaintext Mizan/Trackr JSON remains importable for migration compatibility.
- During setup/testing, the household owner can use Settings -> Sync & backup -> Reset household
  data. The typed-confirmation reset clears all AppData and returns to onboarding while preserving
  the Firestore household, invite, and Google access.
- The service worker stores every file of a version, so all screens open offline, and keeps the previous
  version for tabs still using it. Pages are fetched first and fall back to the stored one after four seconds.
  It never stores financial data.

## Deploy

The build in `dist/` is static files, so it can be hosted on any static host.

A `firebase.json` is included for Firebase Hosting and Firestore rules. The deploy target
(`.firebaserc`) is not committed:

```bash
npm install -g firebase-tools
firebase login
firebase use --add
npm run build
firebase deploy --only hosting,firestore:rules
```

## Roadmap

- Per-record conflict merging beyond the current stale-write rejection and authoritative reload.
- Longer-term income and tax reporting beyond monthly confirmations.
- More built-in bank parsers.

## License

MIT - see [LICENSE](LICENSE).
