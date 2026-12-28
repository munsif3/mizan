import { toISODate } from "../domain/dates";
import { parseAmount } from "../domain/money";
import type { Transaction } from "../domain/types";
import { makeImportedTransaction } from "./importedTransaction";
import { extractLines, withPdf, type PdfLine } from "./pdfText";
import type { ParsedStatement, StatementParser } from "./types";

const DATE_CELL = /^\d{2}\/\d{2}\/\d{4}$/;
const STOP_WORD = /^(sub\s*total|total|opening balance|closing balance)/i;
// Verified against a real statement: consecutive transaction rows sit ~14-15
// PDF-space units apart; a genuine wrapped-description continuation line sits
// closer (~9) beneath its parent. A page footer/disclaimer line, by contrast,
// typically has extra whitespace before it and lands well outside this gap —
// this bounds the continuation heuristic to lines that are actually adjacent,
// on top of the STOP_WORD denylist below.
const MAX_CONTINUATION_GAP = 12;

/**
 * The period printed beside the first page's trilingual "Statement Period" label
 * as an ISO range. The label can share its row with the range or sit on a row just
 * above or below it, so nearby rows are checked, but only a full range counts: the
 * payment due date is a single date and must never be read as coverage. Two
 * different ranges near a label mean the layout is not understood, so none is used.
 */
function statedPeriod(lines: PdfLine[]): { start?: string; end?: string } {
  const texts = lines.map((line) => line.cells.join(" "));
  const ranges = new Map<string, { start: string; end: string }>();
  texts.forEach((text, index) => {
    if (!/statement\s+period/i.test(text)) return;
    const nearby = texts.slice(Math.max(0, index - 2), index + 3).join("\n");
    for (const match of nearby.matchAll(/(\d{4}-\d{2}-\d{2})\s*(?:-|\u2013|\u2014|to)\s*(\d{4}-\d{2}-\d{2})/gi)) {
      ranges.set(match[0], { start: toISODate(match[1]), end: toISODate(match[2]) });
    }
  });
  return ranges.size === 1 ? [...ranges.values()][0]! : {};
}

/**
 * Verified against a real DFCC statement. Two things rule out a
 * header-driven column heuristic like the other parsers use:
 *  - There's no DR/CR column — a single trailing "Transaction Amount" cell
 *    carries credits (payments, transfers in) as an inline "(CR)" suffix,
 *    which `parseAmount` already reads as negative.
 *  - The header is trilingual (Sinhala/English/Tamil) across three stacked
 *    lines per column, and which line carries the English label isn't
 *    consistent column-to-column (verified: "Transaction Description"
 *    lands on a different line than "Post Date"/"Transaction Date"/
 *    "Transaction Amount") — there's no single row containing all the
 *    English headers to search for.
 * So transaction rows are recognized by their own shape instead: the first
 * two cells are DD/MM/YYYY dates (post date, transaction date), the last
 * cell is the amount, everything between is the description. A long
 * description sometimes wraps onto its own line with no date cells at all
 * (verified: "6502530000-ADJUSTMENT" following a "FX FEE Google YouTube"
 * row) — a lone-cell line right after a transaction row is treated as a
 * continuation of that transaction's description, not a new row.
 */
export function parseLines(lines: PdfLine[], fallbackAccount: string): ParsedStatement {
  const fullText = lines.map((line) => line.cells.join(" ")).join("\n");
  // e.g. "489099******0001 - 000011112222 - ALEX EXAMPLE"
  const banner = fullText.match(/(\d{4,6}\*+\d{4})\s*-\s*\d+\s*-\s*[A-Z .]+/);
  const account = banner ? `DFCC ${banner[1]}` : fallbackAccount;

  const transactions: Transaction[] = [];
  let rejectedRows = 0;
  let pending: Transaction | null = null;
  let pendingY = 0;

  for (const line of lines) {
    const cells = line.cells;
    if (cells.length >= 3 && DATE_CELL.test(cells[0] ?? "") && DATE_CELL.test(cells[1] ?? "")) {
      pending = null;
      const date = toISODate(cells[1]); // transaction date, not post date
      const description = cells.slice(2, -1).join(" ").trim();
      const signedAmount = parseAmount(cells[cells.length - 1]);
      if (!date || !description || !signedAmount) {
        rejectedRows += 1;
        continue;
      }
      const direction = signedAmount < 0 ? "credit" : "debit";
      const amount = Math.abs(signedAmount);
      const txn = makeImportedTransaction({
        date,
        description,
        amount: Number(amount.toFixed(2)),
        account,
        direction,
      });
      transactions.push(txn);
      pending = txn;
      pendingY = line.y;
    } else if (
      pending &&
      cells.length === 1 &&
      !STOP_WORD.test(cells[0] ?? "") &&
      Math.abs(pendingY - line.y) <= MAX_CONTINUATION_GAP
    ) {
      pending.description = `${pending.description} ${cells[0]}`.trim();
      pendingY = line.y;
    } else {
      pending = null;
    }
  }

  if (rejectedRows) {
    throw new Error(`Found ${rejectedRows} PDF transaction row${rejectedRows === 1 ? "" : "s"} that could not be read safely.`);
  }

  if (!transactions.length) {
    throw new Error("Opened the PDF, but could not find a transaction table in a known format.");
  }
  return { transactions, sections: [{ account, ...(banner ? statedPeriod(lines) : {}) }] };
}

async function parse(file: File, password: string): Promise<ParsedStatement> {
  return withPdf(file, password, async (doc) => {
    const lines = await extractLines(doc);
    return parseLines(lines, file.name.replace(/\.[^.]+$/, ""));
  });
}

export const dfccPdfParser: StatementParser = {
  id: "dfcc-visa-pdf",
  label: "DFCC (PDF)",
  passwordLabel: "NIC password",
  passwordPlaceholder: "NIC number",
  canHandle: (file) => /\.pdf$/i.test(file.name),
  parse,
};
