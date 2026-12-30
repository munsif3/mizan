package app.mizan.phone.texts

import kotlin.math.abs
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Made-up accounts and amounts, in the banks' own layouts. */
class PhoneReportTest {
    private fun account(at: String, amount: String, sign: String, balance: String, label: String = "Other Bank Transfer (CEFTS)") =
        BankText("NationsSMS", at(at), "$label was performed on your Account No. 100***2222 for LKR $amount $sign. Current Bal LKR $balance Call 0110000000")

    private fun card(at: String, amount: String, balance: String, currency: String = "LKR", shop: String = "EXAMPLE SHOP") =
        BankText("NationsSMS", at(at), "Transaction Approved on your Card 400000*****1111 for $currency $amount at $shop Available Bal LKR $balance Call 0110000000")

    private fun cardPayment(at: String, amount: String) =
        BankText("NationsSMS", at(at), "Thank you for your payment of LKR $amount made to Card # 400000*****1111 on 1-1-2020.")

    private fun peoples(at: String, way: String, amount: String, balance: String?) =
        BankText("PeoplesBank", at(at), "Dear EXAMPLE, Your A/C 100-****5555 has been $way by Rs. $amount (Transfer @ 08:00 10/12/2026)." + (balance?.let { "\nAv Bal: Rs. $it Call 1961" } ?: ""))

    private fun rupees(cents: Long) = "${cents / 100}.${(cents % 100).toString().padStart(2, '0')}"

    private fun effects(report: PhoneReport) = report.missing.map { if (it.direction == Direction.OUT) -it.cents else it.cents }

    @Test fun `balances that follow on leave nothing to ask`() {
        val report = buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "9000.00"),
            account("2026-12-02T09:00", "500.00", "CR", "9500.00"),
            account("2026-12-03T09:00", "0.05", "DR", "9499.95"),
        ))
        assertEquals(3, report.entries.size)
        assertTrue(report.missing.isEmpty())
    }

    @Test fun `a movement with no text is found by the next balance, to the cent`() {
        val report = buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "900000.00"),
            account("2026-12-06T09:00", "500.00", "DR", "649499.99"),
        ))
        val gap = report.missing.single()
        assertEquals(25_000_001L, gap.cents)
        assertEquals(Direction.OUT, gap.direction)
        assertEquals(at("2026-12-01T09:00"), gap.after)
        assertEquals(at("2026-12-06T09:00"), gap.before)
        assertFalse(gap.approximate)
    }

    @Test fun `swapped and very late texts are put back in order`() {
        assertTrue(buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "9000.00"),
            account("2026-12-02T09:00", "25.00", "DR", "8475.00", "CEFTS CHARGES"),
            account("2026-12-02T09:01", "500.00", "DR", "8500.00"),
        )).missing.isEmpty())
        // Arrives two days after the texts that followed it, as it can when roaming.
        assertTrue(buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "9000.00"),
            account("2026-12-02T09:00", "50.00", "DR", "8850.00"),
            account("2026-12-02T10:00", "50.00", "DR", "8800.00"),
            account("2026-12-04T09:00", "100.00", "DR", "8900.00"),
            account("2026-12-05T09:00", "100.00", "DR", "8700.00"),
        )).missing.isEmpty())
    }

    @Test fun `a silent movement before swapped texts is one question of the right size`() {
        // 30,000 leaves without a text. Then a transfer and its fee arrive the wrong way round.
        val report = buildReport(listOf(
            account("2026-12-01T06:00", "1000.00", "DR", "100000.00"),
            account("2026-12-01T13:42:00", "25.00", "DR", "64975.00", "CEFTS CHARGES"),
            account("2026-12-01T13:42:05", "5000.00", "DR", "65000.00"),
            account("2026-12-01T22:00", "4975.00", "DR", "60000.00"),
            account("2026-12-07T22:00", "10000.00", "DR", "50000.00"),
        ))
        assertEquals(listOf(-3_000_000L), effects(report))
        assertEquals(at("2026-12-01T06:00"), report.missing.single().after)
        assertEquals(at("2026-12-01T13:42:05"), report.missing.single().before)
    }

    @Test fun `money that comes in and goes straight out is not a question when the texts swap`() {
        assertTrue(buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "50000.00"),
            account("2026-12-08T09:16:00", "80000.00", "DR", "50000.00", "Credit Card Payment"),
            account("2026-12-08T09:16:01", "80000.00", "CR", "130000.00"),
            account("2026-12-09T09:00", "1000.00", "DR", "49000.00"),
        )).missing.isEmpty())
    }

    @Test fun `a refund within seconds leaves the same balance twice and that is no puzzle`() {
        val report = buildReport(listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "50000.00"),
            account("2026-12-01T23:24:22", "2000.00", "DR", "48000.00"),
            account("2026-12-01T23:24:23", "700.00", "DR", "47300.00"),
            account("2026-12-01T23:24:24", "700.00", "CR", "48000.00"),
            account("2026-12-01T23:24:25", "700.00", "DR", "47300.00"),
            account("2026-12-01T23:24:26", "300.00", "DR", "47000.00"),
        ))
        assertTrue(report.missing.isEmpty())
        assertEquals(6, report.entries.size)
    }

    @Test fun `swapped texts at the very beginning are not a missing movement`() {
        assertTrue(buildReport(listOf(
            account("2026-12-01T13:42:00", "25.00", "DR", "64975.00", "CEFTS CHARGES"),
            account("2026-12-01T13:42:05", "5000.00", "DR", "65000.00"),
            account("2026-12-01T22:00", "4975.00", "DR", "60000.00"),
        )).missing.isEmpty())
    }

    @Test fun `a text the bank sends twice counts once`() {
        // Straight away, and again after a later purchase.
        for (again in listOf("2026-12-02T09:02", "2026-12-02T20:00")) {
            val report = buildReport(listOf(
                account("2026-12-01T09:00", "1000.00", "DR", "295000.00"),
                account("2026-12-02T09:00", "65000.00", "DR", "230000.00"),
                account(again, "65000.00", "DR", "230000.00"),
                account("2026-12-02T10:00", "91000.00", "DR", "139000.00"),
                account("2026-12-03T09:00", "5000.00", "DR", "44000.00"),
            ))
            assertEquals(4, report.entries.size)
            assertEquals(listOf(-9_000_000L), effects(report))
            assertEquals(4_400_000L, report.accounts.single().lastBalanceCents)
        }
        val abroad = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "50000.00"),
            card("2026-12-02T09:00", "10.00", "46900.00", "USD"),
            card("2026-12-02T09:01", "10.00", "46900.00", "USD"),
        ))
        assertEquals(2, abroad.entries.size)
        assertTrue(abroad.missing.isEmpty())
    }

    private fun dfcc(at: String, way: String, amount: String, balance: String, reference: String) =
        BankText("DFCC Info", at(at), "Your A/C No: 1000****4444 is $way with LKR $amount on ${at.take(10)} ref: $reference. Your bal is LKR $balance. If not done by you call 0110000000")

    @Test fun `texts sent together that both print the final balance are not two missing movements`() {
        val before = dfcc("2026-12-01T09:00", "credited", "1,000.00", "10,000.00", "CEFTS Transfer")
        val into = dfcc("2026-12-20T13:01:20", "credited", "90,000.00", "20,000.00", "CEFTS Transfer")
        val out = dfcc("2026-12-20T13:01:22", "debited", "80,000.00", "20,000.00", "Credit Card Payment")
        val after = dfcc("2026-12-27T07:00", "credited", "50.00", "20,050.00", "Interest")
        for (order in listOf(listOf(into, out), listOf(out.copy(receivedAt = into.receivedAt), into.copy(receivedAt = out.receivedAt)))) {
            val report = buildReport(listOf(before) + order + after)
            assertTrue(report.missing.isEmpty())
            assertEquals(4, report.entries.size)
            assertEquals(2_005_000L, report.accounts.single().lastBalanceCents)
        }

        // Sent again, soon or later, neither counts twice.
        for (minutes in listOf(1, 90)) {
            val again = listOf(into, out).map { it.copy(receivedAt = it.receivedAt + minutes * 60_000L) }
            val report = buildReport(listOf(before, into, out) + again + after)
            assertTrue(report.missing.isEmpty())
            assertEquals(4, report.entries.size)
        }

        // Something silent before them is still found, once and at its own size.
        val silent = buildReport(listOf(before.copy(body = before.body.replace("10,000.00", "15,000.00")), into, out, after))
        assertEquals(listOf(-500_000L), effects(silent))
    }

    @Test fun `buying the same thing again after the money came back counts twice`() {
        val refunded = buildReport(listOf(
            card("2026-12-01T09:00", "500.00", "9500.00"),
            account("2026-12-01T09:30", "500.00", "DR", "9500.00"),
            account("2026-12-01T10:00", "500.00", "CR", "10000.00"),
            account("2026-12-01T11:00", "500.00", "DR", "9500.00"),
        ))
        assertEquals(4, refunded.entries.size)
        assertTrue(refunded.missing.isEmpty())
        // The payment text prints no balance, so only the arithmetic shows it.
        val paid = buildReport(listOf(
            card("2026-12-01T09:00", "500.00", "9500.00"),
            cardPayment("2026-12-01T10:00", "500.00"),
            card("2026-12-01T11:00", "500.00", "9500.00"),
        ))
        assertEquals(3, paid.entries.size)
        assertTrue(paid.missing.isEmpty())
        // The same purchase twice in a row still leaves two different balances.
        assertEquals(2, buildReport(listOf(
            card("2026-12-01T09:00", "500.00", "9500.00"), card("2026-12-01T09:01", "500.00", "9000.00"),
        )).entries.size)
    }

    @Test fun `a card payment explains the balance even when it posts days later`() {
        assertTrue(buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "50000.00"),
            cardPayment("2026-12-02T09:00", "30,000.00"),
            card("2026-12-02T18:00", "500.00", "49500.00"),
            card("2026-12-05T09:00", "500.00", "79000.00"),
        )).missing.isEmpty())
    }

    @Test fun `a payment that never shows up is reported`() {
        val report = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "50000.00"),
            cardPayment("2026-12-02T09:00", "30,000.00"),
            card("2026-12-02T18:00", "500.00", "49500.00"),
            card("2026-12-20T09:00", "500.00", "49000.00"),
        ))
        assertEquals(listOf(-3_000_000L), effects(report))
    }

    @Test fun `a payment and a missing purchase in one step are told apart`() {
        val report = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "50000.00"),
            cardPayment("2026-12-02T09:00", "30,000.00"),
            card("2026-12-03T09:00", "500.00", "67500.00"),
        ))
        assertEquals(listOf(-1_200_000L), effects(report))
    }

    @Test fun `a foreign purchase takes its rupees from the balance`() {
        val report = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "100000.00"),
            card("2026-12-02T09:00", "20.00", "93700.00", currency = "USD"),
            card("2026-12-03T09:00", "700.00", "93000.00"),
        ))
        assertTrue(report.missing.isEmpty())
        assertEquals(630_000L, report.entries.single { it.currency == "USD" }.settledCents)
    }

    @Test fun `a large movement cannot hide behind a small foreign purchase`() {
        val report = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "500000.00"),
            card("2026-12-02T09:00", "10.00", "296900.00", currency = "USD"),
        ))
        val gap = report.missing.single()
        assertTrue(gap.approximate)
        assertEquals(20_000_000L, gap.cents)
        assertNull(report.entries.single { it.currency == "USD" }.settledCents)
    }

    @Test fun `a currency with no known rate is raised rather than assumed`() {
        val report = buildReport(listOf(
            card("2026-12-01T09:00", "1000.00", "500000.00"),
            card("2026-12-02T09:00", "10.00", "296900.00", currency = "ZZZ"),
        ))
        assertTrue(report.missing.single().approximate)
    }

    @Test fun `own transfers are paired once and explain a silent account`() {
        val paired = buildReport(listOf(
            account("2026-12-10T08:00", "20000.00", "DR", "80000.00"),
            peoples("2026-12-10T08:01", "credited", "20,000.00", "25,000.00"),
            peoples("2026-12-10T12:00", "credited", "20,000.00", "45,000.00"),
        ))
        assertEquals(2, paired.ownTransfers.size)
        assertTrue(paired.missing.isEmpty())

        val silent = buildReport(listOf(
            account("2026-12-09T08:00", "10.00", "DR", "100000.00"),
            peoples("2026-12-10T08:01", "credited", "20,000.00", "25,000.00"),
            account("2026-12-12T08:00", "10.00", "DR", "79990.00"),
        ))
        assertEquals(silent.entries.single { it.account.bank == Bank.PEOPLES }.id, silent.missing.single().otherSide)
    }

    @Test fun `the bank's second notice explains a missing transfer once`() {
        val report = buildReport(listOf(
            account("2026-12-09T08:00", "10.00", "DR", "100000.00"),
            BankText("NationsSMS", at("2026-12-10T08:00"), "Dear Customer, Funds successfully transferred! 1002222 to 8001234 for LKR 20,000.00 on 10-12-2026"),
            account("2026-12-12T08:00", "10.00", "DR", "79990.00"),
            account("2026-12-13T08:00", "10.00", "DR", "59980.00"),
        ))
        assertEquals(listOf(true, false), report.missing.map { it.noticed })
    }

    @Test fun `a reversal cancels one purchase`() {
        val report = buildReport(listOf(
            BankText("DFCC Alerts", at("2026-12-10T08:00"), "ALERT CR CARD: EXAMPLE TAXI CARD**3333 DEBITED LKR 900.00 ON (10/Dec/2026 08:00) AUTHCODE 000001 AVBAL LKR 1,000.00 IF NOT YOU CALL 0110000000"),
            BankText("DFCC Alerts", at("2026-12-10T09:00"), "REVERSAL ALERT CR CARD: EXAMPLE TAXI CARD **3333 LKR 900.00 HAS BEEN REVERSED ON (10/Dec/2026 09:00) AUTHCODE 000001 AVBAL LKR 1,900.00 IF NOT YOU CALL 0110000000"),
        ))
        assertEquals(1, report.reversals.size)
        assertTrue(report.missing.isEmpty())
    }

    @Test fun `a text that names no account joins the only one that bank has`() {
        val report = buildReport(listOf(
            BankText("COMBANK", at("2026-12-10T08:00"), "Credit for Rs. 40,000.00 to 8000001234 at 10:15 at DIGITAL BANKING DIVISION"),
            BankText("COMBANK", at("2026-12-10T09:00"), "Transfer within ComBank in the amount of LKR 15,000.00 was received on 10/12/2026 from the ComBank Digital."),
        ))
        assertEquals("1234", report.accounts.single().account.ending)
        assertNull(report.accounts.single().lastBalanceCents)
    }

    private fun ntb(time: String, masked: String, amount: String, sign: String, balance: String) = BankText(
        "NationsSMS", at(time), "CEFTS Transfer was performed on your Account No $masked for LKR $amount $sign Current Bal LKR $balance for any inquiry 0110000000",
    )

    @Test fun `one account shown with three digits and with four is one account`() {
        val report = buildReport(listOf(
            ntb("2026-03-01T09:00", "XXXXX234", "1,000.00", "CR", "50,000.00"),
            ntb("2026-05-01T09:00", "0xxxx1234", "20,000.00", "DR", "30,000.00"),
            ntb("2026-08-01T09:00", "0xxxx1234", "10,000.00", "DR", "20,000.00"),
            ntb("2026-11-01T09:00", "XXXXX234", "5,000.00", "DR", "15,000.00"),
        ))
        assertEquals("1234", report.accounts.single().account.ending)
        assertTrue(report.missing.isEmpty())
    }

    @Test fun `an account that is not ours leaves no trace, and the others stay`() {
        val texts = listOf(
            ntb("2026-03-01T09:00", "0xxxx1234", "1,000.00", "CR", "50,000.00"),
            ntb("2026-03-02T09:00", "0xxxx1234", "1,000.00", "DR", "20,000.00"),
            ntb("2026-03-02T09:10", "XXXXX234", "1,000.00", "DR", "19,000.00"),
            ntb("2026-03-03T09:00", "0xxxx7777", "1,000.00", "CR", "90,000.00"),
        )
        assertEquals(1, buildReport(texts).missing.size)
        val report = buildReport(texts, notOurs = setOf("NTB|account|1234"))
        assertEquals(listOf("7777"), report.accounts.map { it.account.ending })
        assertEquals(1, report.entries.size)
        assertTrue(report.missing.isEmpty())
    }

    @Test fun `three digits that fit two accounts are never guessed`() {
        val report = buildReport(listOf(
            ntb("2026-03-01T09:00", "0xxxx1234", "1,000.00", "CR", "50,000.00"),
            ntb("2026-03-02T09:00", "0xxxx9234", "1,000.00", "CR", "70,000.00"),
            ntb("2026-03-03T09:00", "XXXXX234", "1,000.00", "CR", "90,000.00"),
        ))
        assertEquals(listOf("1234", "234", "9234"), report.accounts.map { it.account.ending })
    }

    @Test fun `a transfer and its charge in one text leave nothing to ask, even when the text comes twice`() {
        fun amana(time: String, body: String) = BankText("Amana Bank", at(time), "$body Tel 0110000000")
        val transfer = "IB CEFTS Trf for LKR 5,000.00 and Charges of LKR 25.00 (EXAMPLE) debited to your A/C ***6666. Avail Bal LKR 94,975.00."
        val report = buildReport(listOf(
            amana("2026-12-01T09:00", "Inward CEFTS Trf of LKR 1,000.00 (EXAMPLE)  from: A PERSON credited to your A/C ***6666. Avail Bal LKR 100,000.00."),
            amana("2026-12-02T09:00", transfer),
            amana("2026-12-02T09:05", transfer),
            amana("2026-12-03T09:00", "Inward CEFTS Trf of LKR 1,000.00 (EXAMPLE)  from: A PERSON credited to your A/C ***6666. Avail Bal LKR 95,975.00."),
        ))
        assertTrue(report.missing.isEmpty())
        assertEquals(listOf(100_000L, 500_000L, 2_500L, 100_000L), report.entries.map { it.cents })
    }

    @Test fun `unread wording is counted per bank and other senders never appear`() {
        val report = buildReport(listOf(
            BankText("Seylan Bank", at("2026-12-10T08:00"), "LKR 5,000.00 has been debited in a new layout"),
            BankText("Example Friend", at("2026-12-10T09:00"), "LKR 5,000.00 has been debited"),
        ))
        assertEquals(listOf(BankSummary(Bank.SEYLAN, at("2026-12-10T08:00"), listOf(at("2026-12-10T08:00")))), report.banks)
        assertTrue(report.entries.isEmpty())
    }

    /**
     * Made-up accounts with silent movements, whose texts arrive swapped, late, twice, or
     * together with one shared balance. The report must name exactly the silent money.
     */
    @Test fun `whatever order texts arrive in, only the silent money is missing`() {
        val random = Random(20261228)
        repeat(3_000) { round ->
            fun amount() = random.nextLong(100, 9_000_000)
            var time = at("2026-01-01T09:00")
            var balance = 5_000_000_000L
            var silent = 0L
            val expected = mutableListOf<Long>()
            val texts = mutableListOf<BankText>()
            var count = 0
            fun text(effect: Long, printed: Long) = "Transfer was performed on your Account No. 100***2222 for LKR ${rupees(abs(effect))} ${if (effect < 0) "DR" else "CR"}. Current Bal LKR ${rupees(printed)} Call 0110000000"
            fun move(): Long = (if (random.nextInt(4) == 0) 1 else -1) * amount()
            repeat(random.nextInt(5, 40)) {
                time += random.nextLong(1, 30) * 3_600_000L
                if (count > 0 && random.nextInt(8) == 0) move().let { silent += it; balance += it; return@repeat }
                val afterSilence = silent != 0L
                if (afterSilence) { expected += silent; silent = 0 }
                val first = move()
                if (random.nextInt(12) == 0) {
                    // Bought twice within seconds and one of them refunded: the same balance is left twice.
                    val second = -amount()
                    balance += first
                    listOf(text(first, balance), text(second, balance + second), text(-second, balance)).shuffled(random)
                        .forEachIndexed { index, body -> texts += BankText("NationsSMS", time + index * 2_000L, body) }
                    count += 3
                } else if (random.nextInt(5) > 0) {
                    balance += first
                    val late = if (count > 0 && !afterSilence && random.nextInt(10) == 0) random.nextLong(1, 48) * 3_600_000L else 0
                    texts += BankText("NationsSMS", time + late, text(first, balance))
                    count++
                    if (random.nextInt(12) == 0) texts += texts.last().copy(receivedAt = time + late + random.nextLong(1, 600) * 60_000L)
                } else {
                    val second = move()
                    val shared = random.nextBoolean()
                    val middle = balance + first
                    balance = middle + second
                    val pair = listOf(text(first, if (shared) balance else middle), text(second, balance)).let { if (random.nextBoolean()) it.reversed() else it }
                    pair.forEachIndexed { index, body -> texts += BankText("NationsSMS", time + index * 4_000L, body) }
                    count += 2
                }
            }
            val report = buildReport(texts.shuffled(random))
            assertEquals("round $round", expected, effects(report))
            assertEquals("round $round", count, report.entries.size)
        }
    }

    @Test(timeout = 20_000) fun `a busy account of repeating round amounts does not hold up the phone`() {
        val random = Random(7)
        var balance = 100_000_000L
        val texts = List(3_000) { index ->
            val effect = random.nextLong(-4, 5).let { if (it == 0L) 1 else it } * 500_000
            balance += effect
            BankText("NationsSMS", at("2026-01-01T09:00") + (index + random.nextInt(4)) * 3 * 3_600_000L, "Transfer was performed on your Account No. 100***2222 for LKR ${rupees(abs(effect))} ${if (effect < 0) "DR" else "CR"}. Current Bal LKR ${rupees(balance)} Call 0110000000")
        }
        assertTrue(buildReport(texts).entries.isNotEmpty())
    }

    @Test fun `the same messages always give the same answer`() {
        val texts = listOf(
            account("2026-12-01T09:00", "1000.00", "DR", "900000.00"),
            account("2026-12-06T09:00", "500.00", "DR", "649500.00"),
        )
        assertEquals(buildReport(texts), buildReport(texts.reversed()))
    }
}
