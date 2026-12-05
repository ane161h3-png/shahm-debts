// Firebase project keys (Project settings > Your apps > Web app). These identify the project and are
// meant to be public; the data is protected by firestore.rules and sign-in.
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyA8ZcghTnu-k3iQ01JuBeXPl44Pj0pwDDg",
  authDomain: "shahm-debts-a080e.firebaseapp.com",
  projectId: "shahm-debts-a080e",
  storageBucket: "shahm-debts-a080e.firebasestorage.app",
  messagingSenderId: "484305962591",
  appId: "1:484305962591:web:1be0bba9352d4255d37dea"
};

// Address of the small server that reads ledger photos (worker/). Empty until it is deployed.
window.AI_URL = "https://shahm-ai.hydrzyd83.workers.dev";


// Cloudflare Turnstile site key for the cashier's «حساب محل جديد» form (public by design; its secret lives only in the
// worker as TURNSTILE_SECRET). Empty = no check on the form; the server's sign-up limits still apply.
window.TURNSTILE_SITEKEY = "";
