package app.mizan.phone.texts

import java.security.MessageDigest

enum class Bank(val label: String) {
    NTB("NTB"),
    DFCC("DFCC"),
    PEOPLES("People's"),
    COMMERCIAL("Commercial"),
    AMANA("Amana"),
    SEYLAN("Seylan"),
    HNB("HNB"),
}

enum class AccountType { CARD, ACCOUNT }

enum class Direction { OUT, IN }

enum class Kind { PURCHASE, CASH, TRANSFER, CARD_PAYMENT, FEE, INTEREST, REVERSAL, OTHER }

/** One message as the phone holds it. Never stored, logged, or passed to the page. */
data class BankText(val sender: String, val receivedAt: Long, val body: String)

/** `ending` is the last digits the bank prints, or "" when a text does not say which account. */
data class AccountKey(val bank: Bank, val type: AccountType, val ending: String) {
    /** The same id the page makes from these three (`phoneAccountId`). */
    val id: String get() = "${bank.label}|${type.name.lowercase()}|$ending"
}

/** One movement of money a text describes. Amounts are exact cents. */
data class Entry(
    val id: String,
    val account: AccountKey,
    val receivedAt: Long,
    /** ISO date the bank printed, or the day the text arrived. */
    val date: String,
    val cents: Long,
    val currency: String,
    val direction: Direction,
    val kind: Kind,
    val place: String,
    /** Balance or available limit after this movement, when the text prints one. */
    val balanceCents: Long? = null,
    val balanceCurrency: String = currency,
    /** What the movement cost in the balance's currency: read off the balance for a foreign purchase. */
    val settledCents: Long? = if (currency == balanceCurrency) cents else null,
) {
    /** Effect on the balance, or null when the text prints another currency than its balance. */
    val effect: Long?
        get() = if (currency != balanceCurrency) null else if (direction == Direction.OUT) -cents else cents
}

/** A second message about a transfer. It never counts as a movement, but it can explain one. */
data class Notice(val bank: Bank, val receivedAt: Long, val cents: Long, val currency: String)

enum class SkipReason { CODE, DECLINED, REMINDER, OTHER }

sealed interface Reading {
    /** `charge` is a bank charge printed in the same message, already split out of the balance. */
    data class Movement(val entry: Entry, val charge: Entry? = null) : Reading
    data class SecondNotice(val notice: Notice) : Reading
    data class Skipped(val reason: SkipReason) : Reading

    /** Sounds like a transaction, in wording this reader does not know. Counted, never guessed. */
    data object Unread : Reading
}

internal fun stableId(vararg parts: Any): String =
    MessageDigest.getInstance("SHA-256")
        .digest(parts.joinToString("|").toByteArray())
        .take(10)
        .joinToString("") { "%02x".format(it) }
