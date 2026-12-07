/**
 * pomtimer -> Google Sheets webhook.
 * Appends each posted row to the first sheet, skipping rows whose id
 * (column A) is already present, so re-sending is safe.
 */
function doPost(e) {
  var payload = JSON.parse(e.postData.contents);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['id', 'date', 'start', 'end', 'minutes', 'task', 'note']);
  }

  var existing = {};
  var last = sheet.getLastRow();
  if (last > 1) {
    sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) {
      existing[String(r[0])] = true;
    });
  }

  var out = [];
  (payload.rows || []).forEach(function (r) {
    if (existing[String(r.id)]) return;
    existing[String(r.id)] = true;
    out.push([r.id, r.date, r.start, r.end, r.minutes, r.task, r.note]);
  });

  if (out.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, out.length, 7).setValues(out);
  }

  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, added: out.length }))
    .setMimeType(ContentService.MimeType.JSON);
}
