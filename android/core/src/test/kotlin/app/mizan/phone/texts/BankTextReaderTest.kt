package app.mizan.phone.texts

import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every message here is made up: invented shops, names, numbers and amounts in each bank's layout. */
class BankTextReaderTest {
    private val arrived = at("2026-12-10T09:30")

    private fun entry(sender: String, body: String, receivedAt: Long = arrived): Entry {
        val reading = readBankText(BankText(sender, receivedAt, body))
        assertTrue("Expected a movement, got $reading", reading is Reading.Movement)
        return (reading as Reading.Movement).entry
    }

    private fun check(
        entry: Entry, account: AccountKey, cents: Long, direction: Direction, kind: Kind, place: String,
        balance: Long?, date: String = "2026-12-10", currency: String = "LKR",
    ) {
        assertEquals(account, entry.account)
        assertEquals(cents, entry.cents)
        assertEquals(direction, entry.direction)
        assertEquals(kind, entry.kind)
        assertEquals(place, entry.place)
        assertEquals(balance, entry.balanceCents)
        assertEquals(date, entry.date)
        assertEquals(currency, entry.currency)
    }

    private val ntbCard = AccountKey(Bank.NTB, AccountType.CARD, "1111")
    private val ntbAccount = AccountKey(Bank.NTB, AccountType.ACCOUNT, "2222")
    private val dfccCard = AccountKey(Bank.DFCC, AccountType.CARD, "3333")
    private val dfccAccount = AccountKey(Bank.DFCC, AccountType.ACCOUNT, "4444")
    private val peoples = AccountKey(Bank.PEOPLES, AccountType.ACCOUNT, "5555")

    @Test fun `NTB card purchase`() = check(
        entry("NationsSMS", "Transaction Approved on your Card 400000*****1111 for LKR 1,234.50 at EXAMPLE GROCER COLOMBO. Available Bal LKR 98765.50 Call 0110000000 for more info."),
        ntbCard, 123_450, Direction.OUT, Kind.PURCHASE, "EXAMPLE GROCER COLOMBO", 9_876_550,
    )

    @Test fun `a foreign card purchase keeps its own currency and leaves the rupee balance out of the sum`() {
        val entry = entry("NationsSMS", "Transaction Approved on your Card 400000*****1111 for USD 12.99 at EXAMPLE APP STORE Available Bal LKR 90000.00 Call 0110000000")
        check(entry, ntbCard, 1_299, Direction.OUT, Kind.PURCHASE, "EXAMPLE APP STORE", 9_000_000, currency = "USD")
        assertNull(entry.effect)
    }

    @Test fun `NTB account movements`() {
        check(
            entry("NationsSMS", "Within The Bank Transfer was performed on your Account No. 100***2222 for LKR 25000.00 DR on 9 Dec 2026 7:15 PM. Current Bal LKR 75000.25 Call 0110000000 for info."),
            ntbAccount, 2_500_000, Direction.OUT, Kind.TRANSFER, "Within The Bank Transfer", 7_500_025, "2026-12-09",
        )
        check(
            entry("Nations SMS", "ATM CASH WITHDRAWAL LANKAPAYwas performed on your Account No. 100***2222 for LKR 40000.00DR. Current Bal LKR 35000.25 Call 0110000000"),
            ntbAccount, 4_000_000, Direction.OUT, Kind.CASH, "ATM CASH WITHDRAWAL LANKAPAY", 3_500_025,
        )
        check(
            entry("NationsSMS", "CEFTS CHARGES was performed on your Account No. 100***2222 for LKR 25.00 DR. Current Bal LKR 34975.25 Call 0110000000"),
            ntbAccount, 2_500, Direction.OUT, Kind.FEE, "CEFTS CHARGES", 3_497_525,
        )
        check(
            entry("NationsSMS", "A TRANSACTION of LKR 1,500.00 was approved on your A/C No. 100***2222 at EXAMPLE PHARMACY. Current Bal LKR 33475.25"),
            ntbAccount, 150_000, Direction.OUT, Kind.PURCHASE, "EXAMPLE PHARMACY", 3_347_525,
        )
    }

    @Test fun `NTB foreign currency account`() {
        val entry = entry("NationsSMS", "FUND TRANSFER was performed on your Account No. 100***2222 for USD 500.00 CR. Current Bal USD 1500.00 Call 0110000000 for info.")
        check(entry, ntbAccount, 50_000, Direction.IN, Kind.TRANSFER, "FUND TRANSFER", 150_000, currency = "USD")
        assertEquals(50_000L, entry.effect)
    }

    @Test fun `NTB card payment has no balance`() = check(
        entry("NationsSMS", "Thank you for your payment of LKR 50,000.00 made to Card # 400000*****1111 on 8-12-2026."),
        ntbCard, 5_000_000, Direction.IN, Kind.CARD_PAYMENT, "Card payment", null, "2026-12-08",
    )

    @Test fun `NTB card reversal comes back in`() = check(
        entry("NationsSMS", "Transaction Reversal Accepted on your Card 400000*****1111 for LKR 1,234.50 at EXAMPLE GROCER COLOMBO Available Bal LKR 100000.00  Call 0110000000 for more info."),
        ntbCard, 123_450, Direction.IN, Kind.REVERSAL, "EXAMPLE GROCER COLOMBO", 10_000_000,
    )

    @Test fun `DFCC card takes the shop from before the card number`() {
        check(
            entry("DFCC Alerts", "ALERT CR CARD: EXAMPLE CARD SHOP KANDY CARD**3333 DEBITED LKR 2,500.00 ON (10/Dec/2026 09:29) AUTHCODE 000001 AVBAL LKR  150,000.00 IF NOT YOU CALL 0110000000"),
            dfccCard, 250_000, Direction.OUT, Kind.PURCHASE, "EXAMPLE CARD SHOP KANDY", 15_000_000,
        )
        check(
            entry("DFCC Info", "ALERT CR CARD: Credit Transfer CARD **3333 CREDITED LKR 20,000.00 ON (10/Dec/2026 09:29) AUTHCODE 000002 AVBAL LKR 170,000.00 IF NOT YOU CALL 0110000000"),
            dfccCard, 2_000_000, Direction.IN, Kind.CARD_PAYMENT, "Credit Transfer", 17_000_000,
        )
    }

    @Test fun `an amount under one rupee is printed without its zero`() = check(
        entry("DFCC Alerts", "ALERT CR CARD: EXAMPLE *TRIAL SHOP CARD**3333 DEBITED LKR .50 ON (10/Dec/2026 09:29) AUTHCODE 000001 AVBAL LKR  149,999.50 IF NOT YOU CALL 0110000000"),
        dfccCard, 50, Direction.OUT, Kind.PURCHASE, "EXAMPLE *TRIAL SHOP", 14_999_950,
    )

    @Test fun `DFCC reversals come back in`() {
        check(
            entry("DFCC Alerts", "REVERSAL ALERT CR CARD: EXAMPLE TAXI CARD **3333 LKR 900.00 HAS BEEN REVERSED ON (10/Dec/2026 09:29) AUTHCODE 000003 AVBAL LKR 170,900.00 IF NOT YOU CALL 0110000000"),
            dfccCard, 90_000, Direction.IN, Kind.REVERSAL, "EXAMPLE TAXI", 17_090_000,
        )
        check(
            entry("DFCC Info", "Dear Valued Customer, a transaction of LKR 1,200.00 on your card **3333 at EXAMPLE CAFE was reversed on 09/Dec/2026 | Available Balance: LKR 172,100.00. If you did not carry this out, please call 0110000000."),
            dfccCard, 120_000, Direction.IN, Kind.REVERSAL, "EXAMPLE CAFE", 17_210_000, "2026-12-09",
        )
    }

    @Test fun `DFCC account`() = check(
        entry("DFCC Info", "Your A/C No: 1000****4444 is credited with LKR 30,000.00 on 10 Dec 2026 ref: CEFTS Transfer Example Person. Your bal is LKR 45,000.00. If not done by you call 0110000000"),
        dfccAccount, 3_000_000, Direction.IN, Kind.TRANSFER, "CEFTS Transfer Example Person", 4_500_000,
    )

    @Test fun `People's with and without a place or a balance`() {
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C 100-****5555 has been debited by Rs. 20,000.00 (ATM Withdrawal @ 18:05 09/12/2026 at EXAMPLE TOWN).\nAv Bal: Rs. 5,000.00 Call 1961"),
            peoples, 2_000_000, Direction.OUT, Kind.CASH, "EXAMPLE TOWN", 500_000, "2026-12-09",
        )
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C 100-****5555 has been Credited by Rs. 1,000.00 (Transfer @ 08:00 10/12/2026)."),
            peoples, 100_000, Direction.IN, Kind.TRANSFER, "Transfer", null,
        )
    }

    @Test fun `People's account number in brackets is the same account`() {
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C (100-2000******5555) has been debited by Rs. 20,000.00 (ATM @18:05 09/12/2026 at EXAMPLE TOWN Of PB).[Av_Bal: Rs. 5,000.00 as of SMS]"),
            peoples, 2_000_000, Direction.OUT, Kind.CASH, "EXAMPLE TOWN Of PB", 500_000, "2026-12-09",
        )
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C (100-2000******5555) has been Credited by Rs. 12.34 (Credit Interest at 23:05 09/12/2026). Thank You for Banking with Us-Peoples Bank"),
            peoples, 1_234, Direction.IN, Kind.INTEREST, "Credit Interest", null, "2026-12-09",
        )
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C (100-2000******5555) has been debited by Rs. 600.00 (Transfer Debit Card Annual FEE  at 23:05 09/12/2026). Thank You-Peoples Bank"),
            peoples, 60_000, Direction.OUT, Kind.FEE, "Transfer Debit Card Annual FEE", null, "2026-12-09",
        )
        check(
            entry("PeoplesBank", "Dear EXAMPLE, Your A/C 100-2000****5555 has been debited by Rs. 700.00 (LPAY TFR @09:15 10/12/2026).[Av_Bal: Rs. 4,300.00 at the time of SMS generated]"),
            peoples, 70_000, Direction.OUT, Kind.TRANSFER, "LPAY TFR", 430_000,
        )
    }

    @Test fun `Commercial only ever reads instructions as money out`() {
        check(
            entry("COMBANK", "Credit for Rs. 40,000.00 to 8000001234 at 10:15 at DIGITAL BANKING DIVISION"),
            AccountKey(Bank.COMMERCIAL, AccountType.ACCOUNT, "1234"), 4_000_000, Direction.IN, Kind.TRANSFER, "DIGITAL BANKING DIVISION", null,
        )
        check(
            entry("COMBANK", "SMS Alert Annual Fee Debit for Rs. 300.00 to 8000001234 at 10:15 at HEAD OFFICE"),
            AccountKey(Bank.COMMERCIAL, AccountType.ACCOUNT, "1234"), 30_000, Direction.OUT, Kind.FEE, "SMS Alert Annual Fee", null,
        )
        check(
            entry("COMBANKDIGI", "Transfer within ComBank in the amount of LKR 15,000.00 was received on 10/12/2026 from the ComBank Digital."),
            AccountKey(Bank.COMMERCIAL, AccountType.ACCOUNT, ""), 1_500_000, Direction.OUT, Kind.TRANSFER, "Transfer within ComBank", null,
        )
    }

    @Test fun `Amana transfers and profit`() {
        val amana = AccountKey(Bank.AMANA, AccountType.ACCOUNT, "6666")
        check(
            entry("Amana Bank", "Standing Order for Example Savings LKR 10,000.00 debited from your A/C ***6666. Avail. Bal. LKR 90,000.00"),
            amana, 1_000_000, Direction.OUT, Kind.TRANSFER, "Standing order", 9_000_000,
        )
        check(
            entry("Amana Bank", "Transfer of LKR 5,000.00 (CEFTS) from: Example Person credited to your A/C ***6666. Avail Bal LKR 95,000.00"),
            amana, 500_000, Direction.IN, Kind.TRANSFER, "Transfer in", 9_500_000,
        )
        check(
            entry("AmanaDigi", "Profit of your Savings A/C ***6666 has been credited to A/C ***6666. Profit Amount (Subject to Withholding Tax)LKR 321.09. Call 0110000000"),
            amana, 32_109, Direction.IN, Kind.INTEREST, "Profit", null,
        )
    }

    @Test fun `Amana's older layouts`() {
        val amana = AccountKey(Bank.AMANA, AccountType.ACCOUNT, "6666")
        fun amana(body: String, cents: Long, way: Direction, kind: Kind, place: String, balance: Long) =
            check(entry("Amana Bank", "$body Tel 0110000000"), amana, cents, way, kind, place, balance)
        amana("S.Order for (SO0001/000001) LKR 10,000.00  debited from your A/C ***6666. Avail. Bal. LKR 90,000.00.", 1_000_000, Direction.OUT, Kind.TRANSFER, "Standing order", 9_000_000)
        amana("Standing Order (SO0001/000001***) for LKR 10,000.00 debited to your A/C ***6666. Avail Bal LKR 80,000.00. ", 1_000_000, Direction.OUT, Kind.TRANSFER, "Standing order", 8_000_000)
        amana("Standing Order Establishment Charges LKR 50.00 debited to your A/C ***6666. Avail Bal LKR 79,950.00. ", 5_000, Direction.OUT, Kind.FEE, "Bank charges", 7_995_000)
        amana("IB Fund Trf (EXAMPLE NOTE** / From: A B C PERSON) for LKR 500.00 credited to A/C ***6666. Avail Bal LKR 80,450.00 .", 50_000, Direction.IN, Kind.TRANSFER, "Transfer in", 8_045_000)
        amana("Fund Transfer for LKR 1,000.00 (FUND TRF REF 100000-000 TO 200000-000*** / From: A PERSON) credited to your A/C ***6666. Avail Bal LKR 81,450.00.", 100_000, Direction.IN, Kind.TRANSFER, "Transfer in", 8_145_000)
        amana("Your A/C ***6666 has been credited with LKR 2,000.00 (CASH). Avail Bal LKR 83,450.00.", 200_000, Direction.IN, Kind.OTHER, "CASH", 8_345_000)
    }

    @Test fun `a charge in the same text is its own movement, and the balance is after both`() {
        for (body in listOf(
            "IB CEFTS Trf for LKR 5,000.00 and Charges of LKR 25.00 (EXAMPLE NOTE) debited to your A/C ***6666. Avail Bal LKR 94,975.00. Tel 0110000000",
            "IB CEFTS Trf of LKR 5,000.00 & charge of LKR 25.00 (EXAMPLE) to: PERSON NTB debited from your A/C ***6666. Avail. Bal. LKR  94,975.00. Tel 0110000000",
        )) {
            val reading = readBankText(BankText("Amana Bank", arrived, body)) as Reading.Movement
            val amana = AccountKey(Bank.AMANA, AccountType.ACCOUNT, "6666")
            check(reading.entry, amana, 500_000, Direction.OUT, Kind.TRANSFER, "Transfer out", 9_500_000)
            check(reading.charge!!, amana, 2_500, Direction.OUT, Kind.FEE, "Bank charges", 9_497_500)
        }
    }

    @Test fun `Seylan and HNB`() {
        check(
            entry("SeylanCards", "Seylan Card ...7777 debit Txn 00000000001 of LKR 850.00 done on 09/12/2026 6:05:10 PM at EXAMPLE STORES by you. Avl bal 12,000.00"),
            AccountKey(Bank.SEYLAN, AccountType.ACCOUNT, "7777"), 85_000, Direction.OUT, Kind.PURCHASE, "EXAMPLE STORES by you", 1_200_000, "2026-12-09",
        )
        check(
            entry("HNB", "A Transaction for LKR 50.00 has been debit ed to Ac No: 2000XXXX8888 on 10/12/26 01:02:03 . Remarks :SMS CHARGES.Bal: LKR 4,950.00"),
            AccountKey(Bank.HNB, AccountType.ACCOUNT, "8888"), 5_000, Direction.OUT, Kind.FEE, "SMS CHARGES", 495_000,
        )
    }

    @Test fun `codes, declines, offers and reminders never become movements`() {
        fun reason(sender: String, body: String) = (readBankText(BankText(sender, arrived, body)) as Reading.Skipped).reason
        assertEquals(SkipReason.CODE, reason("COMBANKDIGI", "ComBank Digital-Transfer within ComBank LKR 15,000.00 requested. Please use OTP 000000 to confirm. Do NOT share this number with anyone."))
        assertEquals(SkipReason.CODE, reason("NationsSMS", "000000 is your One Time Password for LKR 9,000.00 at EXAMPLE SHOP."))
        assertEquals(SkipReason.DECLINED, reason("NationsSMS", "Transaction declined on your Card: 400000*****1111 for LKR 9000.00 at EXAMPLE SHOP. Available Bal LKR 500.00"))
        assertEquals(SkipReason.REMINDER, reason("DFCC Cards", "Your total statement outstanding on your DFCC Credit Card **3333 is LKR 90,000.00. Payment due 25/12/2026"))
        assertEquals(SkipReason.OTHER, reason("Seylan Bank", "25% off on Total Bill above Rs.10,000 with your Seylan Debit Card! One transaction per Card."))
        assertEquals(SkipReason.OTHER, reason("DFCC Info", "Dear Valued Customer, you have redeemed LKR 1,000.00 cashback from your card 400000******3333. It will be credited to your account ending ******444444."))
    }

    @Test fun `a card check for nothing moves nothing`() {
        for (amount in listOf("0.00", ".00")) {
            val body = "ALERT CR CARD: EXAMPLE CARD**3333 DEBITED LKR $amount ON (10/Dec/2026 09:29) AUTHCODE 000001 AVBAL LKR  150,000.00 IF NOT YOU CALL 0110000000"
            assertEquals(Reading.Skipped(SkipReason.OTHER), readBankText(BankText("DFCC Alerts", arrived, body)))
        }
    }

    @Test fun `second notices explain a movement without counting as one`() {
        val notice = readBankText(BankText("NationsSMS", arrived, "Dear Customer, Funds successfully transferred! 1002222 to 8001234 for LKR 25,000.00 on 10-12-2026"))
        assertEquals(Reading.SecondNotice(Notice(Bank.NTB, arrived, 2_500_000, "LKR")), notice)
    }

    @Test fun `unknown wording is reported, never guessed`() {
        assertEquals(Reading.Unread, readBankText(BankText("Seylan Bank", arrived, "LKR 5,000.00 has been debited using our brand new layout.")))
        assertEquals(Reading.Unread, readBankText(BankText("COMBANK", arrived, "New layout: Debit for Rs. 5,000.00 on your account")))
        assertEquals(Reading.Unread, readBankText(BankText("NationsSMS", arrived, "Transaction Reversal Pending on your Card 400000*****1111 for LKR 10.00 at EXAMPLE")))
        assertEquals(Reading.Unread, readBankText(BankText("HNB", arrived, "EXAMPLE SHOP LKR 5,000.00 Avail Bal: LKR 95,000.00")))
    }

    @Test fun `only the listed senders are read, however real the message looks`() {
        val body = "Transaction Approved on your Card 400000*****1111 for LKR 1,234.50 at EXAMPLE Available Bal LKR 98765.50"
        for (sender in listOf("+94770000000", "NationsSMS2", "nationssms", "NTB-Offers", "DFCC Promo", "")) {
            assertEquals(Reading.Skipped(SkipReason.OTHER), readBankText(BankText(sender, arrived, body)))
        }
        // One bank's layout from another bank's sender is not trusted either.
        assertFalse(readBankText(BankText("HNB", arrived, body)) is Reading.Movement)
    }

    @Test fun `a printed date far from the day it arrived is not believed`() {
        val body = { date: String -> "Thank you for your payment of LKR 50,000.00 made to Card # 400000*****1111 on $date." }
        assertEquals("2026-12-10", entry("NationsSMS", body("8-12-2025")).date)
        assertEquals("2026-12-10", entry("NationsSMS", body("31-2-2026")).date)
        assertEquals("2026-12-31", entry("NationsSMS", body("31-12-2026"), at("2027-01-01T00:05")).date)
    }

    @Test fun `the arrival day is Sri Lanka's, wherever the phone is`() {
        val body = "Transaction Approved on your Card 400000*****1111 for LKR 10.00 at EXAMPLE Available Bal LKR 500.00"
        assertEquals("2026-12-11", entry("NationsSMS", body, at("2026-12-11T00:10")).date)
    }

    @Test fun `ids are stable and differ between two equal purchases`() {
        val first = "Transaction Approved on your Card 400000*****1111 for LKR 100.00 at EXAMPLE Available Bal LKR 900.00"
        val second = "Transaction Approved on your Card 400000*****1111 for LKR 100.00 at EXAMPLE Available Bal LKR 800.00"
        assertEquals(entry("NationsSMS", first).id, entry("NationsSMS", first).id)
        assertNotEquals(entry("NationsSMS", first).id, entry("NationsSMS", second).id)
    }

    @Test fun `amounts are exact cents`() {
        assertEquals(1L, centsOf("0.01"))
        assertEquals(10L, centsOf("0.1"))
        assertEquals(50L, centsOf(".50"))
        assertEquals(123_456_789L, centsOf("1,234,567.89"))
        assertEquals(-5_000L, centsOf("-50"))
        assertNull(centsOf("1.234"))
        assertNull(centsOf("99999999999999"))
        assertNull(centsOf(""))
        assertNull(centsOf("."))
        assertNull(centsOf("-"))
    }
}

internal fun at(local: String): Long = LocalDateTime.parse(local).atZone(BANK_ZONE).toInstant().toEpochMilli()
