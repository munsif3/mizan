package app.mizan.phone

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony.Sms
import app.mizan.phone.texts.BANK_SENDERS
import app.mizan.phone.texts.BankText
import app.mizan.phone.texts.PhoneReport
import app.mizan.phone.texts.buildReport

private const val DAY_MS = 24L * 60 * 60 * 1000

/** Two complete months closed late, a statement cycle before them, and room to spare. */
private const val WINDOW_DAYS = 400L

fun canReadTexts(context: Context): Boolean =
    context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED

/**
 * Read bank messages and nothing else. The senders are part of the query, so
 * Android never hands this app anyone's personal messages. Nothing is written.
 */
fun readPhone(context: Context, now: Long = System.currentTimeMillis()): PhoneReport {
    val senders = BANK_SENDERS.keys.toList()
    val texts = mutableListOf<BankText>()
    context.contentResolver.query(
        Sms.Inbox.CONTENT_URI,
        arrayOf(Sms.ADDRESS, Sms.DATE, Sms.BODY),
        "${Sms.DATE} >= ? AND ${Sms.ADDRESS} IN (${senders.joinToString(",") { "?" }})",
        arrayOf((now - WINDOW_DAYS * DAY_MS).toString()) + senders,
        "${Sms.DATE} ASC",
    )?.use { cursor ->
        while (cursor.moveToNext()) {
            texts += BankText(cursor.getString(0).orEmpty(), cursor.getLong(1), cursor.getString(2).orEmpty())
        }
    }
    return buildReport(texts, Answers(context).notOurs)
}
