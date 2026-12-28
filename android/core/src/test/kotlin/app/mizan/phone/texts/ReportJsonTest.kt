package app.mizan.phone.texts

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * The phone and the page are released separately, so both read one shared file:
 * this test proves the phone still writes it, and phoneTexts.test.ts that the page reads it.
 */
class ReportJsonTest {
    private val texts = listOf(
        BankText("NationsSMS", at("2026-11-28T10:00"), "Transaction Approved on your Card 400000*****1111 for LKR 4,200.00 at EXAMPLE \"GROCER\" Available Bal LKR 195800.00 Call 0110000000"),
        BankText("NationsSMS", at("2026-12-02T10:00"), "Transaction Approved on your Card 400000*****1111 for LKR 5,800.00 at EXAMPLE PHARMACY Available Bal LKR 190000.00 Call 0110000000"),
        BankText("NationsSMS", at("2026-12-03T10:00"), "Transaction Approved on your Card 400000*****1111 for USD 20.00 at EXAMPLE APP Available Bal LKR 183700.00 Call 0110000000"),
        BankText("DFCC Info", at("2026-12-04T09:00"), "Your A/C No: 1000****4444 is debited with LKR 30,000.00 on 04 Dec 2026 ref: CEFTS Transfer. Your bal is LKR 400,000.00. If not done by you call 0110000000"),
        BankText("PeoplesBank", at("2026-12-04T09:01"), "Dear EXAMPLE, Your A/C 100-****5555 has been credited by Rs. 30,000.00 (Transfer @ 09:00 04/12/2026).\nAv Bal: Rs. 42,000.00 Call 1961"),
        BankText("PeoplesBank", at("2026-12-06T18:00"), "Dear EXAMPLE, Your A/C 100-****5555 has been debited by Rs. 12,000.00 (ATM Withdrawal @ 18:00 06/12/2026 at EXAMPLE TOWN).\nAv Bal: Rs. 30,000.00 Call 1961"),
        BankText("DFCC Info", at("2026-12-09T09:00"), "Your A/C No: 1000****4444 is debited with LKR 1,000.00 on 09 Dec 2026 ref: Example Bill. Your bal is LKR 149,000.00. If not done by you call 0110000000"),
        BankText("PeoplesBank", at("2026-12-11T18:00"), "Dear EXAMPLE, Your A/C 100-****5555 has been debited by Rs. 500.00 (POS @ 18:00 11/12/2026 at EXAMPLE STORES).\nAv Bal: Rs. 29,450.00 Call 1961"),
        BankText("Seylan Bank", at("2026-12-12T09:00"), "LKR 5,000.00 has been debited using a brand new layout"),
        BankText("COMBANKDIGI", at("2026-12-12T09:05"), "ComBank Digital-Transfer within ComBank LKR 15,000.00 requested. Please use OTP 482913 to confirm. Do NOT share this number with anyone."),
    )

    @Test fun `the page's shared example is exactly what the phone writes`() {
        val written = buildReport(texts).toJson(since = at("2026-12-01T00:00"))
        val shared = File("../../tests/fixtures/phone-report.json")
        if (System.getProperty("writeFixture") == "true") shared.writeText(written + "\n")
        assertEquals(shared.readText().trim(), written)
    }

    @Test fun `no message wording, code or balance reaches the page`() {
        val written = buildReport(texts).toJson(since = 0)
        for (secret in listOf("482913", "OTP", "Dear", "0110000000", "400000", "195800", "19580000", "42,000", "4200000", "14900000")) {
            assertFalse("$secret leaked", written.contains(secret))
        }
    }

    @Test fun `quotes and control characters cannot break out of the text`() {
        val shop = "A\"B\\C\u0001\u2028D"
        val entry = buildReport(texts).entries.first().copy(place = shop)
        val written = buildReport(emptyList()).copy(entries = listOf(entry)).toJson(0)
        assertEquals(true, written.contains("\"place\":\"A\\\"B\\\\C\\u0001\\u2028D\""))
    }
}
