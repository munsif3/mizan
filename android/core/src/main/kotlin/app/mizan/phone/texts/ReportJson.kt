package app.mizan.phone.texts

import java.time.Instant

/**
 * What the page is allowed to see: amounts, dates, shops and account endings.
 * Message wording, senders and balances have no field here, so they cannot leak.
 */
fun PhoneReport.toJson(since: Long, answers: Map<String, String> = emptyMap(), notOurs: Set<String> = emptySet()): String {
    val shown = entries.filter { it.receivedAt >= since }
    return json(
        "entries" to shown.map { entry ->
            json(
                "id" to entry.id, *entry.account.fields(), "at" to entry.receivedAt, "date" to entry.date,
                "cents" to entry.cents, "currency" to entry.currency, "settledCents" to entry.settledCents, "settledCurrency" to entry.balanceCurrency,
                "direction" to entry.direction.word, "kind" to entry.kind.word, "place" to entry.place,
                "pairId" to ownTransfers[entry.id], "reversesId" to reversals[entry.id],
            )
        },
        "missing" to missing.filter { it.before >= since }.map { gap ->
            json(
                "id" to gap.id, *gap.account.fields(), "direction" to gap.direction.word, "cents" to gap.cents,
                "currency" to gap.currency, "after" to dayOf(gap.after), "before" to dayOf(gap.before),
                "approximate" to gap.approximate, "otherSideId" to gap.otherSide, "noticed" to gap.noticed,
                "answer" to answers[gap.id],
            )
        },
        "accounts" to accounts.map { account ->
            json(
                *account.account.fields(), "currency" to account.currency, "lastTextAt" to account.lastTextAt,
                "lastBalanceAt" to account.lastBalanceAt, "count" to account.count,
            )
        },
        "banks" to banks.map { json("bank" to it.bank.label, "lastTextAt" to it.lastTextAt, "unreadAt" to it.unreadAt) },
        "notOurs" to notOurs.sorted(),
    ).text
}

fun dayOf(time: Long): String = Instant.ofEpochMilli(time).atZone(BANK_ZONE).toLocalDate().toString()

private fun AccountKey.fields() = arrayOf("bank" to bank.label, "type" to type.word, "ending" to ending)

private val Enum<*>.word: String get() = name.lowercase()

private class Json(val text: String)

private fun json(vararg fields: Pair<String, Any?>) =
    Json(fields.joinToString(",", "{", "}") { (name, value) -> "${quoted(name)}:${encoded(value)}" })

private fun encoded(value: Any?): String = when (value) {
    null -> "null"
    is Json -> value.text
    is Boolean, is Long, is Int -> value.toString()
    is List<*> -> value.joinToString(",", "[", "]") { encoded(it) }
    else -> quoted(value.toString())
}

private fun quoted(text: String): String = buildString {
    append('"')
    for (char in text) when {
        char == '"' || char == '\\' -> append('\\').append(char)
        char < ' ' || char == '\u2028' || char == '\u2029' -> append("\\u%04x".format(char.code))
        else -> append(char)
    }
    append('"')
}
