package app.mizan.phone

import android.content.Context
import androidx.core.content.edit

/** The person's own choices, the only thing this app keeps. Ids are hashes; no amount or message is stored. */
class Answers(context: Context) {
    private val store = context.getSharedPreferences("answers", Context.MODE_PRIVATE)

    /** Movements from before this moment are history: shown in Mizan, never a notification. */
    val alertsSince: Long get() = store.getLong(SINCE, 0)

    /** The smallest unexplained movement worth interrupting for, in cents. */
    var alertFromCents: Long
        get() = store.getLong(ALERT_FROM, 400_000)
        set(value) = store.edit { putLong(ALERT_FROM, value.coerceIn(100_000, 100_000_000)) }

    fun startAlerts(now: Long) {
        if (alertsSince == 0L) store.edit { putLong(SINCE, now) }
    }

    fun all(): Map<String, String> = store.all.entries
        .filter { it.key.startsWith(ANSWER) }
        .associate { it.key.removePrefix(ANSWER) to it.value.toString() }

    fun answer(id: String, answer: String?) = store.edit {
        if (answer == null) remove(ANSWER + id) else putString(ANSWER + id, answer)
    }

    /** Accounts of someone whose number this once was. Their texts are left out of everything. */
    val notOurs: Set<String> get() = store.all.keys.filter { it.startsWith(NOT_OURS) }.map { it.removePrefix(NOT_OURS) }.toSet()

    fun setNotOurs(account: String, notOurs: Boolean) = store.edit {
        if (notOurs) putBoolean(NOT_OURS + account, true) else remove(NOT_OURS + account)
    }

    fun alerted(id: String): Boolean = store.getBoolean(ALERTED + id, false)

    fun rememberAlert(id: String) = store.edit { putBoolean(ALERTED + id, true) }

    private companion object {
        const val SINCE = "alertsSince"
        const val ALERT_FROM = "alertFromCents"
        const val ANSWER = "answer:"
        const val ALERTED = "alerted:"
        const val NOT_OURS = "notOurs:"
    }
}
