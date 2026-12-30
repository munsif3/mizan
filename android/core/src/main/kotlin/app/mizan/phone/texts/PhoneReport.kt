package app.mizan.phone.texts

import kotlin.math.abs
import kotlin.math.roundToLong

private const val HOUR_MS = 3_600_000L
private const val DAY_MS = 24 * HOUR_MS

/** A roaming or switched-off phone can receive a text this much later than the ones after it. */
private const val LATE_WINDOW_MS = 3 * DAY_MS

/** Texts a bank sends at the same moment, for movements it booked together, arrive within this. */
private const val TOGETHER_MS = 2 * 60_000L

/** How far apart the two halves of one transfer, or a movement and its second notice, can arrive. */
private const val PAIR_WINDOW_MS = 36 * HOUR_MS

/** A payment can take this long to show in the balance. After that its absence is news. */
private const val POSTING_WINDOW_MS = 10 * DAY_MS

private const val REVERSAL_WINDOW_MS = 45 * DAY_MS

/** Beyond this many texts without a balance, trying every combination proves nothing. */
private const val MAX_COMBINED = 10

private const val MAX_EXCHANGES = 5_000

/**
 * Rough rupees per unit, only to notice a balance step far too large or small
 * for the foreign purchase that is supposed to explain it. Never shown.
 */
private val ROUGH_RATES = mapOf(
    "USD" to 310.0, "EUR" to 350.0, "GBP" to 410.0, "AED" to 84.0, "SAR" to 82.0, "QAR" to 85.0, "MYR" to 73.0,
    "SGD" to 238.0, "INR" to 3.6, "THB" to 9.4, "AUD" to 203.0, "CAD" to 224.0, "JPY" to 2.05, "CNY" to 43.5, "MVR" to 20.0,
)
private const val RATE_TOLERANCE = 0.3

/** Money that moved without a text. `after` and `before` bound when it happened. */
data class MissingMovement(
    val id: String,
    val account: AccountKey,
    val direction: Direction,
    val cents: Long,
    val currency: String,
    val after: Long,
    val before: Long,
    /** The size is a guess because a foreign purchase shares the same step. */
    val approximate: Boolean,
    /** The other half of an own transfer, when another account's text shows it. */
    val otherSide: String? = null,
    /** The bank's second notice says it was a transfer made from the phone. */
    val noticed: Boolean = false,
)

data class AccountSummary(
    val account: AccountKey,
    val currency: String,
    val lastTextAt: Long,
    val lastBalanceAt: Long?,
    val lastBalanceCents: Long?,
    val count: Int,
)

data class BankSummary(
    val bank: Bank,
    val lastTextAt: Long,
    /** When each message arrived that sounded like a transaction but could not be read. */
    val unreadAt: List<Long>,
)

data class PhoneReport(
    val entries: List<Entry>,
    val missing: List<MissingMovement>,
    /** Entry id to the id of its other half, both ways round. */
    val ownTransfers: Map<String, String>,
    /** Reversal id to the purchase it cancels. */
    val reversals: Map<String, String>,
    val accounts: List<AccountSummary>,
    val banks: List<BankSummary>,
)

/**
 * Rebuild everything from the messages on the phone. Nothing is remembered
 * between calls, so there is no second copy of anyone's texts to protect.
 * `notOurs` are the ids of accounts that belong to someone else, whose texts a
 * reused phone number still receives. They are dropped before anything is counted.
 */
fun buildReport(texts: List<BankText>, notOurs: Set<String> = emptySet()): PhoneReport {
    val readings = texts.filter { it.sender in BANK_SENDERS }
        .sortedBy { it.receivedAt }
        .map { it to readBankText(it) }
    val read = withKnownEndings(readings.flatMap { (_, reading) -> (reading as? Reading.Movement)?.run { listOfNotNull(entry, charge) }.orEmpty() }.distinctBy { it.id })
        .filter { it.account.id !in notOurs }
    val notices = readings.mapNotNull { (it.second as? Reading.SecondNotice)?.notice }

    val checks = read.groupBy { it.account to it.balanceCurrency }.map { (key, group) -> checkBalances(key.first, key.second, inOrder(group)) }
    val entries = checks.flatMap { it.entries }.sortedBy { it.receivedAt }
    val transfers = pairOwnTransfers(entries)
    return PhoneReport(
        entries = entries,
        missing = explain(checks.flatMap { it.missing }.sortedBy { it.before }, entries, notices, transfers),
        ownTransfers = transfers,
        reversals = pairReversals(entries),
        accounts = checks.map { check ->
            val balance = check.entries.lastOrNull { it.balanceCents != null }
            AccountSummary(
                check.account, check.currency, check.entries.maxOf { it.receivedAt },
                balance?.receivedAt, balance?.balanceCents, check.entries.size,
            )
        }.sortedWith(compareBy({ it.account.bank }, { it.account.type }, { it.account.ending }, { it.currency })),
        banks = readings.groupBy { BANK_SENDERS.getValue(it.first.sender) }.map { (bank, group) ->
            BankSummary(bank, group.maxOf { it.first.receivedAt }, group.filter { it.second is Reading.Unread }.map { it.first.receivedAt })
        }.sortedBy { it.bank },
    )
}

/** Fewer digits than this fit too many accounts to say anything. */
private const val MIN_ENDING = 3

/**
 * A text that names no account belongs to the only account that bank texts about,
 * if there is just one. A bank can also mask one number two ways, "XXXXX234" in one
 * kind of text and "0xxxx1234" in another: the shorter is the longer, unless it fits two.
 */
private fun withKnownEndings(entries: List<Entry>): List<Entry> {
    val known = entries.map { it.account }.filter { it.ending.isNotEmpty() }.distinct().groupBy { it.bank to it.type }
    val whole = known.values.flatten().associateWith { short ->
        val longer = known.getValue(short.bank to short.type).filter { it != short && it.ending.endsWith(short.ending) }
        longer.singleOrNull()?.takeIf { short.ending.length >= MIN_ENDING } ?: short
    }
    return entries.map { entry ->
        if (entry.account.ending.isNotEmpty()) return@map entry.copy(account = whole.getValue(entry.account))
        val only = known[entry.account.bank to entry.account.type]?.map(whole::getValue)?.distinct()?.singleOrNull()
        if (only != null) entry.copy(account = only) else entry
    }
}

private fun Entry.saysTheSameAs(other: Entry): Boolean =
    copy(id = "", receivedAt = 0, date = "", balanceCents = null) == other.copy(id = "", receivedAt = 0, date = "", balanceCents = null)

/**
 * A bank can text several movements at once and print the balance after all of
 * them on each. Give every one but the last the balance it really left behind.
 * Texts that can be taken at their word are: a purchase refunded within seconds
 * leaves the same balance twice too, but then another text shows the one between.
 * `entries` are in arrival order and keep it.
 */
private fun withOwnBalances(entries: List<Entry>): List<Entry> {
    val own = entries.toMutableList()
    val done = mutableSetOf<Int>()
    for (start in entries.indices) {
        val first = entries[start]
        var balance = first.balanceCents
        if (balance == null || first.effect == null || start in done) continue
        val together = (start until entries.size).takeWhile { entries[it].receivedAt - first.receivedAt <= TOGETHER_MS }
            .filter { entries[it].balanceCents == first.balanceCents && entries[it].effect != null }
        done += together
        val literal = together.any { index ->
            val startedFrom = first.balanceCents - (entries[index].effect ?: 0)
            entries.any { it.balanceCents == startedFrom && abs(it.receivedAt - first.receivedAt) <= LATE_WINDOW_MS }
        }
        if (literal) continue
        val movements = together.groupBy { index -> together.first { entries[it].saysTheSameAs(entries[index]) } }.values
        for (sameText in movements.reversed()) {
            for (index in sameText) own[index] = entries[index].copy(balanceCents = balance)
            balance -= entries[sameText.first()].effect ?: 0
        }
    }
    return own
}

/**
 * Leave out a text that is only a copy of an earlier one. It is a second movement
 * instead when the texts between the two show that exactly that much came back:
 * without that, two movements cannot both leave the same balance.
 * `printed` holds each text's own balance, before any was worked out.
 */
private fun withoutCopies(entries: List<Entry>, printed: Map<String, Long?>): List<Entry> {
    val kept = mutableListOf<Entry>()
    for (entry in entries) {
        val twin = if (entry.balanceCents == null) -1 else kept.indexOfLast {
            entry.receivedAt - it.receivedAt <= LATE_WINDOW_MS && printed[it.id] == printed[entry.id] && it.saysTheSameAs(entry)
        }
        if (twin >= 0) {
            val effect = entry.effect ?: continue
            val (withBalance, without) = kept.drop(twin + 1).partition { it.balanceCents != null }
            val cameBack = -effect - withBalance.sumOf { it.effect ?: 0 }
            if (closestCombination(without, cameBack).sumOf { it.effect ?: 0 } != cameBack) continue
        }
        kept += entry
    }
    return kept
}

/** How many pairs stand the other way round than they arrived, counted with a Fenwick tree so a busy account stays quick. */
private fun countOvertaken(order: List<Int>): Long {
    val tree = IntArray(order.size + 1)
    var pairs = 0L
    order.forEachIndexed { placed, index ->
        var notLater = 0
        var at = index + 1
        while (at > 0) { notLater += tree[at]; at -= at and -at }
        pairs += placed - notLater
        at = index + 1
        while (at <= order.size) { tree[at]++; at += at and -at }
    }
    return pairs
}

/** One way to line texts up, by index: the fewer unbroken runs the better, then the nearer to how they arrived. */
private class Lineup(next: Array<Int?>) {
    private val runs: List<List<Int>>
    init {
        val after = next.toSet()
        val seen = mutableSetOf<Int>()
        // Starting points first; whatever they do not reach is a circle, entered at its earliest arrival.
        runs = (next.indices.filter { it !in after } + next.indices).mapNotNull { start ->
            if (start in seen) null else generateSequence(start) { next[it] }.takeWhile(seen::add).toList()
        }.sortedBy { it.min() }
    }
    val order: List<Int> = runs.flatten()
    private val overtaken = countOvertaken(order)
    val isPlain: Boolean get() = runs.size <= 1 && overtaken == 0L

    fun beats(other: Lineup) = compareValuesBy(this, other, { it.runs.size }, { it.overtaken }) < 0
}

/**
 * Put texts that all print a balance, given as they arrived, in the order they
 * happened. Each is joined to the one its balance follows on from exactly, which
 * gives unbroken runs. Only between two runs can something have moved in silence.
 */
private fun inRuns(texts: List<Entry>): List<Entry> {
    val quiet = texts.map { text -> texts.indexOfLast { text.receivedAt - it.receivedAt > LATE_WINDOW_MS } }
    fun apart(one: Int, other: Int) = abs(texts[one].receivedAt - texts[other].receivedAt)
    /** The one before is recent, or among the last to arrive before a quiet spell. Overtaken, it arrives soon after. */
    fun canLead(earlier: Int, later: Int) = when {
        earlier < later -> earlier > quiet[later] || apart(earlier, quiet[later]) <= LATE_WINDOW_MS
        else -> apart(earlier, later) <= LATE_WINDOW_MS
    }
    val byBalance = texts.indices.groupBy { texts[it].balanceCents }
    /** For each text, those whose balance it follows on from exactly. */
    val leaders = texts.mapIndexed { index, text ->
        text.effect?.let { byBalance[text.balanceCents?.minus(it)] }.orEmpty().filter { canLead(it, index) }
    }
    val next = arrayOfNulls<Int>(texts.size)
    val joined = BooleanArray(texts.size)
    fun join(earlier: Int?, later: Int) {
        next[earlier ?: return] = later
        joined[later] = true
    }

    // Usually the one before also arrived before.
    for (index in texts.indices) join(leaders[index].lastOrNull { it < index && next[it] == null }, index)
    // Otherwise it was overtaken. A circle, money in and straight out again, is closed last.
    for (closing in listOf(false, true)) for (index in texts.indices) {
        if (joined[index]) continue
        val run = generateSequence(index) { next[it] }.toSet()
        join(leaders[index].firstOrNull { it > index && next[it] == null && (it in run) == closing }, index)
    }

    // The same balance can be reached twice, so what follows one text may belong after another. Keep any exchange that helps.
    var best = Lineup(next)
    var tries = 0
    do {
        val before = best
        if (best.isPlain) break
        for (later in texts.indices) for (earlier in leaders[later]) {
            val displaced = next[earlier]
            if (displaced == later) continue
            val holder = next.indexOf(later)
            if (holder >= 0 && displaced != null && !canLead(holder, displaced)) continue
            // Real accounts need a handful. The limit only keeps a freak one from holding up the phone.
            if (++tries > MAX_EXCHANGES) return best.order.map { texts[it] }
            next[earlier] = later
            if (holder >= 0) next[holder] = displaced
            val trial = Lineup(next)
            if (trial.beats(best)) {
                best = trial
            } else {
                next[earlier] = displaced
                if (holder >= 0) next[holder] = later
            }
        }
    } while (best !== before)
    return best.order.map { texts[it] }
}

/** One account's entries in the order they happened, each once. */
internal fun inOrder(entries: List<Entry>): List<Entry> {
    val arrived = entries.sortedBy { it.receivedAt }
    val kept = withoutCopies(withOwnBalances(arrived), arrived.associate { it.id to it.balanceCents })
    val ordered = inRuns(kept.filter { it.balanceCents != null }).toMutableList()
    // A text without a balance goes after everything that arrived before it.
    kept.forEachIndexed { index, entry ->
        if (entry.balanceCents != null) return@forEachIndexed
        val earlier = kept.take(index).toSet()
        ordered.add(ordered.indexOfLast { it in earlier } + 1, entry)
    }
    return ordered
}

private class Check(val account: AccountKey, val currency: String, val entries: List<Entry>, val missing: List<MissingMovement>)

/** Walk one account's printed balances and report every step its own texts do not explain. */
private fun checkBalances(account: AccountKey, currency: String, ordered: List<Entry>): Check {
    val missing = mutableListOf<MissingMovement>()
    val entries = mutableListOf<Entry>()
    // Texts that print no balance wait here until a later balance shows them.
    val waiting = mutableListOf<Entry>()
    var balance: Long? = null
    var since = 0L

    fun report(effect: Long, after: Long, before: Long, approximate: Boolean = false) {
        if (effect == 0L) return
        missing += MissingMovement(
            id = stableId("missing", account.bank, account.type, account.ending, currency, after, before, effect),
            account = account, direction = if (effect < 0) Direction.OUT else Direction.IN, cents = abs(effect),
            currency = currency, after = after, before = before, approximate = approximate,
        )
    }

    for (entry in ordered) {
        val printed = entry.balanceCents
        if (printed == null) {
            waiting += entry
            entries += entry
            continue
        }
        val known = balance
        var settled = entry
        // An account no text names cannot be placed on any balance.
        if (known != null && account.ending.isNotEmpty()) {
            val effect = entry.effect
            if (effect != null) {
                val step = printed - known - effect
                val shown = closestCombination(waiting, step)
                waiting -= shown.toSet()
                report(step - shown.sumOf { it.effect ?: 0 }, since, entry.receivedAt)
            } else {
                val sign = if (entry.direction == Direction.OUT) -1 else 1
                val step = printed - known
                val rough = ROUGH_RATES[entry.currency]?.let { (entry.cents * it).roundToLong() * sign }
                val shown = if (rough == null) emptyList() else closestCombination(waiting, step - rough)
                val own = step - shown.sumOf { it.effect ?: 0 }
                if (rough != null && abs(own - rough) <= abs(rough) * RATE_TOLERANCE) {
                    waiting -= shown.toSet()
                    settled = entry.copy(settledCents = abs(own))
                } else {
                    report(step - (rough ?: 0), since, entry.receivedAt, approximate = true)
                }
            }
        }
        for (late in waiting.filter { entry.receivedAt - it.receivedAt > POSTING_WINDOW_MS }) {
            waiting -= late
            late.effect?.let { report(-it, late.receivedAt, entry.receivedAt) }
        }
        entries += settled
        balance = printed
        since = entry.receivedAt
    }
    return Check(account, currency, entries, missing)
}

/** The waiting texts that best account for a step in the balance; none when none of them help. */
private fun closestCombination(waiting: List<Entry>, step: Long): List<Entry> {
    val usable = waiting.filter { it.effect != null }.takeLast(MAX_COMBINED)
    var best = emptyList<Entry>()
    var distance = abs(step)
    for (mask in 1 until (1 shl usable.size)) {
        val chosen = usable.filterIndexed { index, _ -> mask and (1 shl index) != 0 }
        val left = abs(step - chosen.sumOf { it.effect ?: 0 })
        if (left < distance) {
            best = chosen
            distance = left
        }
    }
    return best
}

/** Look for the same amount in another account's texts, or in the bank's second notice, once each. */
private fun explain(
    missing: List<MissingMovement>, entries: List<Entry>, notices: List<Notice>, transfers: Map<String, String>,
): List<MissingMovement> {
    val usedEntries = mutableSetOf<String>()
    val usedNotices = mutableSetOf<Notice>()
    return missing.map { gap ->
        if (gap.approximate) return@map gap
        val window = (gap.after - PAIR_WINDOW_MS)..(gap.before + PAIR_WINDOW_MS)
        val other = entries.firstOrNull {
            it.account != gap.account && it.direction != gap.direction && it.cents == gap.cents && it.currency == gap.currency &&
                it.receivedAt in window && it.id !in transfers && it.id !in usedEntries && it.isTransferLike
        }
        if (other != null) {
            usedEntries += other.id
            return@map gap.copy(otherSide = other.id)
        }
        val notice = notices.firstOrNull {
            gap.direction == Direction.OUT && it.bank == gap.account.bank && it.cents == gap.cents && it.currency == gap.currency &&
                it.receivedAt in window && it !in usedNotices
        } ?: return@map gap
        usedNotices += notice
        gap.copy(noticed = true)
    }
}

private val Entry.isTransferLike: Boolean
    get() = kind == Kind.TRANSFER || kind == Kind.CARD_PAYMENT || kind == Kind.OTHER

/** Money leaving one of these accounts and arriving in another is one movement, not spending. */
private fun pairOwnTransfers(entries: List<Entry>): Map<String, String> {
    val pairs = mutableMapOf<String, String>()
    val arrivals = entries.filter { it.isTransferLike && it.direction == Direction.IN }
    entries.filter { it.isTransferLike && it.direction == Direction.OUT }.flatMap { out ->
        arrivals.filter {
            it.account != out.account && it.cents == out.cents && it.currency == out.currency &&
                abs(it.receivedAt - out.receivedAt) <= PAIR_WINDOW_MS
        }.map { out to it }
    }.sortedBy { (out, into) -> abs(into.receivedAt - out.receivedAt) }.forEach { (out, into) ->
        if (out.id !in pairs && into.id !in pairs) {
            pairs[out.id] = into.id
            pairs[into.id] = out.id
        }
    }
    return pairs
}

private fun pairReversals(entries: List<Entry>): Map<String, String> {
    val pairs = mutableMapOf<String, String>()
    for (reversal in entries.filter { it.kind == Kind.REVERSAL }) {
        val purchase = entries.lastOrNull {
            it.kind != Kind.REVERSAL && it.direction != reversal.direction && it.account == reversal.account &&
                it.id !in pairs.values && it.cents == reversal.cents && it.currency == reversal.currency &&
                it.receivedAt <= reversal.receivedAt && reversal.receivedAt - it.receivedAt <= REVERSAL_WINDOW_MS
        } ?: continue
        pairs[reversal.id] = purchase.id
    }
    return pairs
}

