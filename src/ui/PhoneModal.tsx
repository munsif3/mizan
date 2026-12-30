import { dayLabel, isoDateOf, monthName } from "../domain/dates";
import { phoneAccountId, phoneAccountName, phoneAccountOf, phoneAccountText, type PhoneAccount } from "../domain/phoneTexts";
import type { Account } from "../domain/types";
import { gapDates, gapSentence, type PhoneProps } from "./PhoneCard";
import { Button, MoneyValue, Modal } from "./bits";

/** Not an account id, which always starts with "acc". */
const NEW = "new";
const NOT_OURS = "not-ours";
const ALERT_CHOICES = [4_000, 10_000, 25_000, 50_000, 100_000];

/** Everything the texts say that the ledger does not, and which account each one belongs to. */
export function PhoneModal({
  phone,
  accounts,
  money,
  currencyMoney,
  hidden,
  onLink,
  onAdd,
  onClose,
}: PhoneProps & {
  accounts: Account[];
  currencyMoney: (value: number, currency: string) => string;
  onLink: (accountId: string, pattern: string) => void;
  onAdd: (key: PhoneAccount) => void;
  onClose: () => void;
}) {
  const { reading, status } = phone;
  if (!reading || !status) return null;
  const { now, questions, links, report, month } = reading;
  const keys = [...new Map<string, PhoneAccount>(
    report.accounts.filter((account) => account.ending).map((account) => [phoneAccountId(account), account]),
  ).values()];
  const alertFrom = status.alertFromCents / 100;
  const setNotOurs = (id: string, notOurs: boolean) => void phone.setNotOurs(id, notOurs).catch(() => undefined);
  function choose(key: PhoneAccount, choice: string) {
    if (choice === NEW) onAdd(key);
    else if (choice === NOT_OURS) setNotOurs(phoneAccountId(key), true);
    else onLink(choice, phoneAccountText(key));
  }

  return (
    <Modal title="From your bank texts" onClose={onClose} wide>
      <div className="phone-list">
        {questions.length > 0 && (
          <section>
            <h3>Moved without a text</h3>
            <ul>
              {questions.map((gap) => (
                <li key={gap.id}>
                  <div>
                    <strong>{gapSentence(gap, money, hidden)}</strong>
                    <span>{gapDates(gap)}{gap.answer === "unknown" ? " · you didn't recognise it" : ""}</span>
                  </div>
                  <Button variant="secondary" size="compact" onClick={() => void phone.answer(gap.id, "known").catch(() => undefined)}>I know it</Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h3>{monthName(month)}, not on a statement yet</h3>
          {now.waiting.length === 0 && <p className="muted">Nothing is waiting.</p>}
          <ul>
            {now.waiting.map((entry) => (
              <li key={entry.id}>
                <div>
                  <strong>{entry.place || phoneAccountName(entry)}</strong>
                  <span>{dayLabel(entry.date)} · {phoneAccountName(entry)}{entry.kind === "transfer" ? " · transfer" : ""}</span>
                </div>
                <MoneyValue
                  formatted={entry.settledCents === null
                    ? currencyMoney(entry.cents / 100, entry.currency)
                    : currencyMoney(entry.settledCents / 100, entry.settledCurrency)}
                  hidden={hidden}
                />
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3>Accounts</h3>
          <ul>
            {keys.map((key) => {
              const linked = links.get(phoneAccountId(key));
              return (
                <li key={phoneAccountId(key)}>
                  <div>
                    <strong>{phoneAccountName(key)}</strong>
                    <span>{linked ? `${linked.label} · ` : ""}last text {dayLabel(isoDateOf(new Date(key.lastTextAt)))}</span>
                  </div>
                  {!linked && (
                    <select
                      aria-label={`Which account is ${phoneAccountName(key)}?`}
                      value=""
                      onChange={(event) => choose(key, event.target.value)}
                    >
                      <option value="" disabled>Which account?</option>
                      {accounts.filter((account) => account.label.trim()).map((account) => (
                        <option key={account.id} value={account.id}>{account.label}</option>
                      ))}
                      <option value={NEW}>Add as a new account</option>
                      {report.notOurs && <option value={NOT_OURS}>Not ours, leave it out</option>}
                    </select>
                  )}
                </li>
              );
            })}
            {report.notOurs?.map((id) => (
              <li key={id}>
                <div>
                  <strong>{phoneAccountName(phoneAccountOf(id))}</strong>
                  <span>Not yours, so its texts are left out</span>
                </div>
                <Button variant="secondary" size="compact" onClick={() => setNotOurs(id, false)}>Bring back</Button>
              </li>
            ))}
          </ul>
          <label className="field">
            <span>Ask me about movements from</span>
            <select value={alertFrom} onChange={(event) => void phone.setAlertFrom(Number(event.target.value) * 100).catch(() => undefined)}>
              {[...new Set([...ALERT_CHOICES, alertFrom])].sort((left, right) => left - right).map((value) => (
                <option key={value} value={value}>{money(value)}</option>
              ))}
            </select>
          </label>
        </section>
      </div>
    </Modal>
  );
}
