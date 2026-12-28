import type { StatementSection } from "../domain/statementEvidence";
import type { Transaction } from "../domain/types";

/**
 * What one statement file says. `sections` describes each account the file
 * covers independently of its rows, so an account with no activity still carries
 * its stated period. Section metadata is transient: it is never stored.
 */
export interface ParsedStatement {
  transactions: Transaction[];
  sections: StatementSection[];
}

/** The password did not open the file. Another one may; the format is not in question. */
export class StatementPasswordError extends Error {
  override name = "StatementPasswordError";
}

/** One bank/format's statement handler: detect, unlock, and parse into transactions. */
export interface StatementParser {
  id: string;
  /** shown in the UI, e.g. "NTB Amex (HTML)" */
  label: string;
  /** shown next to this parser's password field, e.g. "DOB password" */
  passwordLabel: string;
  passwordPlaceholder: string;
  /** cheap, synchronous check (extension/light sniff) used to route a file to this parser */
  canHandle(file: File): boolean;
  /**
   * Unlock (if needed) and parse the file. Throws `StatementPasswordError` when
   * the password is the problem, and a descriptive Error on any other failure.
   */
  parse(file: File, password: string): Promise<ParsedStatement>;
}
