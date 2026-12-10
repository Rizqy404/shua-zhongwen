// Settings you fill in once. See SETUP.md.
window.SHUA_CONFIG = {
  // Google Cloud OAuth "Web application" client ID, e.g. "1234-abc.apps.googleusercontent.com"
  googleClientId: "576168905542-jbh9qbecfmuhg1cdsljcib7mvms3ttr4.apps.googleusercontent.com",
  // Name of the folder in your Google Drive that holds catalog.json, <id>.json, <id>.mp4, <id>.jpg
  driveFolderName: "ShuaZhongwen",
  // The login gatekeeper (tools/apps-script/Code.gs, deployed as a web app in the Drive owner's account).
  // Set: everyone signs in with Google and streams the shared files. Empty: owner-only Drive mode.
  scriptUrl: "https://script.google.com/macros/s/AKfycbzUNTxXw5mGgbWT9gAmJU9X-idwi1mk_IqoA14jO-FYsu1W23snnHpxDyXm4Nt0Ow5C1Q/exec",
  // Browser key for the Drive API, only accepted from rizqy404.github.io and only for the Drive API.
  apiKey: "AIzaSyB_Q_1PFuimPR7f0OQM-eEsS1mhm9LkHiE",
  // When the page runs on your PC (localhost), videos load from this folder instead of Drive.
  localLibrary: "../library/",
};
