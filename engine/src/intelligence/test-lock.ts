// Whether the model setup wizard (wizard.ts) is testing the on-phone models. While it is, the other on-phone AIs
// (the specialists for chat, the Decision model and the ordinary on-phone model) wait, so a test has the phone's
// memory to itself. A separate file so those modules can check it without loading the wizard.
let running = false;
export const wizardRunning = () => running;
export const setWizardRunning = (value: boolean) => void (running = value);
export const WIZARD_BUSY = "The model setup wizard is testing your on-phone models. Try again when it finishes, or stop it in Settings → AI.";
