# pomtimer

A Pomodoro timer that logs what you work on each cycle, so you can export your accomplishments for review time.

## Use it
Open `index.html` in a browser. No build step or server needed. Data is stored in your browser's localStorage (per browser, per machine).

- Enter a task and press **Start**. When a cycle ends you can **Extend** (same task), **Switch task**, or **Take a break**. Add an optional note for the cycle.
- Every 4th completed cycle (configurable) earns a long break.
- Pick any day in **Log** to see its cycles, edit notes, or delete entries. Use "Notes for the day" for general notes.
- Click a thumbnail (or ‹ ›) at the bottom to switch backgrounds. Your choice is remembered. Images live in `backgrounds/`.

## Export
Choose a from/to date range under **Export**.

- **Download .xlsx** — workbook with `Cycles`, `Summary` (per task), and `Notes` sheets. Needs an internet connection the first time the page loads (SheetJS is loaded from a CDN).
- **Send to Google Sheets** — see below.

## Google Sheets setup
1. Create a Google Sheet.
2. **Extensions → Apps Script**, replace the default code with the contents of `apps-script/Code.gs`, and save.
3. **Deploy → New deployment → Web app**. Execute as: *Me*. Who has access: *Anyone*. Deploy and authorize.
4. Copy the web-app URL (ends in `/exec`) into pomtimer **Settings → Google Apps Script web-app URL**.
5. Click **Send to Google Sheets**.

Notes:
- The browser can't read Google's reply, so the app shows "Sent" and you should check the Sheet the first time.
- Rows are keyed by id in column A; resending never duplicates cycles. Day notes are sent as a `(day notes)` row, so editing a day's notes and resending adds a new notes row.
- If your work Google account blocks "Anyone" web apps, use a personal account or ask IT.
