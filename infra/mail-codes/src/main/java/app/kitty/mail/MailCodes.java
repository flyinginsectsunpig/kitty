package app.kitty.mail;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Locale;

/** One-time email codes for kitty-mobile: making them, reading them back, and the single-use store key they live under. */
final class MailCodes {
    static final String REALM = "kitty";
    static final String CLIENT_ID = "kitty-mobile";
    static final String VERIFY_EMAIL = "verify-email";
    static final String RESET_PASSWORD = "reset-password";
    static final String NOTE_PURPOSE = "purpose";
    static final String NOTE_LINK = "link";
    /** How long a code may live at most; never longer than the action link it stands for, either. */
    static final long MAX_TTL_MINUTES = 10;

    /** 32 symbols with no 0/O or 1/I, so 16 of them carry 80 random bits and read back unambiguously. */
    private static final String SYMBOLS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    private static final int LENGTH = 16;
    private static final int MAX_INPUT_LENGTH = 64;
    private static final int MAX_EMAIL_LENGTH = 320;
    private static final SecureRandom RANDOM = new SecureRandom();

    private MailCodes() {
    }

    static boolean isPurpose(String purpose) {
        return VERIFY_EMAIL.equals(purpose) || RESET_PASSWORD.equals(purpose);
    }

    static String generate() {
        StringBuilder code = new StringBuilder(LENGTH);
        for (int i = 0; i < LENGTH; i++) code.append(SYMBOLS.charAt(RANDOM.nextInt(SYMBOLS.length())));
        return code.toString();
    }

    /** As the email shows it: four groups of four. */
    static String display(String code) {
        return String.join("-", code.substring(0, 4), code.substring(4, 8), code.substring(8, 12), code.substring(12));
    }

    /** The canonical code, ignoring case, spaces and dashes, or null if the input can't be one. */
    static String normalizeCode(String input) {
        if (input == null || input.length() > MAX_INPUT_LENGTH) return null;
        StringBuilder code = new StringBuilder(LENGTH);
        for (int i = 0; i < input.length(); i++) {
            char ch = input.charAt(i);
            if (ch == ' ' || ch == '-') continue;
            char upper = ch >= 'a' && ch <= 'z' ? (char) (ch - 'a' + 'A') : ch;
            if (SYMBOLS.indexOf(upper) < 0 || code.length() == LENGTH) return null;
            code.append(upper);
        }
        return code.length() == LENGTH ? code.toString() : null;
    }

    /** The email as Keycloak stores it (trimmed, lower case), or null if it can't be one. */
    static String normalizeEmail(String input) {
        if (input == null) return null;
        String email = input.trim().toLowerCase(Locale.ROOT);
        if (email.isEmpty() || email.length() > MAX_EMAIL_LENGTH) return null;
        for (int i = 0; i < email.length(); i++) {
            if (Character.isISOControl(email.charAt(i))) return null;
        }
        return email;
    }

    /**
     * The single-use store key for a code: a hash of everything it is bound to, so the store never holds the code, or
     * whose it is, in the clear. The code comes last with a fixed length, so no two different inputs share a key.
     */
    static String key(String realmId, String purpose, String email, String code) {
        String material = String.join(":", "kitty-mail/v1", realmId, purpose, email, code);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(material.getBytes(StandardCharsets.UTF_8));
            return "kitty-mail:" + HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
