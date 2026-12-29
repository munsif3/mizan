package app.mizan.phone

import android.app.Activity
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.annotation.RequiresApi
import java.security.KeyStore
import java.security.ProviderException
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The phone's half of the lock on Mizan's offline copy. Each copy gets a key that
 * is made inside the phone's secure hardware, can never be read out, and works
 * once per fingerprint, face or PIN. The page keeps only what that key sealed.
 */
@RequiresApi(30)
class DeviceLock(private val activity: Activity) {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun ready(): Boolean = activity.getSystemService(BiometricManager::class.java)
        .canAuthenticate(PERSON) == BiometricManager.BIOMETRIC_SUCCESS

    fun seal(secret: ByteArray, reply: PageBridge.Reply) {
        val name = PREFIX + UUID.randomUUID()
        val cipher = Cipher.getInstance(CIPHER)
        try {
            // Not every phone has the separate security chip; the others use the processor's protected area.
            cipher.init(Cipher.ENCRYPT_MODE, runCatching { makeKey(name, chip = true) }.getOrElse { makeKey(name, chip = false) })
        } catch (_: Exception) {
            return reply.fail("not-available")
        }
        askPerson(cipher, { reason -> forget(name); reply.fail(reason) }) {
            reply.ok("\"$name.${Base64.encodeToString(cipher.iv + cipher.doFinal(secret), Base64.NO_WRAP)}\"")
        }
    }

    fun open(sealed: String, reply: PageBridge.Reply) {
        val (name, bytes) = read(sealed) ?: return reply.fail("lost")
        val cipher = Cipher.getInstance(CIPHER)
        try {
            val key = store.getKey(name, null) as SecretKey? ?: return reply.fail("lost")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, IV_BYTES))
        } catch (_: KeyPermanentlyInvalidatedException) {
            return reply.fail("lost")
        } catch (_: Exception) {
            return reply.fail("not-available")
        }
        askPerson(cipher, reply::fail) {
            reply.ok("\"${Base64.encodeToString(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES), Base64.NO_WRAP)}\"")
        }
    }

    fun forgetSealed(sealed: String) {
        read(sealed)?.let { (name) -> forget(name) }
    }

    private fun forget(name: String) {
        runCatching { store.deleteEntry(name) }
    }

    private fun read(sealed: String): Pair<String, ByteArray>? {
        val name = sealed.substringBefore('.')
        val bytes = runCatching { Base64.decode(sealed.substringAfter('.', ""), Base64.NO_WRAP) }.getOrNull()
        return if (name.startsWith(PREFIX) && bytes != null && bytes.size > IV_BYTES) name to bytes else null
    }

    private fun makeKey(name: String, chip: Boolean): SecretKey {
        val rules = KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            // Zero seconds: one confirmation opens the key for this one use.
            .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
            .setIsStrongBoxBacked(chip)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(rules) }.generateKey()
    }

    private fun askPerson(cipher: Cipher, refuse: (String) -> Unit, proceed: () -> Unit) {
        val answer = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                try {
                    proceed()
                } catch (_: ProviderException) {
                    refuse("not-available")
                } catch (_: Exception) {
                    // The sealed key was changed, so there is nothing left to open.
                    refuse("lost")
                }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = refuse(
                when (errorCode) {
                    BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT -> "too-many"
                    BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> "no-screen-lock"
                    else -> "cancelled"
                },
            )
        }
        BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(R.string.unlock_title))
            .setAllowedAuthenticators(PERSON)
            .setConfirmationRequired(false)
            .build()
            .authenticate(BiometricPrompt.CryptoObject(cipher), CancellationSignal(), activity.mainExecutor, answer)
    }

    private companion object {
        const val PERSON = BIOMETRIC_STRONG or DEVICE_CREDENTIAL
        const val CIPHER = "AES/GCM/NoPadding"
        const val PREFIX = "mizan-copy-"
        const val IV_BYTES = 12
    }
}
