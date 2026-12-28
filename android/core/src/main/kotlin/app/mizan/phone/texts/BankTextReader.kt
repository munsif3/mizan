package app.mizan.phone.texts

import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.abs

/** Sri Lankan banks print local time, wherever the phone happens to be. */
val BANK_ZONE: ZoneId = ZoneId.of("Asia/Colombo")

/**
 * The exact sender names read. Offer and promotion senders are left out, and a
 * phone number is never accepted, so ordinary messages cannot reach the reader.
 */
val BANK_SENDERS: Map<String, Bank> = mapOf(
    "NationsSMS" to Bank.NTB,
    "Nations SMS" to Bank.NTB,
    "DFCC Info" to Bank.DFCC,
    "DFCC Alerts" to Bank.DFCC,
    "DFCC Cards" to Bank.DFCC,
    "DFCC Bank" to Bank.DFCC,
    "DFCC BANK" to Bank.DFCC,
    "PeoplesBank" to Bank.PEOPLES,
    "COMBANK" to Bank.COMMERCIAL,
    "COMBANKDIGI" to Bank.COMMERCIAL,
    "Amana Bank" to Bank.AMANA,
    "AmanaCards" to Bank.AMANA,
    "AmanaDigi" to Bank.AMANA,
    "Seylan Bank" to Bank.SEYLAN,
    "SeylanCards" to Bank.SEYLAN,
    "SeylanBank" to Bank.SEYLAN,
    " SeylanBank" to Bank.SEYLAN,
    "HNB" to Bank.HNB,
)

// DFCC prints fifty cents as ".50".
private const val AMOUNT = """(\d[\d,]*(?:\.\d{1,2})?|\.\d{1,2})"""
private const val BALANCE = """(-?(?:\d[\d,]*(?:\.\d{1,2})?|\.\d{1,2}))"""
private const val MASKED = """(\S*\d)"""

private fun pattern(text: String) = Regex(text, setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))

private class Format(
    val bank: Bank,
    val regex: Regex,
    val read: (MatchResult) -> Fields?,
)

private class Fields(
    val type: AccountType,
    val account: String,
    val amount: String,
    val currency: String,
    val direction: Direction,
    val kind: Kind,
    val place: String,
    val balance: String? = null,
    val balanceCurrency: String = "LKR",
    val printedDate: LocalDate? = null,
    /** A bank charge the same message adds on top; the balance it prints is after both. */
    val charge: String? = null,
)

private val MONTHS = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

/** Reads "28/12/2026", "28/Dec/2026", "28 Dec 2026", "2026-12-28" and two-digit years, or gives null. */
private fun printedDate(text: String): LocalDate? {
    Regex("""\b(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})\b""").find(text)?.let { match ->
        val (year, month, day) = match.destructured
        return dateOrNull(year.toInt(), month.toInt(), day.toInt())
    }
    // One separator throughout, so "18:05 09/12/2026" cannot be read as "05 09/12".
    val match = Regex("""\b(\d{1,2})([/.\-]|\s+)(\d{1,2}|[A-Za-z]{3,9})\2(\d{4}|\d{2})\b""").find(text) ?: return null
    val (day, _, monthText, yearText) = match.destructured
    val month = monthText.toIntOrNull() ?: (MONTHS.indexOf(monthText.take(3).lowercase()) + 1)
    val year = yearText.toInt().let { if (it < 100) 2000 + it else it }
    return dateOrNull(year, month, day.toInt())
}

private fun dateOrNull(year: Int, month: Int, day: Int): LocalDate? =
    try { LocalDate.of(year, month, day) } catch (_: DateTimeException) { null }

/** What a bank's own label or reference says the movement was. */
private fun kindOf(label: String): Kind = when {
    Regex("""\b(charges?|fees?|tax|levy|duty)\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.FEE
    Regex("""\b(interest|profit)\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.INTEREST
    Regex("""\breversal\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.REVERSAL
    Regex("""credit card\b.*\bpayments?""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.CARD_PAYMENT
    Regex("""cash withdrawal|\batm\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.CASH
    Regex("""\bpos\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.PURCHASE
    Regex("""transfer|\bt(?:rf|fr)\b|\bfund\b|cefts?|slips|standing|\bs\.order\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> Kind.TRANSFER
    else -> Kind.OTHER
}

private fun direction(text: String) = when (text.uppercase()) {
    "DR", "DEBIT", "DEBITED" -> Direction.OUT
    else -> Direction.IN
}

private val FORMATS = listOf(
    Format(Bank.NTB, pattern("""Transaction Approved on your Card\s+$MASKED\s+for\s+([A-Z]{3})\s*$AMOUNT\s+at\s+(.+?)\.*\s+Available Bal\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (account, currency, amount, place, balanceCurrency, balance) = m.destructured
        Fields(AccountType.CARD, account, amount, currency, Direction.OUT, Kind.PURCHASE, place, balance, balanceCurrency)
    },
    Format(Bank.NTB, pattern("""A TRANSACTION of\s+([A-Z]{3})\s*$AMOUNT\s+was approved on your A/C No\.?\s*$MASKED\s+at\s+(.+?)\.\s+Current Bal\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (currency, amount, account, place, balanceCurrency, balance) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, currency, Direction.OUT, Kind.PURCHASE, place, balance, balanceCurrency)
    },
    Format(Bank.NTB, pattern("""^(.*?)\s*was performed on your Account No\.?\s*$MASKED\s+for\s+([A-Z]{3})\s*$AMOUNT\s*(DR|CR)\b(.*?)Current Bal\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (label, account, currency, amount, sign, middle, balanceCurrency, balance) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, currency, direction(sign), kindOf(label), label, balance, balanceCurrency, printedDate(middle))
    },
    Format(Bank.NTB, pattern("""Transaction Reversal Accepted on your Card\s+$MASKED\s+for\s+([A-Z]{3})\s*$AMOUNT\s+at\s+(.+?)\.*\s+Available Bal\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (account, currency, amount, place, balanceCurrency, balance) = m.destructured
        Fields(AccountType.CARD, account, amount, currency, Direction.IN, Kind.REVERSAL, place, balance, balanceCurrency)
    },
    Format(Bank.NTB, pattern("""Thank you for your payment of\s+([A-Z]{3})\s*$AMOUNT\s+made to Card\s*#?\s*$MASKED(?:\s+on\s+(\S+))?""")) { m ->
        val (currency, amount, account, date) = m.destructured
        Fields(AccountType.CARD, account, amount, currency, Direction.IN, Kind.CARD_PAYMENT, "Card payment", printedDate = printedDate(date))
    },
    Format(Bank.DFCC, pattern("""^ALERT CR CARD:\s*(.+?)\s+CARD\s*$MASKED\s+(DEBITED|CREDITED)\s+([A-Z]{3})\s*$AMOUNT\s+ON\s*\(([^)]*)\).*?\bAVBAL\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (place, account, sign, currency, amount, date, balanceCurrency, balance) = m.destructured
        val way = direction(sign)
        Fields(AccountType.CARD, account, amount, currency, way, if (way == Direction.OUT) Kind.PURCHASE else Kind.CARD_PAYMENT, place, balance, balanceCurrency, printedDate(date))
    },
    Format(Bank.DFCC, pattern("""^REVERSAL ALERT CR CARD:\s*(.+?)\s+CARD\s*$MASKED\s+([A-Z]{3})\s*$AMOUNT\s+HAS BEEN REVERSED ON\s*\(([^)]*)\).*?\bAVBAL\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (place, account, currency, amount, date, balanceCurrency, balance) = m.destructured
        Fields(AccountType.CARD, account, amount, currency, Direction.IN, Kind.REVERSAL, place, balance, balanceCurrency, printedDate(date))
    },
    Format(Bank.DFCC, pattern("""a transaction of\s+([A-Z]{3})\s*$AMOUNT\s+on your card\s*$MASKED\s+at\s+(.+?)\s+was reversed on\s+(.+?)\|?\s*Available Balance:?\s*([A-Z]{3})\s*$BALANCE""")) { m ->
        val (currency, amount, account, place, date, balanceCurrency, balance) = m.destructured
        Fields(AccountType.CARD, account, amount, currency, Direction.IN, Kind.REVERSAL, place, balance, balanceCurrency, printedDate(date))
    },
    Format(Bank.DFCC, pattern("""Your A/C No:?\s*$MASKED\s+is (debited|credited) with\s+([A-Z]{3})\s*$AMOUNT\s+on\s+(.+?)\s+ref:?\s*(.*?)\.\s*Your bal is\s+([A-Z]{3})\s*$BALANCE""")) { m ->
        val (account, sign, currency, amount, date, reference, balanceCurrency, balance) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, currency, direction(sign), kindOf(reference), reference, balance, balanceCurrency, printedDate(date))
    },
    // The account number comes with or without brackets, and the time after "@" or "at".
    Format(Bank.PEOPLES, pattern("""Your A/C\s+\(?$MASKED\)?\s+has been (debited|credited) by\s+Rs\.?\s*$AMOUNT\s*\((.*?)\)\s*\.(?:.*?Bal:?\s*Rs\.?\s*$BALANCE)?""")) { m ->
        val (account, sign, amount, detail, balance) = m.destructured
        val time = Regex("""\s*(?:@|\bat\b)\s*\d{1,2}:\d{2}""").find(detail)
        val how = detail.substring(0, time?.range?.first ?: detail.length).trim().trimEnd('.')
        val rest = if (time == null) "" else detail.substring(time.range.last + 1)
        val place = rest.substringAfter(" at ", "").trim()
        Fields(AccountType.ACCOUNT, account, amount, "LKR", direction(sign), kindOf(how), place.ifEmpty { how }, balance.ifEmpty { null }, printedDate = printedDate(rest))
    },
    Format(Bank.COMMERCIAL, pattern("""^(.*?)\s*\b(Credit|Debit) for\s+Rs\.?\s*$AMOUNT\s+to\s+$MASKED\s+at\s+\S+\s+at\s+(.+)$""")) { m ->
        val (label, sign, amount, account, place) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, "LKR", direction(sign), if (label.isEmpty()) Kind.TRANSFER else kindOf(label), label.ifEmpty { place })
    },
    // "Received" is the bank receiving the instruction: it follows the approval code for a transfer out.
    Format(Bank.COMMERCIAL, pattern("""^(Transfer (?:within|to) .+?) in the amount of\s+([A-Z]{3})\s*$AMOUNT\s+was received on\s+(\S+)\s+from the ComBank Digital""")) { m ->
        val (place, currency, amount, date) = m.destructured
        Fields(AccountType.ACCOUNT, "", amount, currency, Direction.OUT, Kind.TRANSFER, place, printedDate = printedDate(date))
    },
    Format(Bank.AMANA, pattern("""Profit of your Savings A/C\s+\S+\s+has been \S+ to A/C\s+$MASKED\.?\s+Profit Amount\s*\([^)]*\)\s*LKR\s*$AMOUNT""")) { m ->
        val (account, amount) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, "LKR", Direction.IN, Kind.INTEREST, "Profit")
    },
    Format(Bank.AMANA, pattern("""^(.*?)\s*LKR\s*$AMOUNT(?:\s*(?:&|and)\s*charges?\s+of\s+LKR\s*$AMOUNT)?\s.*?\b(debited|credited)\s+(?:from|to)\s+(?:your\s+)?A/C\s+$MASKED\.?\s.*?\bBal\.?\s*LKR\s*$BALANCE""")) { m ->
        val (label, amount, charge, sign, account, balance) = m.destructured
        val way = direction(sign)
        val kind = kindOf(label)
        val place = when {
            kind == Kind.FEE -> "Bank charges"
            Regex("""^s\w*[. ]\s*order\b""", RegexOption.IGNORE_CASE).containsMatchIn(label) -> "Standing order"
            way == Direction.OUT -> "Transfer out"
            else -> "Transfer in"
        }
        Fields(AccountType.ACCOUNT, account, amount, "LKR", way, kind, place, balance, charge = charge.ifEmpty { null })
    },
    Format(Bank.AMANA, pattern("""^Your A/C\s+$MASKED\s+has been (debited|credited) with\s+LKR\s*$AMOUNT\s*\((.*?)\)\.?\s.*?\bBal\.?\s*LKR\s*$BALANCE""")) { m ->
        val (account, sign, amount, detail, balance) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, "LKR", direction(sign), kindOf(detail), detail, balance)
    },
    Format(Bank.SEYLAN, pattern("""Seylan Card\s*$MASKED\s+(debit|credit)\s+Txn\s+\S+\s+of\s+([A-Z]{3})\s*$AMOUNT\s+done on\s+(\S+)\s.*?\bat\s+(.+?)\.?\s+Avl bal\s*$BALANCE""")) { m ->
        val (account, sign, currency, amount, date, place, balance) = m.destructured
        val fee = kindOf(place) == Kind.FEE
        Fields(AccountType.ACCOUNT, account, amount, currency, direction(sign), if (fee) Kind.FEE else Kind.PURCHASE, place, balance, printedDate = printedDate(date))
    },
    Format(Bank.HNB, pattern("""A Transaction for\s+([A-Z]{3})\s*$AMOUNT\s+has been (debit|credit)\S*\s.*?Ac No:?\s*$MASKED\s+on\s+(\S+).*?Remarks\s*:?\s*(.*?)\.?\s*Bal:?\s*([A-Z]{3})\s*$BALANCE""")) { m ->
        val (currency, amount, sign, account, date, remarks, balanceCurrency, balance) = m.destructured
        Fields(AccountType.ACCOUNT, account, amount, currency, direction(sign), kindOf(remarks), remarks, balance, balanceCurrency, printedDate(date))
    },
)

private val CODE = pattern("""\botp\b|one[- ]?time\s+(?:pass|pin|code)|verification code|passcode|security code|do not share this number""")
private val DECLINED = pattern("""\bdeclined\b|\bunsuccessful\b|insufficient (?:funds|balance)""")
private val REMINDER = pattern("""payment due|statement outstanding|minimum payment""")
private val NOTICE = pattern("""(?:funds successfully transferred|you have made a fund transfer|fund\s+transfer\s+successful).*?\b(LKR|Rs\.?|USD)\s*$AMOUNT""")
private val CASHBACK = pattern("""redeemed\s+LKR\s*[\d,.]+\s+cashback""")
private val MONEY = pattern("""\b(?:LKR|Rs\.?|USD|EUR|GBP|AED|MYR|SGD|INR|THB|AUD)\s*[\d,]*\.?\d""")

/** Wide on purpose: a message that is wrongly counted as unread is a nuisance, one dropped in silence is a hole. */
private val HAPPENED = pattern(
    """\b(?:debited|credited|withdrawn|deposited|reversed|refunded)\b|\b(?:debit|credit|purchase|withdrawal|deposit|payment) (?:for|of)\s+(?:LKR|Rs)|""" +
        """was (?:performed|approved)|transaction (?:was successful|approved|reversal)|\b(?:avail(?:able)?|avl|current|curr)[ .]*bal(?:ance)?\b[ .:]*(?:LKR|Rs\.?|USD)?\s*-?\d""",
)

/** Exact cents, or null when the text is not a plain amount. */
internal fun centsOf(text: String): Long? {
    val clean = text.replace(",", "")
    val match = Regex("""(-?)(?=\.?\d)(\d{0,13})(?:\.(\d{1,2}))?""").matchEntire(clean) ?: return null
    val (sign, whole, fraction) = match.destructured
    val cents = whole.ifEmpty { "0" }.toLong() * 100 + fraction.padEnd(2, '0').toLong()
    return if (sign.isEmpty()) cents else -cents
}

/** The last run of digits, at most four: what the bank shows of a masked number. */
private fun endingOf(account: String): String =
    Regex("""\d+""").findAll(account).lastOrNull()?.value?.takeLast(4).orEmpty()

private fun tidy(place: String): String = place.replace(Regex("""\s+"""), " ").trim().trim('.', ',', '-').trim().take(80)

/** A printed date is trusted only near the day the text arrived; otherwise the arrival day stands. */
private fun dateFor(printed: LocalDate?, receivedAt: Long): String {
    val arrived = Instant.ofEpochMilli(receivedAt).atZone(BANK_ZONE).toLocalDate()
    val trusted = printed != null && abs(printed.toEpochDay() - arrived.toEpochDay()) <= 7
    return (if (trusted) printed else arrived).toString()
}

/** Turn one message into exactly one reading. Anything not recognised is reported, never guessed. */
fun readBankText(text: BankText): Reading {
    val bank = BANK_SENDERS[text.sender] ?: return Reading.Skipped(SkipReason.OTHER)
    val body = text.body.trim()

    for (format in FORMATS) {
        if (format.bank != bank) continue
        val fields = format.regex.find(body)?.let(format.read) ?: continue
        val cents = centsOf(fields.amount) ?: continue
        val balance = fields.balance?.let { centsOf(it) ?: return Reading.Unread }
        val charge = fields.charge?.let { centsOf(it) ?: return Reading.Unread } ?: 0
        // A shop checking that a card works asks for nothing, and nothing moves.
        if (cents == 0L) return Reading.Skipped(SkipReason.OTHER)
        val account = AccountKey(bank, fields.type, endingOf(fields.account))
        fun entry(cents: Long, direction: Direction, kind: Kind, place: String, balance: Long?) = Entry(
            id = stableId(bank, account.type, account.ending, text.receivedAt, cents, direction, balance ?: ""),
            account = account,
            receivedAt = text.receivedAt,
            date = dateFor(fields.printedDate, text.receivedAt),
            cents = cents,
            currency = fields.currency.uppercase(),
            direction = direction,
            kind = kind,
            place = tidy(place),
            balanceCents = balance,
            balanceCurrency = fields.balanceCurrency.uppercase(),
        )
        return Reading.Movement(
            entry(cents, fields.direction, fields.kind, fields.place, balance?.plus(charge)),
            if (charge > 0) entry(charge, Direction.OUT, Kind.FEE, "Bank charges", balance) else null,
        )
    }

    if (CODE.containsMatchIn(body)) return Reading.Skipped(SkipReason.CODE)
    if (DECLINED.containsMatchIn(body)) return Reading.Skipped(SkipReason.DECLINED)
    NOTICE.find(body)?.let { match ->
        val (currency, amount) = match.destructured
        val cents = centsOf(amount) ?: return Reading.Unread
        return Reading.SecondNotice(Notice(bank, text.receivedAt, cents, if (currency.startsWith("R", true)) "LKR" else currency.uppercase()))
    }
    if (CASHBACK.containsMatchIn(body)) return Reading.Skipped(SkipReason.OTHER)
    if (REMINDER.containsMatchIn(body)) return Reading.Skipped(SkipReason.REMINDER)
    if (MONEY.containsMatchIn(body) && HAPPENED.containsMatchIn(body)) return Reading.Unread
    return Reading.Skipped(SkipReason.OTHER)
}
