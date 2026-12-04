# Chrome and AMP completion review

Reviewed main at 9641ade (engine 0.17.7).

## Changes

External website links and engine open-url handoffs prefer installed Chrome, falling back to the default browser. Other app links retain Android intent handling. Website connection sign-in offers an explicit Chrome button for saved passwords; the embedded sign-in stays available because the automation browser shares its cookies, while Chrome does not. A Chrome login is not reported as a connected automation session.

AMP review retains payee, amount, intended date and reference after approval and offers Copy payment details. Approval is bound to the reviewed bill amount and title as well as occurrence. Opening AMP does not mark a bill paid; scheduling and paid confirmation remain separate. Bank credentials stay in AMP.

## Remaining delivery work

- A new signed APK and phone testing are required for the Chrome changes. An engine-only update cannot install Kotlin changes.
- Check Chrome installed/missing, saved-password access, Android Back, embedded bot-session reuse, clipboard success/failure, denied/expired approval, AMP return, scheduled confirmation and paid recurrence on the phone.
- Chrome cannot provide a bot session automatically. Chrome-based automation would require a separate browser integration; this patch preserves the existing working session path.
- AMP still requires manual entry and user confirmation. Consented read-only transaction reconciliation remains optional future work; no provider is configured by this change.
- Per DELIVERY-PLAN.md, live driving/Sydney transport (Stage 3), full commitments/voice recap (Stage 4), and live meeting notes (Stage 5) remain planned. Stage 2 Places/Weather is merged; live provider behavior still needs phone verification.

## Verification

See the pull request for executed checks and environment limitations. No release version or production state is changed by this branch.
