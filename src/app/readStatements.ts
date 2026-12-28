import { filterNew } from "../domain/dedupe";
import type { StatementEvidence } from "../domain/statementEvidence";
import type { Account, Transaction } from "../domain/types";
import { parsersFor } from "../import/registry";
import { StatementPasswordError, type ParsedStatement } from "../import/types";
import { assertStatementFiles } from "../security/resourceLimits";

export interface StatementFailure {
  file: File;
  /** Unambiguous on-screen name, even when two selected files share one. */
  name: string;
  message: string;
  reason: "password" | "format";
}

interface StatementBatch {
  transactions: Transaction[];
  evidence: StatementEvidence[];
  failures: StatementFailure[];
  /** Rows two files in this batch both contain, counted once. */
  overlappingRows: number;
}

/** "may.html" and "may (2).html" for two different files that arrived with the same name. */
function statementFileNames(files: readonly File[]): Map<File, string> {
  const seen = new Map<string, number>();
  return new Map(files.map((file) => {
    const count = (seen.get(file.name) ?? 0) + 1;
    seen.set(file.name, count);
    return [file, count === 1 ? file.name : file.name.replace(/(\.[^.]*)?$/, ` (${count})$1`)];
  }));
}

/**
 * Try each password entered for this format until one opens the file, so one
 * batch can hold statements belonging to different people without anyone saying
 * which file is whose.
 */
export async function openWithAny<T>(
  passwords: readonly string[],
  open: (password: string) => Promise<T>,
): Promise<T> {
  const candidates = [...new Set(passwords.map((password) => password.trim()).filter(Boolean))];
  if (candidates.length < 2) return open(candidates[0] ?? "");
  for (const password of candidates) {
    try {
      return await open(password);
    } catch (error) {
      if (!(error instanceof StatementPasswordError)) throw error;
    }
  }
  throw new StatementPasswordError(`None of the ${candidates.length} passwords opened this file.`);
}

/**
 * An import started from one account may only claim the whole file when the file
 * describes one account. A consolidated statement keeps its own sections, so one
 * card's rows and period never land on another.
 */
function scopeStatement(statement: ParsedStatement, account: Account | undefined): ParsedStatement & { evidence: StatementEvidence[] } {
  if (!account || statement.sections.length > 1) return { ...statement, evidence: statement.sections };
  return {
    ...statement,
    transactions: statement.transactions.map((transaction) => ({
      ...transaction,
      account: account.label,
      accountId: account.id,
      rawAccount: transaction.rawAccount ?? transaction.account,
    })),
    evidence: statement.sections.map((section) => ({ ...section, scopedAccountId: account.id })),
  };
}

export async function readStatements(
  files: File[],
  passwords: Record<string, string[]>,
  onProgress: (step: string) => void,
  scopedAccount?: Account,
): Promise<StatementBatch> {
  assertStatementFiles(files);
  const names = statementFileNames(files);
  const batch: StatementBatch = { transactions: [], evidence: [], failures: [], overlappingRows: 0 };
  for (const file of files) {
    const name = names.get(file)!;
    try {
      const [parser] = parsersFor(file);
      if (!parser) throw new Error("Unrecognized statement format.");
      onProgress(`Parsing ${name}`);
      const parsed = await openWithAny(passwords[parser.id] ?? [], (password) => parser.parse(file, password));
      const statement = scopeStatement(parsed, scopedAccount);
      // Merge files by occurrence count before the shared import tail. Two
      // overlapping statements observe the same purchases, not extra ones.
      const additions = filterNew(batch.transactions, statement.transactions);
      batch.overlappingRows += statement.transactions.length - additions.length;
      batch.transactions.push(...additions);
      batch.evidence.push(...statement.evidence);
    } catch (error) {
      batch.failures.push({
        file,
        name,
        message: (error as Error).message,
        reason: error instanceof StatementPasswordError ? "password" : "format",
      });
    }
  }
  return batch;
}
