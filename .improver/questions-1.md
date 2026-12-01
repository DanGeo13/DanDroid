# Questions about the payment card vault

The vault needs Android-only features: Keystore encryption, fingerprint/screen-lock prompts, screenshot blocking (FLAG_SECURE) and backup exclusion rules. These live in `android/`, which I'm not allowed to change. I haven't made any changes.

1. Can I change files under `android/` for this? (Keystore key, BiometricPrompt bridge, FLAG_SECURE, allowBackup and dataExtractionRules.)
   Suggested default: **Yes**, allow `android/` edits for this feature only. Without them the "encrypted with Keystore", "needs biometric" and "backup excluded" requirements can't be met.

2. If not, should I build only the engine and UI side? That would be the card data model, masking, bot-safe tools that show only nickname, brand, last four digits and expiry month/year, the confirm-before-use step, the Vault screen, and tests. Encryption would go through a bridge that the Android side fills in later.
   Suggested default: **Yes**, but the vault stays locked and unusable until the Android bridge exists. I won't store cards with a software-only key, which would be a weaker fake of what you asked for.

3. Should the backup-rules test (and any `scripts/`, `.github/` or `package.json` changes) wait for a separate approved change?
   Suggested default: **Yes**, wait.
