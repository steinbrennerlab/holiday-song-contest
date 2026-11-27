// The one thing the site needs to know: where the backend lives.
// Paste the Apps Script web app URL (it ends in /exec). See README.md, step 3.
//
// Everything else (the current phase, title, points, playlist links) is set in the Google
// Sheet's Settings tab, so moving the contest along never needs a code change.
window.CONTEST_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbxjdYPFMrV4Ni_NDro9viRTW76x4QCqoJZZ11aR_NXR8SBjfLu_atyOcsOft-ZHVVpUmg/exec",
};
