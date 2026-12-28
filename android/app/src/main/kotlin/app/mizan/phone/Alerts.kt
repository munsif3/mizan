package app.mizan.phone

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Telephony.Sms
import app.mizan.phone.texts.BANK_SENDERS
import app.mizan.phone.texts.Direction
import app.mizan.phone.texts.MissingMovement
import app.mizan.phone.texts.dayOf
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.Executors

private const val CHANNEL = "missing"
private const val JOB_ID = 1

/** Time for the messages app to file the new text, and for the ones sent with it to land. */
private const val SETTLE_MS = 20_000L

/** A bank text just arrived, so the balances may now show something no text mentioned. */
class TextArrived : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Sms.Intents.SMS_RECEIVED_ACTION) return
        val fromBank = Sms.Intents.getMessagesFromIntent(intent).orEmpty()
            .any { it?.displayOriginatingAddress in BANK_SENDERS }
        if (!fromBank) return
        context.getSystemService(JobScheduler::class.java).schedule(
            JobInfo.Builder(JOB_ID, ComponentName(context, BalanceCheck::class.java))
                .setMinimumLatency(SETTLE_MS)
                .setOverrideDeadline(SETTLE_MS * 6)
                .build(),
        )
    }
}

class BalanceCheck : JobService() {
    private val worker = Executors.newSingleThreadExecutor()

    override fun onStartJob(params: JobParameters): Boolean {
        worker.execute {
            // A failure here must not take the app down; opening Mizan runs the same check again.
            val failed = runCatching { alertNewQuestions(applicationContext) }.isFailure
            jobFinished(params, failed)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }
}

/** Movements worth interrupting for: large, unexplained, unanswered, and new since alerts began. */
fun newQuestions(missing: List<MissingMovement>, answers: Answers): List<MissingMovement> = missing.filter {
    it.before >= answers.alertsSince && it.currency == "LKR" && it.cents >= answers.alertFromCents &&
        it.otherSide == null && !it.noticed && !answers.alerted(it.id) && it.id !in answers.all()
}

fun alertNewQuestions(context: Context) {
    val answers = Answers(context)
    if (!canReadTexts(context) || answers.alertsSince == 0L) return
    if (Build.VERSION.SDK_INT >= 33 &&
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.alerts_channel), NotificationManager.IMPORTANCE_HIGH),
    )
    for (question in newQuestions(readPhone(context).missing, answers)) {
        manager.notify(question.id, 0, question.notification(context))
        answers.rememberAlert(question.id)
    }
}

private fun MissingMovement.notification(context: Context): Notification {
    val amount = (if (approximate) "About Rs " else "Rs ") + NumberFormat.getIntegerInstance(Locale.ENGLISH).format(cents / 100)
    val name = "${account.bank.label} ending ${account.ending}"
    val open = PendingIntent.getActivity(
        context, 0,
        Intent(context, MainActivity::class.java).putExtra(MainActivity.FROM_ALERT, true),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    fun builder() = Notification.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_alert)
        .setAutoCancel(true)
        .setContentIntent(open)
    return builder()
        .setContentTitle(context.getString(if (direction == Direction.OUT) R.string.alert_out else R.string.alert_in, amount, name))
        .setContentText(context.getString(R.string.alert_body, shortDay(after), shortDay(before)))
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        // The lock screen says there is a question, not how much or where.
        .setPublicVersion(builder().setContentTitle(context.getString(R.string.alert_private)).build())
        .build()
}

private fun shortDay(time: Long): String =
    LocalDate.parse(dayOf(time)).format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH))
