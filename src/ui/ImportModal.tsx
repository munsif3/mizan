import { useMemo, useState } from "react";
import { Check, FileSpreadsheet, Landmark } from "lucide-react";
import type { StatementFailure } from "../app/readStatements";
import type { ConfirmedPeriod, CoverageReview, HeldStatementRows, StatementEvidence } from "../domain/statementEvidence";
import { parsersFor } from "../import/registry";
import type { StatementParser } from "../import/types";
import { assertCsvFile, assertStatementFiles } from "../security/resourceLimits";
import {
  AccountCoverageConfirm,
  type AccountCoverageCandidate,
  type AccountCoverageConfirmation,
} from "./AccountCoverageConfirm";
import { Button, Modal, Tabs } from "./bits";

export interface ImportResult {
  imported: number;
  duplicates: number;
  needsReview: number;
  failures: string[];
  /** Files behind `failures`, so only they are retried. */
  failedFiles?: StatementFailure[];
  /** Accounts brought up to date from a stated statement period, without asking. */
  confirmedCoverage?: ConfirmedPeriod[];
  /** Stated periods that need a person before they count. */
  coverageReview?: CoverageReview[];
  /** Accounts with new rows but no readable period. */
  coverageCandidates?: AccountCoverageCandidate[];
  /** Foreign-currency rows waiting for a rate. */
  held?: HeldStatementRows[];
  /** Printed accounts with rows that match nothing in Settings. */
  unlinkedAccounts?: string[];
  /** Every period read in this sitting. Kept in memory only, for a retry. */
  evidence?: StatementEvidence[];
}

export interface ImportRequest {
  files: File[];
  /** Every password entered per format; each is tried against each file. Never stored. */
  passwords: Record<string, string[]>;
  onProgress: (step: string) => void;
  scopedAccountId?: string;
  earlier?: ImportResult;
}

type ImportMode = "statement" | "csv";

/** The registry id whose password field covers PDFs, reused when mapping one manually. */
const PDF_PARSER_ID = "dfcc-visa-pdf";

function shortDate(date: string): string {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return date;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(parsed));
}

function reviewNote(review: CoverageReview): string {
  const period = `The statement covers ${shortDate(review.start)} to ${shortDate(review.end)}`;
  if (review.reason === "gap") {
    return `${period}, but nothing is confirmed between ${shortDate(review.confirmedThrough)} and ${shortDate(review.start)}. Is a statement missing?`;
  }
  return review.reason === "account"
    ? `${period}, but it may belong to a different account.`
    : `${period}, in a different currency from this account's setting.`;
}

/** One foreign-currency section waiting for the household's own rate. */
function HeldRows({
  group,
  householdCurrency,
  suggestedRate,
  onConfirm,
}: {
  group: HeldStatementRows;
  householdCurrency: string;
  suggestedRate?: number;
  onConfirm: (rate: number) => void;
}) {
  const [rate, setRate] = useState(suggestedRate ? String(suggestedRate) : "");
  const value = Number(rate);
  const count = group.transactions.length;
  return (
    <form
      className="coverage-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (value > 0) onConfirm(value);
      }}
    >
      <div>
        <strong>{count} {group.currency} transaction{count === 1 ? "" : "s"} not added yet</strong>
        <p className="muted">{group.account} doesn&apos;t print what {count === 1 ? "it was" : "they were"} worth in {householdCurrency}. Add the rate you want to use.</p>
      </div>
      <label className="field">
        <span>{householdCurrency} for 1 {group.currency}</span>
        <input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={rate}
          onChange={(event) => setRate(event.target.value)}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={!(value > 0)}>Add at this rate</Button>
    </form>
  );
}

export function ImportModal({
  onImport,
  onCsv,
  onMapStatement,
  onReview,
  reviewLabel = "Review queue",
  onConfirmCoverage = () => undefined,
  onUndoCoverage = () => "",
  onImportHeld,
  householdCurrency = "",
  fxRates = {},
  onClose,
  scopedAccountId,
  scopedAccountLabel,
}: {
  onImport: (request: ImportRequest) => Promise<ImportResult>;
  onCsv: (file: File) => void;
  onMapStatement: (file: File, passwords: string[], scopedAccountId?: string) => void;
  onReview: () => void;
  reviewLabel?: string;
  onConfirmCoverage?: (confirmations: AccountCoverageConfirmation[]) => void;
  /** Takes back this sitting's automatic coverage and says what happened. */
  onUndoCoverage?: () => string;
  onImportHeld?: (group: HeldStatementRows, rate: number, earlier: ImportResult) => ImportResult;
  householdCurrency?: string;
  fxRates?: Record<string, number>;
  onClose: () => void;
  scopedAccountId?: string;
  scopedAccountLabel?: string;
}) {
  const [mode, setMode] = useState<ImportMode>("statement");
  const [files, setFiles] = useState<File[]>([]);
  const [passwords, setPasswords] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const [undoMessage, setUndoMessage] = useState("");

  // What opened already is in the ledger, so a retry only needs the rest.
  const failedFiles = result?.failedFiles ?? [];
  const pendingFiles = failedFiles.length ? failedFiles.map((failure) => failure.file) : files;

  function chooseFiles(selected: File[]) {
    setResult(null);
    setUndoMessage("");
    setSelectionError("");
    try {
      if (mode === "csv") {
        const csv = selected.find((file) => /\.csv$/i.test(file.name));
        if (csv) {
          assertCsvFile(csv);
          onCsv(csv);
        }
        return;
      }
      const statements = selected.filter((file) => /\.(html?|pdf)$/i.test(file.name));
      assertStatementFiles(statements);
      setFiles(statements);
    } catch (error) {
      setFiles([]);
      setSelectionError((error as Error).message);
    }
  }

  const neededParsers = useMemo(() => {
    const byId = new Map<string, { parser: StatementParser; fileCount: number }>();
    for (const file of files) {
      const [parser] = parsersFor(file);
      if (parser) byId.set(parser.id, { parser, fileCount: (byId.get(parser.id)?.fileCount ?? 0) + 1 });
    }
    return [...byId.values()];
  }, [files]);

  function setPassword(parserId: string, index: number, value: string) {
    setPasswords((previous) => {
      const entered = previous[parserId]?.length ? [...previous[parserId]] : [""];
      entered[index] = value;
      return { ...previous, [parserId]: entered };
    });
  }

  // Every PDF reaches a parser (the registry dispatches by extension), so an
  // unrecognized layout shows up as a failed import rather than an unmatched
  // file. Offer manual column mapping only once the verified parser has had its
  // shot and failed on the *format* — a wrong password is not a format problem,
  // and reading the table needs the right password just the same.
  const mappablePdfs = failedFiles.filter((failure) => failure.reason === "format" && /\.pdf$/i.test(failure.file.name));

  async function run() {
    if (!pendingFiles.length) return;
    setUndoMessage("");
    setBusy("Reading statements");
    try {
      setResult(await onImport({
        files: pendingFiles,
        passwords,
        onProgress: setBusy,
        scopedAccountId,
        ...(result ? { earlier: result } : {}),
      }));
    } finally {
      setBusy("");
    }
  }

  const reviewCandidates: AccountCoverageCandidate[] = [
    ...(result?.coverageReview ?? []).map((review) => ({
      accountId: review.accountId,
      label: review.label,
      suggestedThroughDate: review.end,
      note: reviewNote(review),
    })),
    ...(result?.coverageCandidates ?? []),
  ];
  const confirmedCoverage = result?.confirmedCoverage ?? [];

  return (
    <Modal title="Import" onClose={() => !busy && onClose()}>
      <div className="import-flow">
        <Tabs
          idPrefix="import"
          label="Import type"
          className="import-choice"
          value={mode}
          items={[
            {
              id: "statement",
              panelId: "import-panel-statement",
              label: <><Landmark size={18} aria-hidden="true" />Bank statement</>,
            },
            {
              id: "csv",
              panelId: "import-panel-csv",
              label: <><FileSpreadsheet size={18} aria-hidden="true" />CSV export</>,
            },
          ]}
          onChange={(nextMode) => {
            setMode(nextMode);
            setFiles([]);
            setResult(null);
            setUndoMessage("");
            setSelectionError("");
          }}
        />

        {scopedAccountLabel && (
          <p className="import-scope" role="status">Importing statement activity for <strong>{scopedAccountLabel}</strong>.</p>
        )}

        <label
          className="dropzone"
          id={`import-panel-${mode}`}
          role="tabpanel"
          aria-labelledby={`import-tab-${mode}`}
        >
          <input
            type="file"
            accept={mode === "csv" ? ".csv" : ".html,.htm,.pdf"}
            multiple={mode === "statement"}
            onChange={(event) => chooseFiles(Array.from(event.target.files ?? []))}
          />
          <strong>
            {files.length
              ? `${files.length} file${files.length === 1 ? "" : "s"} selected`
              : mode === "csv"
                ? "Choose a CSV export"
                : "Choose HTML or PDF statements"}
          </strong>
          <span>
            {files.map((file) => file.name).join(", ") ||
              (mode === "csv" ? "CSV opens a column-mapping step next." : "Duplicates are skipped by date, merchant, amount, and account.")}
          </span>
        </label>

        {selectionError && <p className="notice" role="alert">{selectionError}</p>}

        {neededParsers.map(({ parser, fileCount }) => {
          const entered = passwords[parser.id]?.length ? passwords[parser.id]! : [""];
          return (
            <div className="import-passwords" key={parser.id}>
              {entered.map((value, index) => (
                <label className="field" key={index}>
                  <span>{index === 0 ? parser.passwordLabel : `${parser.passwordLabel} ${index + 1}`}</span>
                  <input
                    type="password"
                    value={value}
                    autoComplete="off"
                    onChange={(event) => setPassword(parser.id, index, event.target.value)}
                    placeholder={parser.passwordPlaceholder}
                  />
                </label>
              ))}
              {fileCount > entered.length && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setPassword(parser.id, entered.length, "")}
                >
                  A file uses a different {parser.passwordLabel}
                </button>
              )}
            </div>
          );
        })}

        <p className="muted">Files and passwords are processed in this browser. Raw bank files are not uploaded by Mizan.</p>

        {result && (
          <div className="import-result" role="status">
            <strong>Imported {result.imported}; skipped {result.duplicates} duplicate{result.duplicates === 1 ? "" : "s"}.</strong>
            {result.needsReview ? <span>{result.needsReview} need review before the month is clean.</span> : <span>No review items from this import.</span>}
            {result.unlinkedAccounts?.length ? (
              <small>Not matched to an account in Settings: {result.unlinkedAccounts.join(", ")}.</small>
            ) : null}
            {result.failures.map((failure) => <small key={failure}>{failure}</small>)}
          </div>
        )}

        {confirmedCoverage.length > 0 && (
          <div className="import-result import-coverage" role="status" aria-label="Accounts brought up to date">
            <ul>
              {confirmedCoverage.map((period) => (
                <li key={period.accountId}>
                  <Check size={15} strokeWidth={3} aria-hidden="true" />
                  <strong>{period.label}</strong>
                  <span>{shortDate(period.start)} to {shortDate(period.end)}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setUndoMessage(onUndoCoverage());
                const undone = new Set(confirmedCoverage.map((period) => period.accountId));
                setResult((current) => current && {
                  ...current,
                  confirmedCoverage: [],
                  // A later retry in this sitting must not quietly redo what was just undone.
                  evidence: [],
                  coverageReview: (current.coverageReview ?? []).filter((review) => !undone.has(review.accountId)),
                });
              }}
            >
              Undo
            </button>
          </div>
        )}
        {undoMessage && <p className="muted" role="status">{undoMessage}</p>}

        {onImportHeld && result?.held?.map((group) => (
          <HeldRows
            key={group.account}
            group={group}
            householdCurrency={householdCurrency}
            suggestedRate={fxRates[group.currency]}
            onConfirm={(rate) => setResult(onImportHeld(group, rate, result))}
          />
        ))}

        {mappablePdfs.length > 0 && (
          <div className="import-result" role="status">
            <strong>No verified parser recognized {mappablePdfs.length === 1 ? "this statement" : "these statements"}.</strong>
            <span>
              Mizan can read the table off the page and let you map its columns, the same way a CSV export works.
              Nothing is imported until you confirm what each column means.
            </span>
            {mappablePdfs.map((failure) => (
              <Button
                key={failure.name}
                variant="secondary"
                disabled={!!busy}
                onClick={() => onMapStatement(failure.file, passwords[PDF_PARSER_ID] ?? [], scopedAccountId)}
              >
                Map {failure.name} myself
              </Button>
            ))}
          </div>
        )}

        {reviewCandidates.length ? (
          <AccountCoverageConfirm
            key={reviewCandidates.map((candidate) => `${candidate.accountId}:${candidate.suggestedThroughDate}`).join("|")}
            candidates={reviewCandidates}
            onConfirm={onConfirmCoverage}
          />
        ) : null}

        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={!!busy}>{result ? "Close" : "Cancel"}</Button>
          {result?.needsReview ? <Button variant="primary" onClick={onReview}>{reviewLabel}</Button> : null}
          {mode === "statement" && (!result || result.failures.length) ? (
            <Button variant="primary" onClick={run} disabled={!pendingFiles.length || !!busy}>
              {busy || (result?.failures.length
                ? failedFiles.length && failedFiles.length < files.length
                  ? `Retry ${failedFiles.length} file${failedFiles.length === 1 ? "" : "s"}`
                  : "Retry import"
                : `Import ${files.length} statement${files.length === 1 ? "" : "s"}`)}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
