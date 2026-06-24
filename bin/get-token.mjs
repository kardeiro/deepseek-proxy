#!/usr/bin/env node
/**
 * `npm run get-token`
 *
 * Prints step-by-step instructions for extracting your DeepSeek userToken
 * from your browser's DevTools console. The token is then pasted into
 * the `.env` file as DEEPSEEK_USER_TOKEN.
 *
 * This is the ONLY way to authenticate the proxy - DeepSeek's web API
 * requires a JWT in the Authorization header, and that JWT lives in
 * localStorage, not in cookies.
 */

const BANNER = `
╔══════════════════════════════════════════════════════════════════╗
║          DeepSeek Proxy - Token Extraction Helper                ║
╚══════════════════════════════════════════════════════════════════╝
`

const STEPS = `
Follow these steps to extract your DeepSeek JWT:

  1. Open https://chat.deepseek.com in your browser and log in
     with your normal account.

  2. Once logged in, open DevTools:
        - Windows/Linux: press F12  (or Ctrl+Shift+I)
        - Mac:           press Cmd+Option+I

  3. Click the "Console" tab.

  4. Paste the snippet below into the console and press Enter:

       ┌──────────────────────────────────────────────────────────┐
       │  copy(JSON.parse(localStorage.getItem('userToken')))    │
       └──────────────────────────────────────────────────────────┘

     The token is now in your clipboard.

  5. Open the .env file in the project root (create it from
     .env.example if it doesn't exist yet).

  6. Find the line that starts with DEEPSEEK_USER_TOKEN= and paste
     your clipboard right after the equals sign. It should look like:

       DEEPSEEK_USER_TOKEN=eyJhbGciOiJIUzI1NiIs...very_long_string...

  7. Save the file and start the proxy:

       npm start

  ─────────────────────────────────────────────────────────────────
  Troubleshooting
  ─────────────────────────────────────────────────────────────────

  • "copy(...) is not a function" - you're in a non-browser context.
    Make sure you're on https://chat.deepseek.com and using the page
    console, not a DevTools extension console.

  • The token starts with "eyJ" - that's a JWT. If it doesn't, you
    copied the wrong key. The correct key is exactly "userToken"
    (case-sensitive, no quotes).

  • Token expires after ~24h. When the proxy starts returning 401,
    re-run this command and update the .env file.

  • If copy() doesn't work on your browser, run this instead to
    print the token to the console:

       console.log(JSON.parse(localStorage.getItem('userToken')))

    Then manually select-and-copy the printed string.
`

const FOOTER = `
  ─────────────────────────────────────────────────────────────────
  Done? Restart the proxy and you're good to go. Happy hacking!
  ─────────────────────────────────────────────────────────────────
`

console.log(BANNER)
console.log(STEPS)
console.log(FOOTER)
